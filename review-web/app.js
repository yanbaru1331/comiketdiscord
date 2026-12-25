'use strict';
const $ = (id) => document.getElementById(id);
const el = (tag, text = '', cls = '') => {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = cls;
  return node;
};
const labels = { draft: '未確定', approved: '確定', excluded: '除外' };
let data,
  active,
  filter = 'all',
  dirty = false,
  busy = false,
  toastTimer;

const format = (date) =>
  new Date(date).toLocaleString('ja-JP', {
    timeZone: 'Asia/Tokyo',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
const current = () => data.items.find((r) => r.id === active);
const button = (text, fn, cls = '') => {
  const b = el('button', text, cls);
  b.type = 'button';
  b.onclick = fn;
  return b;
};
function link(url, label, image = false) {
  try {
    const u = new URL(url);
    const allowed = image
      ? /^(?:images-ext-\d+\.discordapp\.net|media\.discordapp\.net|cdn\.discordapp\.com|pbs\.twimg\.com)$/
      : /^(?:www\.)?(?:x\.com|twitter\.com|vxtwitter\.com|fxtwitter\.com|fixvx\.com|fixupx\.com)$/;
    if (u.protocol !== 'https:' || !allowed.test(u.hostname) || u.username || u.password || u.port)
      return;
    const a = el('a', label);
    a.href = u.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  } catch {
    return;
  }
}
function drawSource(s) {
  $('original').href =
    'https://discord.com/channels/' + data.guildId + '/' + data.channelId + '/' + s.id;
  const box = $('preview');
  const byline = el('div', '', 'byline');
  byline.append(el('b', s.author.name), el('time', format(s.postedAt)));
  box.replaceChildren(byline);
  const body = s.content.replace(/https?:\/\/[^\s<>]+/g, '').trim();
  if (body) box.append(el('p', body, 'note'));
  const post = el('div', '', 'post');
  if (s.account) post.append(el('b', s.account));
  if (s.description) post.append(el('span', s.description.replace(/\\([()#-])/g, '$1')));
  if (post.childNodes.length) box.append(post);
  const links = el('div', '', 'links');
  s.urls.forEach((u, i) => {
    const a = link(u, (s.urls.length > 1 ? '元リンク ' + (i + 1) : 'お品書きの投稿') + ' ↗');
    if (a) links.append(a);
  });
  box.append(links);
  box.append(el('h3', 'リアクション'));
  if (!s.reactions.length) box.append(el('small', 'リアクションなし'));
  for (const r of s.reactions) {
    const line = el('div', '', 'reaction');
    const tag = el('strong', r.id === data.singleBook ? '新刊単品' : r.name + ' ・要確認');
    tag.title = r.id || r.name;
    line.append(tag, el('span', r.users.map((u) => u.name).join('、') || '該当者なし'));
    box.append(line);
  }
  for (const url of s.images) {
    const a = link(url, '', true);
    if (!a) continue;
    a.className = 'image';
    const img = el('img');
    img.alt = 'お品書き画像を拡大';
    img.onerror = () => {
      a.replaceWith(el('small', '画像を取得できません。元の投稿をご確認ください。'));
    };
    img.src = a.href;
    a.append(img);
    box.append(a);
  }
}
function results() {
  const query = $('search').value.trim().normalize('NFKC').toLowerCase();
  return data.items.filter(
    (r) =>
      (filter === 'all' || r.status === filter) &&
      [
        r.source.author.name,
        r.source.content,
        r.source.account,
        r.source.description,
        r.draft.location,
        r.draft.circle,
        ...r.draft.products.flatMap((p) => [p.name, p.requester]),
        ...r.source.reactions.flatMap((x) => x.users.map((u) => u.name)),
      ]
        .join(' ')
        .normalize('NFKC')
        .toLowerCase()
        .includes(query),
  );
}
function badge(status) {
  return el('span', labels[status], 'badge ' + status);
}
function canLeave() {
  return !busy && (!dirty || confirm('保存していない変更を破棄しますか？'));
}
function list() {
  const count = (f) => data.items.filter((r) => f === 'all' || f === r.status).length;
  $('stats').textContent = count('approved') + ' / ' + data.items.length + ' 件 確定';
  $('meter').max = data.items.length || 1;
  $('meter').value = count('approved');
  $('filters').replaceChildren();
  for (const [key, title] of Object.entries({ all: '全件', ...labels })) {
    $('filters').append(
      button(
        title + ' ' + count(key),
        () => {
          if (!canLeave()) return;
          filter = key;
          select(results()[0]?.id);
        },
        key === filter ? 'current' : '',
      ),
    );
  }
  const rows = results();
  $('list').replaceChildren();
  for (const r of rows) {
    const b = button(
      '',
      () => {
        if (active !== r.id && canLeave()) select(r.id);
      },
      r.id === active ? 'active' : '',
    );
    const top = el('div', '', 'item-head');
    top.append(el('strong', r.draft.location || '配置未入力'), badge(r.status));
    b.append(
      top,
      el(
        'span',
        r.draft.circle || r.source.account.split(' ')[0] || r.source.author.name,
        'summary',
      ),
      el(
        'span',
        (r.draft.products
          .map((p) => p.name)
          .filter(Boolean)
          .join('、') || '商品未入力') +
          '　·　' +
          r.source.author.name,
        'summary',
      ),
    );
    $('list').append(b);
  }
  if (!rows.length) $('list').append(el('p', '該当する投稿がありません', 'empty'));
}
function addProduct(product = {}) {
  const box = el('div', '', 'product');
  const head = el('div', '', 'product-head');
  head.append(
    el('span'),
    button('削除', () => {
      box.remove();
      renumber();
      dirty = true;
    }),
  );
  function input(key, title, max, placeholder, numeric = false) {
    const label = el('label', title),
      field = el('input');
    field.dataset.key = key;
    field.type = numeric ? 'number' : 'text';
    if (numeric) {
      field.min = key === 'price' ? '0' : '1';
      field.max = '99999999';
      field.step = '1';
    } else field.maxLength = max;
    field.placeholder = placeholder;
    field.required = true;
    field.value = product[key] ?? '';
    label.append(field);
    return label;
  }
  const nums = el('div', '', 'pair numbers');
  nums.append(
    input('price', '単価（円）', 0, '未確認', true),
    input('quantity', '数量', 0, '未確認', true),
  );
  box.append(
    head,
    input('name', '商品名', 160, '商品名を入力'),
    nums,
    input('requester', '希望者', 500, '複数人は「、」で区切る'),
  );
  $('products').append(box);
  renumber();
}
function renumber() {
  const products = $('products').children;
  Array.from(products).forEach((box, i) => {
    box.querySelector('span').textContent = '商品 ' + (i + 1);
    box.querySelector('button').hidden = products.length === 1;
  });
  $('add').hidden = products.length >= 30;
}
function select(id) {
  active = id;
  dirty = false;
  list();
  const r = current();
  for (const p of document.querySelectorAll('.source,.edit')) p.hidden = !r;
  if (!r) return;
  drawSource(r.source);
  $('state').replaceChildren(badge(r.status));
  $('products').replaceChildren();
  for (const key of ['circle', 'location', 'memo', 'priority']) $(key).value = r.draft[key] ?? '';
  r.draft.products.forEach(addProduct);
  $('history').textContent = r.editor
    ? '最終更新　' + r.editor.name + '　' + format(r.updated)
    : '';
  $('updated').hidden = !r.changed;
  $('updated').textContent = '元の投稿が更新されました。希望者と数量を再確認してください。';
  $('draft').textContent = r.status === 'draft' ? '下書き保存' : '未確定に戻す';
  $('exclude').hidden = r.status === 'excluded';
  $('alert').hidden = true;
  const selected = $('list').querySelector('.active');
  if (selected) {
    const panel = $('list');
    panel.scrollLeft += selected.getBoundingClientRect().left - panel.getBoundingClientRect().left;
    if (
      selected.offsetTop + selected.offsetHeight >
        panel.scrollTop + panel.clientHeight + panel.offsetTop ||
      selected.offsetTop < panel.scrollTop + panel.offsetTop
    )
      panel.scrollTop = selected.offsetTop - panel.offsetTop;
  }
}
async function save(status) {
  if (busy) return;
  const r = current();
  const draft = {
    priority: $('priority').value.trim(),
    location: $('location').value.trim(),
    circle: $('circle').value.trim(),
    memo: $('memo').value.trim(),
    products: Array.from($('products').children, (box) =>
      Object.fromEntries(
        Array.from(box.querySelectorAll('input'), (i) => [
          i.dataset.key,
          i.type === 'number' ? (i.value === '' ? null : i.valueAsNumber) : i.value.trim(),
        ]),
      ),
    ),
  };
  if (status === 'excluded' && !confirm('この投稿を購入対象から除外しますか？')) return;
  const previous = results();
  const index = previous.findIndex((x) => x.id === r.id);
  busy = true;
  $('form').inert = true;
  $('alert').hidden = true;
  try {
    const res = await fetch('/api/reviews?source=' + data.channelId, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: r.id, version: r.version, draft, status }),
    });
    if ([401, 403].includes(res.status)) {
      dirty = false;
      location.replace('/');
      return;
    }
    if (res.status === 409)
      throw Error('他のメンバーが更新しました。入力内容を控えてから再読み込みしてください。');
    if (res.status === 400)
      throw Error('入力内容を確認してください。未入力がある場合は下書き保存できます。');
    if (!res.ok) throw Error('保存できませんでした。接続を確認して再試行してください。');
    data = await res.json();
    displayBackup(data.backup);
    const rows = results();
    const next = [...previous.slice(index + 1), ...previous.slice(0, index)].find((p) =>
      rows.some((x) => x.id === p.id && x.status === 'draft'),
    );
    select(
      status !== 'draft' && next ? next.id : rows.find((x) => x.id === r.id)?.id || rows[0]?.id,
    );
    if (active !== r.id) window.scrollTo(0, 0);
    $('toast').textContent =
      status === 'approved'
        ? '確定しました'
        : status === 'excluded'
          ? '除外しました'
          : '下書きを保存しました';
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ($('toast').hidden = true), 2300);
  } catch (e) {
    $('alert').textContent = e.message;
    $('alert').hidden = false;
  } finally {
    busy = false;
    $('form').inert = false;
  }
}

$('form').oninput = () => {
  dirty = true;
};
$('form').onsubmit = (e) => {
  e.preventDefault();
  save('approved');
};
$('draft').onclick = () => save('draft');
$('exclude').onclick = () => save('excluded');
$('add').onclick = () => {
  addProduct();
  dirty = true;
};
$('logout').onclick = async () => {
  if (!canLeave()) return;
  const r = await fetch('/auth/logout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  if (r.ok || r.status === 403) {
    dirty = false;
    location.replace('/');
  }
};
$('search').oninput = () => {
  if (dirty || busy) list();
  else select(results()[0]?.id);
};
window.onbeforeunload = (e) => {
  if (dirty || mappingDirty) {
    e.preventDefault();
    e.returnValue = true;
  }
};
let directory,
  mappingDirty = false;
const option = (label, value) => new Option(label, value);
function displayBackup(info) {
  const states = {
    ok: '同期済み',
    pending: '同期待ち',
    syncing: '同期中',
    failed: '同期失敗・再試行待ち',
    disabled: '未設定',
  };
  $('backup').textContent =
    'スプレッドシート　' +
    states[info.status] +
    (info.lastSuccess ? '　最終同期 ' + format(info.lastSuccess) : '');
  $('backup').classList.toggle('problem', info.status === 'failed');
}
async function api(path, body) {
  const r = await fetch(
    '/api/' + path,
    body
      ? {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {},
  );
  if (r.status === 401 || r.status === 403) {
    dirty = mappingDirty = false;
    location.replace('/');
    throw Error('再ログインしてください');
  }
  const result = await r.json();
  if (!r.ok)
    throw Error(
      {
        pairs: 'チャンネルの重複や削除、表示名の空欄を確認してください。',
        source: 'チャンネルが見つかりません。設定を確認してください。',
        conflict: '別の担当者が設定を更新しました。設定を開き直してください。',
        busy: '他の担当者が取り込み中です。',
        empty: '投稿がありません。Discordの履歴閲覧権限も確認してください。',
      }[result.error] || '処理できませんでした。Discordの権限と接続を確認してください。',
    );
  return result;
}
function updatePage(result) {
  data = result;
  $('workspace').hidden = $('account').hidden = false;
  $('user').textContent = data.user.name;
  displayBackup(data.backup);
  $('channel').replaceChildren(...data.pairs.map((p) => option(p.label, p.source)));
  if (!data.pairs.some((p) => p.source === data.legacy))
    $('channel').add(option('C108　1日目・西12（過去分）', data.legacy));
  $('channel').value = data.channelId;
  $('search').value = '';
  filter = 'all';
  select(data.items.find((r) => r.status === 'draft')?.id || data.items[0]?.id);
}
async function changeChannel(id, importing = false) {
  const prev = data?.channelId;
  if (busy || !canLeave()) {
    if (prev) $('channel').value = prev;
    return;
  }
  busy = true;
  $('workspace').inert = true;
  $('feedback').textContent = importing ? 'Discordの投稿とリアクションを確認しています…' : '';
  try {
    const result = await api(
      (importing ? 'import' : 'reviews') + (id ? '?source=' + id : ''),
      importing ? {} : undefined,
    );
    updatePage(result);
    $('feedback').textContent = importing
      ? result.imported + '件を確認し、' + result.changed + '件を更新しました。'
      : data.items.length
        ? ''
        : '「Discordから取り込む」でこのチャンネルの投稿を仮登録できます。';
  } catch (e) {
    if (prev) $('channel').value = prev;
    $('workspace').hidden = false;
    $('feedback').textContent = e.message;
  } finally {
    busy = false;
    $('workspace').inert = false;
  }
}
$('channel').onchange = () => changeChannel($('channel').value);
$('import').onclick = () => changeChannel(data.channelId, true);
const inCat = (id) => directory.channels.filter((c) => c.category === id);
function addPair(pair = {}) {
  const row = el('div', '', 'mapping-row');
  const label = el('input');
  label.maxLength = 64;
  label.placeholder = '1日目 東123';
  label.value = pair.label || '';
  const wrapper = el('label', '表示名');
  wrapper.append(label);
  row.append(wrapper);
  for (const [key, caption, preset] of [
    ['source', 'ちゃんと購入用', 'fromCat'],
    ['destination', '当日用', 'toCat'],
  ]) {
    const field = el('label', caption),
      sel = el('select');
    sel.dataset.key = key;
    sel.add(option('選択してください', ''));
    const cats = directory.categories.filter(
      (cat) =>
        !$(preset).value ||
        cat.id === $(preset).value ||
        inCat(cat.id).some((c) => c.id === pair[key]),
    );
    for (const cat of cats) {
      const group = el('optgroup');
      group.label = cat.name;
      for (const c of inCat(cat.id)) group.append(option('# ' + c.name, c.id));
      if (group.children.length) sel.append(group);
    }
    sel.value = pair[key] || '';
    const hint = el('small');
    function refresh() {
      const c = directory.channels.find((c) => c.id === sel.value);
      hint.textContent = c
        ? directory.categories.find((cat) => cat.id === c.category)?.name + ' · ' + c.id
        : pair[key]
          ? '選び直してください'
          : '';
      if (c && key === 'source' && !label.value)
        label.value = c.name.replace(/_ちゃんと購入用?$/, '').slice(0, 64);
    }
    sel.onchange = refresh;
    refresh();
    field.append(sel, hint);
    row.append(field);
  }
  row.append(
    button('解除', () => {
      row.remove();
      mappingDirty = true;
    }),
  );
  $('pairs').append(row);
}
function pairValues() {
  return [...$('pairs').children].map((row) => ({
    source: row.querySelector('[data-key=source]').value,
    destination: row.querySelector('[data-key=destination]').value,
    label: row.querySelector('input').value.trim(),
  }));
}
$('settings').onclick = async () => {
  if (busy || !data) return;
  if (dirty) {
    $('feedback').textContent = '編集中の内容を保存してから設定を開いてください。';
    return;
  }
  busy = true;
  $('feedback').textContent = 'カテゴリーを取得しています…';
  try {
    directory = await api('channels');
    for (const [key, preferred] of [
      ['fromCat', 'ちゃんと購入用'],
      ['toCat', 'BOT用'],
    ]) {
      const select = $(key);
      select.replaceChildren(
        option('選択してください', ''),
        ...directory.categories.map((c) => option(c.name, c.id)),
      );
      const saved = directory.pairs[0]?.[key === 'fromCat' ? 'source' : 'destination'];
      select.value =
        directory.channels.find((c) => c.id === saved)?.category ??
        directory.categories.find((c) => c.name === preferred)?.id ??
        '';
    }
    $('pairs').replaceChildren();
    directory.pairs.forEach(addPair);
    $('note').textContent = '保存してもDiscordに投稿されません。';
    $('feedback').textContent = '';
    mappingDirty = false;
    $('mapping').showModal();
  } catch (e) {
    $('feedback').textContent = e.message;
  } finally {
    busy = false;
  }
};
for (const key of ['fromCat', 'toCat'])
  $(key).onchange = () => {
    const pairs = pairValues();
    $('pairs').replaceChildren();
    pairs.forEach(addPair);
    $('note').textContent = '追加する候補を変更しました。登録済みの組み合わせは保持されます。';
  };
$('pairs').oninput = () => {
  mappingDirty = true;
};
$('more').onclick = () => {
  addPair();
  mappingDirty = true;
  $('pairs').lastChild.querySelector('input').focus();
};
$('match').onclick = () => {
  const a = $('fromCat').value,
    b = $('toCat').value;
  if (!a || !b || a === b) {
    $('note').textContent = '異なるカテゴリーを2つ選んでください。';
    return;
  }
  const used = new Set(pairValues().map((p) => p.source));
  let count = 0;
  for (const c of inCat(a)) {
    if (!c.key || used.has(c.id) || /^(ルール|rules?)$/i.test(c.name)) continue;
    const matches = inCat(b).filter((d) => c.key === d.key && (!d.day || d.day === c.day));
    if (matches.length !== 1) continue;
    addPair({
      source: c.id,
      destination: matches[0].id,
      label: c.name.replace(/_ちゃんと購入用?$/, '').slice(0, 64),
    });
    count++;
    mappingDirty = true;
  }
  $('note').textContent = count
    ? count + '件を追加しました。保存前に組み合わせを確認してください。'
    : '新しい一致はありません。手動でも追加できます。';
};
$('mapping').oncancel = (e) => {
  e.preventDefault();
  $('cancel').click();
};
$('cancel').onclick = () => {
  if (!busy && (!mappingDirty || confirm('設定の変更を破棄しますか？'))) {
    mappingDirty = false;
    $('mapping').close();
  }
};
$('apply').onclick = async () => {
  if (busy) return;
  const pairs = pairValues();
  if (
    pairs.some((p) => !p.source || !p.destination || !p.label) ||
    new Set(pairs.map((p) => p.source)).size !== pairs.length
  ) {
    $('note').textContent = '未入力の項目、または取り込み元の重複があります。';
    return;
  }
  if (
    directory.pairs.some((old) => !pairs.some((p) => p.source === old.source)) &&
    !confirm('紐づけを解除しても取り込んだデータは保持されます。保存しますか？')
  )
    return;
  busy = true;
  $('mapping').inert = true;
  try {
    await api('channels', { version: directory.version, pairs });
    mappingDirty = false;
    $('mapping').close();
  } catch (e) {
    $('note').textContent = e.message;
    return;
  } finally {
    busy = false;
    $('mapping').inert = false;
  }
  await changeChannel(
    pairs.some((p) => p.source === data.channelId) ? data.channelId : pairs[0]?.source,
  );
};
changeChannel();
setInterval(async () => {
  if (document.hidden || busy || !data) return;
  try {
    displayBackup(await api('backup'));
  } catch {
    $('backup').textContent = '同期状況を取得できません';
  }
}, 60000);
