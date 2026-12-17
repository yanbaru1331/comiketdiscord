import { createServer } from 'node:http';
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
const server = createServer(
  { requestTimeout: 15000 },
  createApp(db, { ...target, origin, clientId, secret }),
);
server.listen(port, '127.0.0.1', () =>
  console.log('C108 review: 127.0.0.1:' + port + ' / Redirect: ' + origin + '/auth/callback'),
);
