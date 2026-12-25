import { REST, Routes, type APIMessage, type APIUser } from 'discord.js';
import type { Person, Reaction, Source } from './model.js';

function person(u: APIUser): Person {
  return { id: u.id, name: u.global_name || u.username };
}

async function readReactions(rest: REST, message: APIMessage) {
  const result: Reaction[] = [];
  for (const reaction of message.reactions ?? []) {
    const { id, name } = reaction.emoji;
    if (!name) throw new Error('使用できない絵文字があります');
    const key = encodeURIComponent(id ? name + ':' + id : name);
    const users = new Map<string, Person>();
    for (const type of reaction.count_details?.burst ? ['0', '1'] : ['0']) {
      const query = new URLSearchParams({ limit: '100', type });
      for (;;) {
        const page = (await rest.get(
          Routes.channelMessageReaction(message.channel_id, message.id, key),
          {
            query,
          },
        )) as APIUser[];
        for (const user of page) if (!user.bot) users.set(user.id, person(user));
        if (page.length < 100) break;
        query.set('after', page.at(-1)!.id);
      }
    }
    result.push({ id, name, users: [...users.values()].sort((a, b) => a.id.localeCompare(b.id)) });
  }
  return result.sort((a, b) => (a.id ?? a.name).localeCompare(b.id ?? b.name));
}

export async function fetchPosts(rest: REST, channelId: string): Promise<Source[]> {
  const query = new URLSearchParams({ limit: '100' });
  const sources: Source[] = [];
  for (;;) {
    const messages = (await rest.get(Routes.channelMessages(channelId), { query })) as APIMessage[];
    for (const m of messages) {
      if (
        m.content?.trim() === '!当日リスト' ||
        m.author.bot ||
        m.webhook_id ||
        ![0, 19].includes(m.type)
      )
        continue;
      if (!m.content && !m.embeds.length && !m.attachments.length)
        throw Error('投稿本文の読み取り権限を確認してください');
      const urls = [...new Set(m.content.match(/https?:\/\/[^\s<>]+/g) ?? [])];
      const images = new Set<string>();
      for (const e of m.embeds) {
        const image = e.image || e.thumbnail;
        if (image) images.add(image.proxy_url || image.url);
      }
      for (const a of m.attachments)
        if (a.content_type?.startsWith('image/')) images.add(a.proxy_url || a.url);
      sources.push({
        id: m.id,
        postedAt: m.timestamp,
        author: person(m.author),
        content: m.content,
        description: m.embeds
          .map((e) => e.description)
          .filter(Boolean)
          .join('\n'),
        account: m.embeds.find((e) => e.author)?.author?.name ?? '',
        urls,
        images: [...images],
        reactions: await readReactions(rest, m),
      });
    }
    if (messages.length < 100) break;
    query.set('before', messages.at(-1)!.id);
  }
  return sources;
}
