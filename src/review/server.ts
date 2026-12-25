import { BackupWorker } from './backup.js';
import { sheetsTarget } from './sheets.js';
import { createServer } from 'node:http';
import { discordAccess } from './channels.js';
import { createApp } from './app.js';
import { openReviewStore } from './store.js';
import { reviewTarget } from './config.js';

const target = reviewTarget(process.env);
const port = Number(process.env.REVIEW_PORT || 3180);
const origin = process.env.REVIEW_ORIGIN || 'http://127.0.0.1:' + port;
const clientId = process.env.DISCORD_APPLICATION_ID ?? '';
const secret = process.env.DISCORD_CLIENT_SECRET ?? '';
if (!secret || !clientId)
  console.warn('Discord OAuth2 未設定。ログインとデータへのアクセスを停止しています。');
const db = openReviewStore(target);
const discord = process.env.DISCORD_TOKEN
  ? discordAccess(target.guildId, process.env.DISCORD_TOKEN, target.roleId)
  : undefined;
function startBackup() {
  try {
    const sheets = sheetsTarget(process.env);
    if (!sheets) return;
    const worker = new BackupWorker(db, sheets.publish);
    void worker.tick();
    setInterval(() => void worker.tick(), 5000).unref();
    return () => worker.status();
  } catch {
    console.warn('バックアップ先の設定を確認してください');
    return () => ({ status: 'failed', lastSuccess: null });
  }
}
const backup = startBackup();
const server = createServer(
  { requestTimeout: 15000 },
  createApp(db, { ...target, origin, clientId, secret, discord, backup }),
);
server.listen(port, '127.0.0.1', () =>
  console.log('C108 review: 127.0.0.1:' + port + ' / Redirect: ' + origin + '/auth/callback'),
);
