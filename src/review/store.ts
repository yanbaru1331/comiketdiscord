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
      CREATE TABLE IF NOT EXISTS reviews (
        id TEXT PRIMARY KEY, source TEXT NOT NULL, draft TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','excluded')),
        version INTEGER NOT NULL DEFAULT 1, editor TEXT, updated TEXT, changed INTEGER NOT NULL DEFAULT 0
      );
    `);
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

  ingest(sources: Source[]) {
    // A new Discord snapshot must never silently replace a human edit.
    const put = this.db.prepare(`
      INSERT INTO reviews(id,source,draft) VALUES (?,?,?)
      ON CONFLICT(id) DO UPDATE SET source=excluded.source,
        draft=CASE WHEN editor IS NULL THEN excluded.draft ELSE reviews.draft END,
        changed=1, status='draft', version=version+1
      WHERE reviews.source <> excluded.source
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

  list() {
    return this.db
      .prepare("SELECT * FROM reviews ORDER BY json_extract(source,'$.postedAt')")
      .all()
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

  save(id: string, version: number, status: Status, draft: Draft, editor: Person) {
    return (
      this.db
        .prepare(
          `
      UPDATE reviews SET draft=?,status=?,version=version+1,editor=?,updated=?,changed=0
      WHERE id=? AND version=?
    `,
        )
        .run(
          JSON.stringify(draft),
          status,
          JSON.stringify(editor),
          new Date().toISOString(),
          id,
          version,
        ).changes === 1
    );
  }
}
