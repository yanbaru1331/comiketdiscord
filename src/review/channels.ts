import {
  ChannelType,
  REST,
  Routes,
  PermissionFlagsBits,
  type APIRole,
  type APIChannel,
} from 'discord.js';
import { fetchPosts } from './posts.js';
import type { Source } from './model.js';

export type Channel = { id: string; name: string; category: string; key: string; day: string };
export type Directory = { categories: { id: string; name: string }[]; channels: Channel[] };
export type Pair = { source: string; destination: string; label: string };
export type PairConfig = { version: number; pairs: Pair[] };
export interface DiscordAccess {
  directory(): Promise<Directory>;
  posts(source: string): Promise<Source[]>;
}

export function channelKey(name: string) {
  const text = name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_ー‐-]/g, '')
    .replace(/(ちゃんと購入用?|購入報告|当日用?|本番用?)$/, '');
  const match = text.match(/^(?:day(\d+)|(\d+)日目)/);
  const day = match?.[1] ?? match?.[2] ?? '';
  return { day, key: text.slice(match?.[0].length ?? 0) };
}

export function directoryFrom(raw: APIChannel[]): Directory {
  const categories = raw.flatMap((c) =>
    c.type === ChannelType.GuildCategory ? [{ id: c.id, name: c.name }] : [],
  );
  const ids = new Set(categories.map((c) => c.id));
  const channels = raw.flatMap((c) =>
    c.type === ChannelType.GuildText && c.parent_id && ids.has(c.parent_id)
      ? [{ id: c.id, name: c.name, category: c.parent_id, ...channelKey(c.name) }]
      : [],
  );
  return { categories, channels };
}

// Imports are shared with every holder of the review role. Do not expose
// channels that require a different privileged role held only by the bot.
export function visibleToRole(
  channel: APIChannel,
  guildId: string,
  roleId: string,
  roles: Pick<APIRole, 'id' | 'permissions'>[],
) {
  if (channel.type !== ChannelType.GuildCategory && channel.type !== ChannelType.GuildText)
    return false;
  const base = roles.find((r) => r.id === guildId);
  const role = roles.find((r) => r.id === roleId);
  if (!base || !role) return false;
  let bits = BigInt(base.permissions) | BigInt(role.permissions);
  if (bits & PermissionFlagsBits.Administrator) return true;
  for (const id of [guildId, roleId]) {
    const rule = channel.permission_overwrites?.find((o) => o.type === 0 && o.id === id);
    if (rule) bits = (bits & ~BigInt(rule.deny)) | BigInt(rule.allow);
  }
  const required =
    PermissionFlagsBits.ViewChannel |
    (channel.type === ChannelType.GuildText ? PermissionFlagsBits.ReadMessageHistory : 0n);
  return (bits & required) === required;
}

export function discordAccess(guildId: string, token: string, roleId: string): DiscordAccess {
  const rest = new REST({ version: '10' }).setToken(token);
  return {
    async directory() {
      const raw = (await rest.get(Routes.guildChannels(guildId))) as APIChannel[];
      const roles = (await rest.get(Routes.guildRoles(guildId))) as APIRole[];
      return directoryFrom(
        raw.filter(
          (c) =>
            'guild_id' in c && c.guild_id === guildId && visibleToRole(c, guildId, roleId, roles),
        ),
      );
    },
    async posts(source) {
      return fetchPosts(rest, source);
    },
  };
}

// A source has one destination. Multiple days may share an on-site channel.
export function checkedPairs(value: unknown, directory: Directory): Pair[] | null {
  if (!Array.isArray(value)) return null;
  const ids = new Set(directory.channels.map((c) => c.id));
  const sources = new Set<string>();
  const result: Pair[] = [];
  for (const p of value) {
    if (
      !p ||
      !ids.has(p.source) ||
      !ids.has(p.destination) ||
      sources.has(p.source) ||
      typeof p.label !== 'string' ||
      !p.label.trim() ||
      p.label.length > 64
    )
      return null;
    sources.add(p.source);
    result.push({ source: p.source, destination: p.destination, label: p.label.trim() });
  }
  if (result.some((p) => sources.has(p.destination))) return null;
  return result;
}
