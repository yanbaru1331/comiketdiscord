import { mkdirSync, openSync, closeSync } from 'node:fs';
import { reviewTarget } from './config.js';
import { ReviewStore } from './store.js';
import { sheetsTarget } from './sheets.js';

async function restore() {
  const target = reviewTarget(process.env);
  const sheets = sheetsTarget(process.env);
  if (!sheets) throw Error('設定不足');
  const snapshot = await sheets.restore();
  process.umask(0o077);
  mkdirSync('data', { recursive: true, mode: 0o700 });
  const path = 'data/restored-' + Date.now() + '.sqlite3';
  closeSync(openSync(path, 'wx', 0o600));
  const db = new ReviewStore(path, target);
  try {
    db.restore(snapshot);
    console.log('復元先', path, '投稿数', db.snapshot().rows.length);
  } finally {
    db.close();
  }
}
restore().catch(() => {
  console.error(
    '復元できません。共有範囲・認証・対象サーバー・バックアップ内容を確認してください。',
  );
  process.exitCode = 1;
});
