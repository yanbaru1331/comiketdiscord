import { auth, sheets, type sheets_v4 } from 'googleapis/build/src/apis/sheets/index.js';
import { drive } from 'googleapis/build/src/apis/drive/index.js';
import { archiveTitle, backupTables, formatId, unpack, type Snapshot, type Tab } from './backup.js';

export function requestsFor(tabs: Tab[], existing: sheets_v4.Schema$SheetProperties[]) {
  const requests: sheets_v4.Schema$Request[] = [];
  let newId = 1 + Math.max(0, ...existing.map((x) => x.sheetId ?? 0));
  for (const tab of tabs) {
    const suffix = tab.title.match(/_\d{16,20}$/)?.[0];
    const old = existing.find(
      (p) =>
        p.title === tab.title ||
        (suffix && p.title?.startsWith('購入_') && p.title.endsWith(suffix)),
    );
    const sheetId = old?.sheetId ?? newId++;
    const gridProperties = {
      rowCount: Math.max(3, tab.rows.length),
      columnCount: Math.max(...tab.rows.map((r) => r.length)),
      frozenRowCount: tab.hidden ? 0 : tab.header + 1,
    };
    const properties = { sheetId, title: tab.title, gridProperties, hidden: !!tab.hidden };
    if (!old) requests.push({ addSheet: { properties } });
    else
      requests.push({
        updateSheetProperties: {
          properties,
          fields: 'title,hidden,gridProperties(rowCount,columnCount,frozenRowCount)',
        },
      });
    // Explicit stringValue preserves snowflakes and never interprets Discord text as a formula.
    requests.push({
      updateCells: {
        range: { sheetId },
        fields: 'userEnteredValue',
        rows: tab.rows.map((row) => ({
          values: row.map((value) => ({
            userEnteredValue:
              typeof value === 'number'
                ? { numberValue: value }
                : typeof value === 'boolean'
                  ? { boolValue: value }
                  : { stringValue: value },
          })),
        })),
      },
    });
    if (tab.hidden) continue;
    requests.push({
      repeatCell: {
        range: { sheetId, startRowIndex: tab.header, endRowIndex: tab.header + 1 },
        cell: {
          userEnteredFormat: {
            backgroundColor: { red: 0.19, green: 0.22, blue: 0.45 },
            textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } },
          },
        },
        fields: 'userEnteredFormat(backgroundColor,textFormat)',
      },
    });
    if (tab.header === 1 && tab.rows.length > 2)
      requests.push({
        setDataValidation: {
          range: {
            sheetId,
            startRowIndex: 2,
            endRowIndex: tab.rows.length,
            startColumnIndex: 0,
            endColumnIndex: 1,
          },
          rule: { condition: { type: 'BOOLEAN' }, strict: true, showCustomUi: true },
        },
      });
    if (!old)
      requests.push({
        updateDimensionProperties: {
          range: {
            sheetId,
            dimension: 'COLUMNS',
            startIndex: 0,
            endIndex: Math.min(5, gridProperties.columnCount),
          },
          properties: { pixelSize: 175 },
          fields: 'pixelSize',
        },
      });
  }
  return requests;
}

export function sheetsTarget(env: NodeJS.ProcessEnv) {
  const spreadsheetId = env.REVIEW_BACKUP_SHEET_ID?.trim();
  const keyFile = env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  if (!spreadsheetId || !keyFile) return;
  if (!/^[\w-]{20,}$/.test(spreadsheetId) || spreadsheetId === env.GOOGLE_SHEET_ID)
    throw Error('バックアップ専用のIDを指定してください');
  const credentials = new auth.GoogleAuth({
    keyFile,
    scopes: [
      'https://www.googleapis.com/auth/spreadsheets',
      'https://www.googleapis.com/auth/drive.metadata.readonly',
    ],
  });
  const client = sheets({ version: 'v4', auth: credentials }).spreadsheets;
  const permissions = drive({ version: 'v3', auth: credentials }).permissions;
  const options = { timeout: 30000, retry: false };
  async function checkSharing() {
    let pageToken: string | undefined;
    let seen = false;
    do {
      const { data } = await permissions.list(
        { fileId: spreadsheetId, pageToken, fields: 'nextPageToken,permissions(type)' },
        options,
      );
      for (const p of data.permissions ?? []) {
        if (p.type !== 'user') throw Error('個人アカウントだけに共有した専用ファイルが必要です');
        seen = true;
      }
      pageToken = data.nextPageToken ?? undefined;
    } while (pageToken);
    if (!seen) throw Error('共有範囲を確認できません');
  }
  async function read(range: string) {
    const r = await client.values.get(
      { spreadsheetId, range: "'" + archiveTitle + "'!" + range },
      options,
    );
    return (r.data.values ?? []) as string[][];
  }
  return {
    async restore() {
      await checkSharing();
      return unpack(await read('A:E'));
    },
    async publish(snapshot: Snapshot) {
      await checkSharing();
      const meta = await client.get(
        { spreadsheetId, fields: 'sheets(properties(sheetId,title))' },
        options,
      );
      const existing = (meta.data.sheets ?? []).map((s) => s.properties!);
      if (existing.some((p) => p.title === archiveTitle)) {
        const row = (await read('A1:C1'))[0];
        if (
          row?.[0] !== formatId ||
          row[1] !== snapshot.instance ||
          !Number.isSafeInteger(Number(row[2])) ||
          Number(row[2]) > snapshot.revision
        )
          throw Error('バックアップの所有元または版が異なります');
      } else if (existing.some((p) => p.title === 'Comiket_設定' || p.title?.startsWith('購入_'))) {
        throw Error('既存のタブを保護するために停止しました');
      }
      const requests = requestsFor(backupTables(snapshot), existing);
      await client.batchUpdate({ spreadsheetId, requestBody: { requests } }, options);
    },
  };
}
