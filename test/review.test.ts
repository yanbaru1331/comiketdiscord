import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from '../src/review/app.js';
import { ReviewStore } from '../src/review/store.js';
import { reviewTarget } from '../src/review/config.js';
import { suggest, valid, type Source } from '../src/review/model.js';

const env = {
  REVIEW_ROLE_ID: '6'.repeat(18),
  DISCORD_GUILD_ID: '1'.repeat(18),
  REVIEW_CATEGORY_ID: '2'.repeat(18),
  REVIEW_CHANNEL_ID: '3'.repeat(18),
  REVIEW_SINGLE_BOOK_EMOJI_ID: '4'.repeat(18),
};
const target = reviewTarget(env);
const { guildId, singleBook } = target;
const user = { id: '321', name: 'tester' };
const source: Source = {
  id: '5'.repeat(18),
  author: user,
  content: '新刊単品',
  account: 'サンプル',
  description: '西1ホール あ-01a',
  postedAt: '2026-08-01',
  images: [],
  urls: [],
  reactions: [
    { id: singleBook, name: 'sample', users: [user] },
    { id: null, name: '🙏', users: [user] },
  ],
};
const draft = {
  ...suggest(source, singleBook),
  circle: 'テスト',
  products: [{ name: '新刊', price: 500, quantity: 1, requester: 'tester' }],
};
test('C108: 配置と指定絵文字だけを推定し、不完全な商品は確定させない', () => {
  const d = suggest(source, singleBook);
  assert.equal(d.location, 'あ01a');
  assert.equal(d.products[0]?.quantity, 1);
  assert.equal(
    suggest({ ...source, reactions: source.reactions.slice(1) }, singleBook).products[0]?.quantity,
    null,
  );
  assert.ok(!valid(d, 'approved'));
  assert.ok(valid(d, 'draft'));
  assert.ok(valid(draft, 'approved'));
  assert.ok(!valid({ ...draft, products: [{ ...draft.products[0]!, quantity: -1 }] }, 'approved'));
});
test('同じ投稿の再取込は冪等、変更時は手修正を保ったまま未確定に戻す', (t) => {
  const db = new ReviewStore(':memory:', target);
  t.after(() => db.close());
  assert.equal(db.ingest([source]), 1);
  assert.ok(db.save(source.id, 1, 'approved', draft, user));
  assert.equal(db.ingest([source]), 0);
  assert.equal(db.list()[0]?.status, 'approved');
  assert.equal(db.ingest([{ ...source, content: '変更' }]), 1);
  assert.equal(db.list().length, 1);
  assert.deepEqual(db.list()[0]?.draft, draft);
  assert.equal(db.list()[0]?.status, 'draft');
  assert.ok(db.list()[0]?.changed);
});
const origin = 'https://review.example.org';
const settings = { ...target, origin, clientId: '5'.repeat(18), secret: 'test-secret' };
function harness(db: ReviewStore, config = settings) {
  let membership = 200;
  let pending = false;
  let roles = [target.roleId];
  const app = createApp(db, config, async (input) => {
    const url = String(input);
    if (url.endsWith('/oauth2/token'))
      return Response.json({ access_token: 'test-token', expires_in: 3600 });
    if (url.endsWith('/users/@me')) return Response.json({ id: '321', username: 'tester' });
    assert.equal(url, 'https://discord.com/api/v10/users/@me/guilds/' + guildId + '/member');
    return Response.json({ roles, pending }, { status: membership });
  });
  async function call(url: string, cookie = '', body?: unknown, from = origin) {
    const req = Object.assign(Readable.from(body ? [JSON.stringify(body)] : []), {
      method: body ? (url === '/auth/logout' ? 'POST' : 'PUT') : 'GET',
      url,
      headers: {
        cookie,
        origin: from,
        host: 'review.example.org',
        'content-type': 'application/json',
      },
    }) as unknown as IncomingMessage;
    const response = { code: 0, cookies: [] as string[], location: '', body: '' };
    const res = {
      setHeader() {},
      appendHeader(_: string, v: string) {
        response.cookies.push(v);
      },
      writeHead(code: number, headers: Record<string, string>) {
        response.code = code;
        response.location = headers.Location || '';
      },
      end(data?: string) {
        response.body = data ?? '';
      },
    } as unknown as ServerResponse;
    await app(req, res);
    return response;
  }
  async function start() {
    const login = await call('/auth/login');
    assert.equal(login.code, 303);
    const u = new URL(login.location);
    assert.equal(u.searchParams.get('scope'), 'identify guilds.members.read');
    assert.equal(u.searchParams.get('redirect_uri'), origin + '/auth/callback');
    return {
      callback: '/auth/callback?code=abc&state=' + u.searchParams.get('state'),
      cookie: login.cookies[0]!.split(';')[0]!,
    };
  }
  return {
    call,
    start,
    async signIn() {
      const { callback, cookie } = await start();
      const login = await call(callback, cookie);
      assert.equal(login.code, 303);
      assert.equal(login.location, '/');
      const session = login.cookies.find((c) => c.includes('c108-sid'))!;
      assert.match(session, /HttpOnly.*Secure/);
      return session.split(';')[0]!;
    },
    revoke: () => {
      roles = ['9'.repeat(18)];
    },
    status: (code: number, p = false) => {
      membership = code;
      pending = p;
    },
  };
}
const routes = ['/', '/app.css', '/app.js', '/login.js', '/api/reviews', '/missing'];
test('未認証は静的ファイル、API、ログアウト、未知のパスも403。トップから再ログインできる', async (t) => {
  const db = new ReviewStore(':memory:', target);
  t.after(() => db.close());
  const { call } = harness(db);
  for (const path of [...routes, '/auth/callback', '/auth/login/']) {
    const res = await call(path);
    assert.equal(res.code, 403, path);
    assert.equal(res.location, '');
    assert.doesNotMatch(res.body, /id="workspace"|<script|stylesheet/);
    assert.equal((await call(path, '__Host-c108-sid=invalid')).code, 403);
  }
  assert.match((await call('/')).body, /href="\/auth\/login"/);
  for (const path of ['/api/reviews', '/auth/logout', '/auth/login', '/auth/callback'])
    assert.equal((await call(path, '', {})).code, 403);
  const disabled = harness(db, { ...settings, secret: '' });
  for (const path of [...routes, '/auth/login', '/auth/callback'])
    assert.equal((await disabled.call(path)).code, 403, path);
});

test('OAuth state はブラウザに紐付き1回限り。未参加・審査待ち・障害は拒否', async (t) => {
  const db = new ReviewStore(':memory:', target);
  t.after(() => db.close());
  db.ingest([source]);
  const { call, start, status } = harness(db);
  const denied = await start();
  assert.equal((await call(denied.callback + '&error=access_denied', denied.cookie)).code, 403);
  for (const code of [401, 404, 403, 200, 503]) {
    status(code, code === 200);
    const { callback, cookie } = await start();
    assert.equal((await call(callback)).code, 403);
    const failure = await call(callback, cookie);
    assert.equal(failure.code, 403);
    assert.equal(failure.location, '');
    assert.ok(!failure.cookies.some((c) => c.includes('c108-sid')));
    status(200);
    assert.equal((await call(callback, cookie)).code, 403);
  }
});
test('指定ロールの参加者は保存可能、競合・CSRF・脱退後の操作を拒否', async (t) => {
  const db = new ReviewStore(':memory:', target);
  t.after(() => db.close());
  db.ingest([source]);
  const { call, signIn, status } = harness(db);
  const sid = await signIn();
  const api = '/api/reviews';
  const result = await call(api, sid);
  assert.equal(result.code, 200);
  assert.ok(!result.body.includes('test-token'));
  const input = { version: 1, id: source.id, draft, status: 'approved' };
  assert.equal((await call(api, sid, input, 'https://untrusted.example')).code, 403);
  assert.equal((await call(api, sid, input)).code, 200);
  assert.equal((await call(api, sid, input)).code, 409);
  status(503);
  for (const path of routes) assert.equal((await call(path, sid)).code, 403, path);
  status(404);
  assert.equal((await call(api, sid, { ...input, version: 2 })).code, 403);
  status(200);
  assert.equal((await call(api, sid)).code, 403);
  assert.equal(db.list()[0]?.version, 2);
});

test('取り込み対象の設定が不足、不正な場合は起動しない', () => {
  for (const key of Object.keys(env)) {
    assert.throws(() => reviewTarget({ ...env, [key]: undefined }), new RegExp(key));
    assert.throws(() => reviewTarget({ ...env, [key]: 'invalid' }), new RegExp(key));
  }
});

test('別サーバー・別チャンネルで既存のDBを開けない', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'c108-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'review.sqlite3');
  const db = new ReviewStore(path, target);
  db.ingest([source]);
  db.close();
  for (const key of ['guildId', 'channelId']) {
    assert.throws(
      () => new ReviewStore(path, { ...target, [key]: '9'.repeat(18) }),
      /設定と一致しません/,
    );
  }
  const reopened = new ReviewStore(path, target);
  t.after(() => reopened.close());
  assert.equal(reopened.list()[0]?.id, source.id);
});

test('ロール剥奪後はどのルートへの初回アクセスでも403にして、セッションを破棄する', async (t) => {
  const db = new ReviewStore(':memory:', target);
  t.after(() => db.close());
  db.ingest([source]);
  const input = { id: source.id, version: 1, draft, status: 'approved' };
  for (const path of [...routes, '/auth/logout']) {
    const { call, signIn, revoke, start } = harness(db);
    const sid = await signIn();
    revoke();
    const body = path === '/auth/logout' || path === '/api/reviews' ? input : undefined;
    const res = await call(path, sid, body);
    assert.equal(res.code, 403, path);
    assert.ok(res.cookies.some((c) => c.includes('c108-sid=;') && c.includes('Max-Age=0')));
    const other = await start();
    assert.equal((await call(other.callback, other.cookie)).code, 403);
  }
  assert.equal(db.list()[0]?.version, 1);
});

test('認証成功後のみ管理画面を表示し、ログアウト後や期限切れは403', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const db = new ReviewStore(':memory:', target);
  t.after(() => db.close());
  const { call, signIn } = harness(db);
  const sid = await signIn();
  assert.match(String((await call('/', sid)).body), /id="workspace"/);
  for (const path of ['/app.css', '/app.js']) assert.equal((await call(path, sid)).code, 200);
  assert.equal((await call('/missing', sid)).code, 404);
  assert.equal((await call('/auth/logout', sid, {})).code, 200);
  assert.equal((await call('/', sid)).code, 403);
  const expired = await signIn();
  t.mock.timers.tick(3600 * 1000);
  for (const path of routes) assert.equal((await call(path, expired)).code, 403, path);
});
