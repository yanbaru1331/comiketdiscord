export type ReviewTarget = {
  guildId: string;
  roleId: string;
  archiveId: string;
  channelId: string;
  singleBook: string;
};

export function reviewTarget(env: NodeJS.ProcessEnv): ReviewTarget {
  function id(key: string) {
    const value = env[key]?.trim();
    if (!value || !/^\d{16,20}$/.test(value)) {
      throw new Error(`${key} に Discord ID を設定してください`);
    }
    return value;
  }
  return {
    guildId: id('DISCORD_GUILD_ID'),
    roleId: id('REVIEW_ROLE_ID'),
    archiveId: id('REVIEW_CATEGORY_ID'),
    channelId: id('REVIEW_CHANNEL_ID'),
    singleBook: id('REVIEW_SINGLE_BOOK_EMOJI_ID'),
  };
}
