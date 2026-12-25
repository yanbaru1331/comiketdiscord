import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ReviewTarget } from './config.js';
import { valid, type Person } from './model.js';
import type { ReviewStore } from './store.js';

export interface Settings extends ReviewTarget {
  origin: string;
  clientId: string;
  secret: string;
}
type Session = { token: string; expires: number; user: Person };

const api = 'https://discord.com/api/v10';
const nonce = () => randomBytes(32).toString('hex');
const files = new Map(
  ['/index.html', '/app.css', '/app.js'].map(
    (name) => [name, readFileSync('review-web' + name)] as const,
  ),
);
const loginPage = readFileSync('review-web/login.html', 'utf8');
const timeout = () => AbortSignal.timeout(8000);

export function createApp(db: ReviewStore, settings: Settings, request = fetch) {
  const { origin, clientId, secret, guildId, channelId, singleBook } = settings;
  const originUrl = new URL(origin);
  const secure = originUrl.protocol === 'https:';
  if (
    originUrl.origin !== origin ||
    (!secure && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin))
  ) {
    throw Error('REVIEW_ORIGIN は HTTPS のオリジン、またはローカルの URL にしてください');
  }
  const callback = origin + '/auth/callback';
  const enabled = !!secret && /^\d{16,20}$/.test(clientId);
  const sessions = new Map<string, Session>();
  const pending = new Map<string, number>();
  const prefix = secure ? '__Host-c108-' : 'c108-';

  async function membership(token: string) {
    const r = await request(api + '/users/@me/guilds/' + guildId + '/member', {
      headers: { Authorization: 'Bearer ' + token },
      signal: timeout(),
    });
    if ([401, 403, 404].includes(r.status)) return false;
    if (!r.ok) throw Error('Discord unavailable');
    const m = (await r.json()) as { roles?: unknown; pending?: boolean };
    return Array.isArray(m.roles) && m.roles.includes(settings.roleId) && !m.pending;
  }

  return async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' https://*.discordapp.net https://cdn.discordapp.com https://pbs.twimg.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    const send = (code: number, data: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };
    const go = (url: string) => {
      res.writeHead(303, { Location: url });
      res.end();
    };
    const cookie = (key: string) =>
      req.headers.cookie
        ?.split(/;\s*/)
        .find((c) => c.startsWith(prefix + key + '='))
        ?.split('=')[1] ?? '';
    const set = (key: string, value: string, seconds: number) => {
      res.appendHeader(
        'Set-Cookie',
        prefix +
          key +
          '=' +
          value +
          '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' +
          seconds +
          (secure ? '; Secure' : ''),
      );
    };
    const url = URL.parse(req.url ?? '/', origin);
    if (!enabled || req.headers.host !== originUrl.host || url?.origin !== origin)
      return send(403, { error: 'forbidden' });

    const path = url.pathname;
    const get = req.method === 'GET';
    const sid = cookie('sid');
    const logout = req.method === 'POST' && path === '/auth/logout';
    const clearSession = () => {
      sessions.delete(sid);
      set('sid', '', 0);
    };
    const forbidden = () => {
      if (!get || (path !== '/' && path !== '/auth/callback'))
        return send(403, { error: 'forbidden' });
      // The login prompt must work without any protected assets.
      const styleNonce = nonce();
      res.writeHead(403, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          `default-src 'none'; style-src 'nonce-${styleNonce}'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
      });
      res.end(loginPage.replace('{{nonce}}', styleNonce));
    };
    let session: Session | undefined;
    try {
      const now = Date.now();
      for (const [k, v] of pending) if (v <= now) pending.delete(k);
      for (const [k, v] of sessions) if (v.expires <= now) sessions.delete(k);
      if (
        !get &&
        (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json')
      ) {
        return send(403, { error: 'origin' });
      }
      // Only the two OAuth steps can run before the session and role checks.
      if (get && path === '/auth/login') {
        if (pending.size >= 2000) return forbidden();
        const state = nonce();
        pending.set(state, now + 300000);
        set('state', state, 300);
        const query = new URLSearchParams({
          client_id: clientId,
          redirect_uri: callback,
          response_type: 'code',
          scope: 'identify guilds.members.read',
          state,
        });
        return go('https://discord.com/oauth2/authorize?' + query);
      }
      if (get && path === '/auth/callback') {
        const state = cookie('state');
        const code = url.searchParams.get('code');
        set('state', '', 0);
        if (!state || state !== url.searchParams.get('state') || !pending.delete(state))
          return forbidden();
        if (sessions.has(sid)) clearSession();
        if (
          url.searchParams.has('error') ||
          !code ||
          (url.searchParams.has('iss') && url.searchParams.get('iss') !== 'https://discord.com')
        )
          return forbidden();
        const response = await request(api + '/oauth2/token', {
          method: 'POST',
          signal: timeout(),
          body: new URLSearchParams({
            client_id: clientId,
            client_secret: secret,
            grant_type: 'authorization_code',
            code,
            redirect_uri: callback,
          }),
        });
        if (!response.ok) return forbidden();
        const { access_token: token, expires_in: ttl } = (await response.json()) as {
          access_token: string;
          expires_in: number;
        };
        if (!token || !Number.isFinite(ttl) || ttl < 1) return forbidden();
        if (!(await membership(token))) return forbidden();
        const me = await request(api + '/users/@me', {
          headers: { Authorization: 'Bearer ' + token },
          signal: timeout(),
        });
        if (!me.ok) return forbidden();
        const user = (await me.json()) as { id: string; username: string; global_name?: string };
        if (!user.id || !user.username) return forbidden();
        const id = nonce();
        const seconds = Math.min(8 * 3600, Math.floor(ttl));
        sessions.set(id, {
          token,
          user: { id: user.id, name: user.global_name || user.username },
          expires: now + seconds * 1000,
        });
        set('sid', id, seconds);
        return go('/');
      }

      session = sessions.get(sid);
      if (!session) return forbidden();
      if (!(await membership(session.token))) {
        clearSession();
        return forbidden();
      }
    } catch {
      // Discord timeouts and invalid responses must not expose any route.
      if (logout) clearSession();
      return forbidden();
    }

    const active = () => sessions.has(sid) && session.expires > Date.now();
    if (!active()) return forbidden();
    try {
      if (logout) {
        clearSession();
        return send(200, { ok: true });
      }
      if (get && (path === '/' || path === '/app.css' || path === '/app.js')) {
        const file = path === '/' ? '/index.html' : path;
        const mime = file.endsWith('html')
          ? 'text/html'
          : file.endsWith('css')
            ? 'text/css'
            : 'text/javascript';
        res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' });
        res.end(files.get(file));
        return;
      }
      if (path !== '/api/reviews' || (!get && req.method !== 'PUT'))
        return send(404, { error: 'not_found' });
      const list = () =>
        send(200, { user: session.user, channelId, guildId, singleBook, items: db.list() });
      if (get) return list();
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 50000) return send(413, { error: 'size' });
      }
      let input;
      try {
        input = JSON.parse(body);
      } catch {
        return send(400, { error: 'invalid' });
      }
      if (
        !input ||
        !/^\d{16,20}$/.test(input.id) ||
        !Number.isSafeInteger(input.version) ||
        !valid(input.draft, input.status)
      )
        return send(400, { error: 'invalid' });
      if (!active()) return forbidden();
      if (!db.save(input.id, input.version, input.status, input.draft, session.user))
        return send(409, { error: 'conflict' });
      return list();
    } catch {
      send(503, { error: 'unavailable' });
    }
  };
}
