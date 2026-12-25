import { fetchPosts } from './posts.js';
import { REST, Routes, type APIChannel } from 'discord.js';
import { reviewTarget } from './config.js';
import { openReviewStore } from './store.js';

async function run() {
  const target = reviewTarget(process.env);
  const { guildId, archiveId, channelId } = target;
  if (!process.env.DISCORD_TOKEN) throw Error('Discord設定を確認してください');
  const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
  const channel = (await rest.get(Routes.channel(channelId))) as APIChannel;
  if (
    !('guild_id' in channel) ||
    channel.guild_id !== guildId ||
    !('parent_id' in channel) ||
    channel.parent_id !== archiveId
  )
    throw Error('C108アーカイブの対象チャンネルではありません');
  const sources = await fetchPosts(rest, channelId);
  if (!sources.length) throw Error('投稿が0件です。履歴の閲覧権限を確認してください');
  const store = openReviewStore(target);
  try {
    const changed = store.ingest(sources);
    const users = sources.flatMap((s) => s.reactions.flatMap((r) => r.users));
    console.log(
      `C108 1日目 西12: 投稿 ${sources.length} 件、変更 ${changed} 件、リアクション延べ ${users.length} 人`,
    );
  } finally {
    store.close();
  }
}

run().catch((e: unknown) => {
  console.error('取り込みに失敗しました。', e instanceof Error ? e.message : '不明なエラー');
  process.exitCode = 1;
});
