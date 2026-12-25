import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp, type Settings } from '../src/review/app.js';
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
function harness(db: ReviewStore, config: Settings = settings) {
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
const routes = [
  '/',
  '/app.css',
  '/app.js',
  '/login.js',
  '/api/channels',
  '/api/import',
  '/api/backup',
  '/api/reviews',
  '/missing',
];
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

import { checkedPairs, channelKey } from '../src/review/channels.js';
import { purchaseList } from '../src/review/publish.js';
import { backupTables, pack, unpack, BackupWorker } from '../src/review/backup.js';
import { requestsFor } from '../src/review/sheets.js';
const src = '7'.repeat(18),
  dest = '8'.repeat(18);
const pair = { label: '1日目 東123', source: src, destination: dest };
const directory = {
  categories: [
    { id: 'cat1', name: '希望' },
    { id: 'cat2', name: '当日' },
  ],
  channels: [
    {
      id: src,
      category: 'cat1',
      name: 'day1_東123_ちゃんと購入',
      ...channelKey('day1_東123_ちゃんと購入'),
    },
    { id: dest, category: 'cat2', name: '東-123', ...channelKey('東-123') },
  ],
};
test('日程ごとの複数の購入希望チャンネルを同一会場へ紐づける', () => {
  assert.deepEqual(channelKey('day3_東123_ちゃんと購入'), { day: '3', key: '東123' });
  assert.equal(channelKey('西12_購入報告').key, channelKey('西-12').key);
  const more = { ...pair, source: 'other' };
  assert.equal(checkedPairs([pair, more], directory), null);
  assert.equal(checkedPairs([pair, pair], directory), null);
  assert.equal(checkedPairs([{ ...pair, destination: src }], directory), null);
  const channels = Array.from({ length: 80 }, (_, i) => ({
    ...directory.channels[0]!,
    id: String(i),
  }));
  const pairs = channels.map((c) => ({ ...pair, source: c.id }));
  assert.deepEqual(
    checkedPairs(pairs, { ...directory, channels: [...directory.channels, ...channels] }),
    pairs,
  );
});
test('カテゴリー設定・再取り込み・確定・当日用データ・解除の分離', async (t) => {
  const db = new ReviewStore(':memory:', target);
  t.after(() => db.close());
  const discord = {
    directory: async () => directory,
    posts: async (id: string) => {
      assert.equal(id, src);
      return [source];
    },
  };
  const { call, signIn, revoke } = harness(db, { ...settings, discord });
  const sid = await signIn();
  const path = '/api/channels';
  assert.equal((await call(path, sid)).code, 200);
  assert.equal(
    (await call(path, sid, { version: 1, pairs: [{ ...pair, destination: 'unknown' }] })).code,
    400,
  );
  assert.equal((await call(path, sid, { version: 1, pairs: [pair] })).code, 200);
  assert.equal((await call(path, sid, { version: 1, pairs: [] })).code, 409);
  assert.equal((await call('/api/import?source=' + dest, sid, {})).code, 404);
  const result = await call('/api/import?source=' + src, sid, {});
  assert.equal(result.code, 200);
  assert.equal(JSON.parse(result.body).imported, 1);
  assert.deepEqual(db.list(), []);
  assert.equal(purchaseList(db, src)?.items.length, 0);
  const body = { version: 1, id: source.id, draft, status: 'approved' };
  assert.equal((await call('/api/reviews?source=' + target.channelId, sid, body)).code, 409);
  assert.equal((await call('/api/reviews?source=' + src, sid, body)).code, 200);
  const onSite = purchaseList(db, src)!;
  assert.equal(onSite.route.destination, dest);
  assert.equal(onSite.items[0]?.unitPrice, 500);
  assert.equal((await call(path, sid, { version: 2, pairs: [] })).code, 200);
  assert.equal(purchaseList(db, src), undefined);
  assert.equal(db.list(src).length, 1);
  revoke();
  assert.equal((await call(path, sid, { version: 3, pairs: [pair] })).code, 403);
});
test('復元データは全件を保持。希望者別の集計は確定分のみでユーザー入力は文字列', (t) => {
  const db = new ReviewStore(':memory:', target),
    other = new ReviewStore(':memory:', target);
  t.after(() => {
    db.close();
    other.close();
  });
  db.configure(1, [pair]);
  db.ingest([source, { ...source, id: '123' }], src);
  db.save(
    source.id,
    1,
    'approved',
    {
      ...draft,
      circle: '=1+1',
      products: [{ name: '新刊', price: 500, quantity: 3, requester: 'A×2、B' }],
    },
    user,
    src,
  );
  const snapshot = db.snapshot();
  const tabs = backupTables(snapshot);
  assert.equal(tabs[1]?.rows[0]?.[7], 1500);
  assert.deepEqual(tabs[1]?.rows[0]?.slice(11), [2, 1, 0]);
  const req = requestsFor(tabs, []);
  const encoded = JSON.stringify(req);
  assert.ok(encoded.includes('"stringValue":"=1+1"'));
  assert.ok(!encoded.includes('formulaValue'));
  const cells = pack(snapshot);
  other.restore(unpack(cells));
  assert.deepEqual(other.snapshot(), snapshot);
  cells[1]![0] += 'x';
  assert.throws(() => unpack(cells));
  assert.throws(() => other.restore(snapshot));
});
test('Google障害中の更新と同期中の更新は次回送信し、同じ版は重複送信しない', async (t) => {
  const db = new ReviewStore(':memory:', target);
  t.after(() => db.close());
  const seen: number[] = [];
  const worker = new BackupWorker(db, async (snap) => {
    seen.push(snap.revision);
    if (seen.length === 1) throw Error('offline');
    if (seen.length === 2) db.ingest([source]);
  });
  await worker.tick();
  assert.equal(worker.status().status, 'failed');
  db.configure(1, [pair]);
  await worker.tick();
  assert.equal(seen.length, 1);
  await worker.tick(Date.now() + 61000);
  assert.equal(worker.status().status, 'pending');
  await worker.tick();
  await worker.tick();
  assert.deepEqual(seen, [1, 2, 3]);
  assert.equal(worker.status().status, 'ok');
});

import { visibleToRole } from '../src/review/channels.js';
import { ChannelType, PermissionFlagsBits, type APIChannel } from 'discord.js';
test('Botだけが読めるチャンネルは選択肢から除外する', () => {
  const bits = String(PermissionFlagsBits.ReadMessageHistory | PermissionFlagsBits.ViewChannel);
  const roles = [
    { id: guildId, permissions: bits },
    { id: target.roleId, permissions: '0' },
  ];
  const deny = { id: guildId, type: 0, deny: bits, allow: '0' };
  const allow = { id: target.roleId, type: 0, allow: bits, deny: '0' };
  const isVisible = (rules: (typeof deny)[]) =>
    visibleToRole(
      { type: ChannelType.GuildText, permission_overwrites: rules } as APIChannel,
      guildId,
      target.roleId,
      roles,
    );
  assert.ok(isVisible([]));
  assert.ok(!isVisible([deny]));
  assert.ok(isVisible([deny, allow]));
});
