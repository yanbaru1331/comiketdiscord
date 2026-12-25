import type { Pair, PairConfig } from './channels.js';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import type { ReviewTarget } from './config.js';
import { suggest, type Source, type Draft, type Status, type Person } from './model.js';

export function openReviewStore(target: ReviewTarget) {
  process.umask(0o077);
  mkdirSync('data', { recursive: true, mode: 0o700 });
  return new ReviewStore('data/c108-west1.sqlite3', target);
}

export class ReviewStore {
  private readonly db: DatabaseSync;
  constructor(
    file: string,
    private readonly target: ReviewTarget,
  ) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS review_target (
        id INTEGER PRIMARY KEY CHECK (id=1), guild TEXT NOT NULL, channel TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS review_pairs (
        id INTEGER PRIMARY KEY CHECK (id=1), version INTEGER NOT NULL, pairs TEXT NOT NULL
      );
      INSERT OR IGNORE INTO review_pairs VALUES(1,1,'[]');
      CREATE TABLE IF NOT EXISTS reviews (
        id TEXT PRIMARY KEY, source TEXT NOT NULL, draft TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','excluded')),
        version INTEGER NOT NULL DEFAULT 1, editor TEXT, updated TEXT, changed INTEGER NOT NULL DEFAULT 0
      );
    `);
    if (
      !this.db
        .prepare('PRAGMA table_info(reviews)')
        .all()
        .some((c) => c.name === 'channel_id')
    ) {
      this.db.exec('ALTER TABLE reviews ADD COLUMN channel_id TEXT');
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS by_channel ON reviews(channel_id)');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS replica (id INTEGER PRIMARY KEY CHECK(id=1), instance TEXT NOT NULL, revision INTEGER NOT NULL);
      CREATE TRIGGER IF NOT EXISTS review_insert AFTER INSERT ON reviews BEGIN
        UPDATE replica SET revision=revision+1;
      END;
      CREATE TRIGGER IF NOT EXISTS review_edit AFTER UPDATE ON reviews BEGIN
        UPDATE replica SET revision=revision+1;
      END;
      CREATE TRIGGER IF NOT EXISTS review_remove AFTER DELETE ON reviews BEGIN
        UPDATE replica SET revision=revision+1;
      END;
      CREATE TRIGGER IF NOT EXISTS channels_edit AFTER UPDATE ON review_pairs BEGIN
        UPDATE replica SET revision=revision+1;
      END;
    `);
    this.db.prepare('INSERT OR IGNORE INTO replica VALUES(1,?,1)').run(randomUUID());
    // Refuse to serve another guild's data if the configuration changes.
    this.db
      .prepare('INSERT OR IGNORE INTO review_target VALUES (1, ?, ?)')
      .run(target.guildId, target.channelId);
    const match = this.db
      .prepare('SELECT 1 FROM review_target WHERE guild=? AND channel=?')
      .get(target.guildId, target.channelId);
    if (!match) {
      this.db.close();
      throw Error('保存済みのサーバーまたはチャンネルが設定と一致しません');
    }
  }
  close() {
    this.db.close();
  }

  revision() {
    const row = this.db.prepare('SELECT instance,revision FROM replica').get()!;
    return { instance: String(row.instance), revision: Number(row.revision) };
  }

  snapshot() {
    this.db.exec('BEGIN');
    try {
      const data = {
        ...this.revision(),
        guildId: this.target.guildId,
        legacy: this.target.channelId,
        config: this.configuration(),
        rows: this.db.prepare('SELECT * FROM reviews ORDER BY id').all(),
      };
      this.db.exec('COMMIT');
      return data;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  restore(snapshot: ReturnType<ReviewStore['snapshot']>) {
    if (snapshot.guildId !== this.target.guildId || snapshot.legacy !== this.target.channelId)
      throw Error('対象が一致しません');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.revision().revision !== 1 || this.db.prepare('SELECT 1 FROM reviews LIMIT 1').get())
        throw Error('復元先は空のDBが必要です');
      this.db
        .prepare('UPDATE review_pairs SET version=?,pairs=?')
        .run(snapshot.config.version, JSON.stringify(snapshot.config.pairs));
      const insert = this.db.prepare(
        'INSERT INTO reviews(id,channel_id,source,draft,status,version,editor,updated,changed) VALUES(?,?,?,?,?,?,?,?,?)',
      );
      for (const r of snapshot.rows)
        insert.run(
          r.id!,
          r.channel_id ?? null,
          r.source!,
          r.draft!,
          r.status!,
          r.version!,
          r.editor ?? null,
          r.updated ?? null,
          r.changed!,
        );
      this.db
        .prepare('UPDATE replica SET instance=?,revision=?')
        .run(snapshot.instance, snapshot.revision);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  configuration(): PairConfig {
    const row = this.db.prepare('SELECT * FROM review_pairs WHERE id=1').get()!;
    return { version: Number(row.version), pairs: JSON.parse(String(row.pairs)) };
  }

  configure(version: number, pairs: Pair[]) {
    return (
      this.db
        .prepare('UPDATE review_pairs SET version=version+1,pairs=? WHERE id=1 AND version=?')
        .run(JSON.stringify(pairs), version).changes === 1
    );
  }

  contains(channel: string) {
    return (
      channel === this.target.channelId ||
      this.configuration().pairs.some((p) => p.source === channel)
    );
  }

  ingest(sources: Source[], channel = this.target.channelId) {
    if (!this.contains(channel)) throw Error('取り込み対象が変更されました');
    // A new Discord snapshot must never silently replace a human edit.
    const put = this.db.prepare(`
      INSERT INTO reviews(id,source,draft,channel_id) VALUES (?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET source=excluded.source,
        draft=CASE WHEN editor IS NULL THEN excluded.draft ELSE reviews.draft END,
        changed=1, status='draft', version=version+1
      WHERE reviews.source <> excluded.source AND COALESCE(reviews.channel_id,?)=excluded.channel_id
    `);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      let count = 0;
      for (const source of sources) {
        count += Number(
          put.run(
            source.id,
            JSON.stringify(source),
            JSON.stringify(suggest(source, this.target.singleBook)),
            channel,
            this.target.channelId,
          ).changes,
        );
      }
      this.db.exec('COMMIT');
      return count;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  list(channel = this.target.channelId) {
    return this.db
      .prepare(
        "SELECT * FROM reviews WHERE COALESCE(channel_id,?)=? ORDER BY json_extract(source,'$.postedAt')",
      )
      .all(this.target.channelId, channel)
      .map((row) => ({
        id: String(row.id),
        source: JSON.parse(String(row.source)) as Source,
        draft: JSON.parse(String(row.draft)) as Draft,
        status: row.status as Status,
        version: Number(row.version),
        changed: !!row.changed,
        editor: row.editor ? (JSON.parse(String(row.editor)) as Person) : null,
        updated: row.updated,
      }));
  }

  save(
    id: string,
    version: number,
    status: Status,
    draft: Draft,
    editor: Person,
    channel = this.target.channelId,
  ) {
    return (
      this.db
        .prepare(
          `
      UPDATE reviews SET draft=?,status=?,version=version+1,editor=?,updated=?,changed=0
      WHERE id=? AND version=? AND COALESCE(channel_id,?)=?
    `,
        )
        .run(
          JSON.stringify(draft),
          status,
          JSON.stringify(editor),
          new Date().toISOString(),
          id,
          version,
          this.target.channelId,
          channel,
        ).changes === 1
    );
  }
}
