import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import type { ReviewStore } from './store.js';
import type { Draft, Source } from './model.js';

export type Snapshot = ReturnType<ReviewStore['snapshot']>;
export type Value = string | number | boolean;
export type Tab = { title: string; rows: Value[][]; header: number; hidden?: boolean };
export const archiveTitle = 'Comiket_復元';
export const formatId = 'comiket-review-v1';

export function pack(snapshot: Snapshot) {
  const payload = gzipSync(JSON.stringify(snapshot)).toString('base64');
  const digest = createHash('sha256').update(payload).digest('hex');
  return [
    [formatId, snapshot.instance, String(snapshot.revision), digest, new Date().toISOString()],
    ...payload.match(/.{1,40000}/g)!.map((chunk) => [chunk]),
  ];
}
export function unpack(rows: string[][]): Snapshot {
  const [header, ...chunks] = rows;
  const payload = chunks.map((row) => row[0]).join('');
  if (header?.[0] !== formatId || header[3] !== createHash('sha256').update(payload).digest('hex'))
    throw Error('復元データが不完全です');
  const snapshot = JSON.parse(
    gunzipSync(Buffer.from(payload, 'base64'), { maxOutputLength: 128 * 1024 * 1024 }).toString(
      'utf8',
    ),
  ) as Snapshot;
  if (snapshot.instance !== header[1] || String(snapshot.revision) !== header[2])
    throw Error('復元データの版が一致しません');
  return snapshot;
}

function requestedBy(raw: string, quantity: number | null) {
  const parts = raw
    .split(/[、,，\n]/)
    .map((x) => x.trim())
    .filter(Boolean);
  const counts = new Map<string, number>();
  for (const part of parts) {
    const m = part.match(/^(.+?)\s*[×*]\s*(\d+)$/);
    const name = m ? m[1]!.trim() : part;
    const n = m ? Number(m[2]) : parts.length === 1 ? (quantity ?? 1) : 1;
    if (!Number.isSafeInteger(n) || n <= 0 || n > 99999999) continue;
    counts.set(name, (counts.get(name) ?? 0) + n);
  }
  return counts;
}

export function backupTables(s: Snapshot): Tab[] {
  const config: Value[][] = [['表示名', 'ちゃんと購入用 ID', '当日用 ID', '一覧タブ']];
  const tabs: Tab[] = [];
  const groups = new Map(s.config.pairs.map((pair) => [pair.source, pair]));
  for (const r of s.rows) {
    const id = String(r.channel_id ?? s.legacy);
    if (!groups.has(id))
      groups.set(id, {
        source: id,
        destination: '',
        label: id === s.legacy ? 'C108 西12' : '解除済み',
      });
  }
  for (const pair of groups.values()) {
    const title =
      '購入_' + pair.label.replace(/[\\/:?*\[\]\x00-\x1f]/g, '_').slice(0, 58) + '_' + pair.source;
    config.push([pair.label, pair.source, pair.destination, title]);
    const lines = s.rows
      .filter((r) => (r.channel_id ?? s.legacy) === pair.source)
      .flatMap((r) => {
        const d = JSON.parse(String(r.draft)) as Draft;
        const source = JSON.parse(String(r.source)) as Source;
        return d.products.map((p) => ({
          r,
          d,
          source,
          p,
          counts: requestedBy(p.requester, p.quantity),
        }));
      })
      .sort((a, b) => a.d.location.localeCompare(b.d.location, 'ja', { numeric: true }));
    const names = [...new Set(lines.flatMap((l) => [...l.counts.keys()]))].sort((a, b) =>
      a.localeCompare(b, 'ja', { numeric: true }),
    );
    const approved = lines.filter((l) => l.r.status === 'approved');
    const total = (n: number | null, p: number | null) => (n !== null && p !== null ? n * p : 0);
    const rows: Value[][] = [
      [
        '確定分集計',
        '',
        '',
        '',
        '',
        '',
        approved.reduce((v, { p }) => v + (p.quantity ?? 0), 0),
        approved.reduce((v, { p }) => v + total(p.quantity, p.price), 0),
        '',
        '',
        '',
        ...names.map((n) => approved.reduce((v, l) => v + (l.counts.get(n) ?? 0), 0)),
      ],
      [
        '購入対象',
        '優先度',
        '場所',
        'サークル名',
        '買うもの',
        '金額/冊',
        '冊数',
        '合計金額',
        'メモ',
        '希望者',
        'URL',
        ...names,
        '確認状況',
        'Discord投稿',
        '内訳確認',
      ],
    ];
    for (const { r, d, source, p, counts } of lines) {
      const mismatch = [...counts.values()].reduce((a, b) => a + b, 0) !== p.quantity;
      rows.push([
        r.status === 'approved',
        d.priority ?? '',
        d.location,
        d.circle,
        p.name,
        p.price ?? '',
        p.quantity ?? '',
        p.price === null || p.quantity === null ? '' : total(p.quantity, p.price),
        d.memo,
        p.requester,
        source.urls[0] ?? '',
        ...names.map((n) => counts.get(n) ?? ''),
        r.status === 'approved' ? '確定' : r.status === 'excluded' ? '除外' : '未確定',
        'https://discord.com/channels/' + s.guildId + '/' + pair.source + '/' + source.id,
        mismatch ? '冊数を確認' : '',
      ]);
    }
    tabs.push({ title, rows, header: 1 });
  }
  return [
    { title: 'Comiket_設定', rows: config, header: 0 },
    ...tabs,
    { title: archiveTitle, rows: pack(s), header: 0, hidden: true },
  ];
}

export class BackupWorker {
  private done = 0;
  private retryAt = 0;
  private running = false;
  private lastSuccess: string | null = null;
  constructor(
    private store: ReviewStore,
    private publish: (snapshot: Snapshot) => Promise<void>,
  ) {}
  status() {
    const status = this.running
      ? 'syncing'
      : this.retryAt
        ? 'failed'
        : this.done === this.store.revision().revision
          ? 'ok'
          : 'pending';
    return { status, lastSuccess: this.lastSuccess };
  }
  async tick(now = Date.now()) {
    if (this.running || now < this.retryAt) return;
    this.running = true;
    try {
      if (this.done === this.store.revision().revision) return;
      const snapshot = this.store.snapshot();
      await this.publish(snapshot);
      this.done = snapshot.revision;
      this.retryAt = 0;
      this.lastSuccess = new Date().toISOString();
    } catch (error) {
      this.retryAt = Date.now() + 60000;
      const code = (error as { code?: unknown })?.code;
      console.warn(
        'Google Sheets への同期を再試行します',
        typeof code === 'number' ? code : '接続・共有・保存先を確認',
      );
    } finally {
      this.running = false;
    }
  }
}
