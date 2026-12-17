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
const readError = new URLSearchParams(location.search).get('error');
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
function showGate(error) {
  $('workspace').hidden = $('account').hidden = true;
  $('gate').hidden = false;
  $('notice').textContent =
    {
      member:
        '指定のDiscordサーバーへの参加を確認できませんでした。参加済みのアカウントでログインしてください。',
      login: 'ログインできませんでした。もう一度お試しください。',
      configuration: 'Discordログインの設定が完了していません。管理者にご確認ください。',
      unavailable: '接続を確認できませんでした。しばらくしてから再度お試しください。',
    }[error] || 'このページは指定のDiscordサーバーのメンバー限定です。';
  $('login').hidden = ['configuration', 'unavailable'].includes(error);
  $('retry').hidden = !$('login').hidden;
}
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
  for (const key of ['circle', 'location', 'memo']) $(key).value = r.draft[key];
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
    const res = await fetch('/api/reviews', {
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
$('retry').onclick = () => location.replace('/');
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
  if (r.ok) {
    dirty = false;
    location.replace('/');
  }
};
$('search').oninput = () => {
  if (dirty || busy) list();
  else select(results()[0]?.id);
};
window.onbeforeunload = (e) => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = true;
  }
};
async function init() {
  if (readError) {
    showGate(readError);
    return;
  }
  const res = await fetch('/api/reviews');
  const result = await res.json();
  if (!res.ok) {
    showGate(res.status === 401 ? '' : result.error);
    return;
  }
  data = result;
  $('gate').hidden = true;
  $('workspace').hidden = $('account').hidden = false;
  $('user').textContent = data.user.name;
  select(data.items.find((r) => r.status === 'draft')?.id || data.items[0]?.id);
}
init().catch(() => showGate('unavailable'));
