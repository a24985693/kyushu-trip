'use strict';
// 行程資料只存在六角學院課程 API（isPublic: false），登入後才讀得到；這個公開的 repo 不放任何行程內容。
const API_PATH = 'kyushu-trip'; // 六角學院申請的九州行專用 API 路徑
const API = 'https://vue3-course-api.hexschool.io/v2';
const TAG = 'kyushu-trip-data';
const LISTS = ['flights', 'hotels', 'events', 'pool', 'checklist', 'souvenirs'];
const CATS = { sightseeing: '📍 景點', food: '🍴 美食', shopping: '🛍️ 購物', transport: '🚄 交通', hotel: '🏨 住宿', other: '✨ 其他' };
const AREAS = ['福岡', '久留米', '熊本', '福岡美食', '熊本美食', '其他'];
const OLD = { '博多': '福岡', '天神・中洲': '福岡', '太宰府・柳川': '福岡', '糸島': '福岡', '北九州・門司港': '福岡', '由布院・別府': '其他' }; // 舊分類 → 新分類
const SOUV = ['超商', '藥品', '美妝', '零食', '服飾', '其他'];
let db, base = null, sha = null, dirty = false, saving = false, timer, tab = 'dashboard', day, area = 0, souv = SOUV[0], detail = '', editing = null;

const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const ls = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} }, del(k) { try { localStorage.removeItem(k); } catch {} } };
const clone = v => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const num = n => Math.round(+n || 0).toLocaleString();
const url = s => /^https?:\/\//i.test(s || '') ? s : '';
const map = (loc, title) => url(loc) || 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(loc || title);
const key = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const md = d => d.slice(5).replace('-', '/');
const wd = d => '日一二三四五六'[new Date(d + 'T00:00').getDay()];
const gap = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const start = t => { const m = /(\d{1,2}):(\d{2})/.exec(t || ''); return m ? m[1] * 60 + +m[2] : 9999; };
const order = e => { const t = start(e.time); return t === 9999 && e.first ? -1 : t; };
const days = () => Array.from({ length: gap(db.startDate, db.endDate) + 1 }, (_, i) => new Date(Date.parse(db.startDate) + i * 864e5).toISOString().slice(0, 10));
const onDay = d => db.events.filter(e => e.day === d).sort((a, b) => order(a) - order(b));
const areas = () => AREAS;
const btn = (act, text, data = '', cls = 'btn btn-outline') => `<button type="button" class="${cls}" data-act="${act}" ${data}>${text}</button>`;
const edit = (list, id) => `<button type="button" class="action-btn edit" data-act="edit" data-list="${list}" data-id="${esc(id)}" aria-label="編輯" title="編輯">✎</button>`;

function toast(m) { const t = document.createElement('div'); t.className = 'toast-notification'; t.textContent = m; document.body.append(t); requestAnimationFrame(() => t.classList.add('show')); setTimeout(() => t.remove(), 2200); }
function status(m, warn) { $('sync-state').textContent = m; $('sync-state').classList.toggle('warn', !!warn); }

/* ---------- 六角 API 同步 ---------- */
function session() { try { const t = JSON.parse(ls.get('kyushu-trip-session')); return t && t.expires > Date.now() ? t : null; } catch { return null; } }
const fail = (message, auth) => Object.assign(new Error(message), { auth });
async function request(method, path, data) {
  const s = session(); if (!s) throw fail('請先登入', true);
  const r = await fetch(`${API}/api/${API_PATH}/admin/${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: s.token }, ...(data ? { body: JSON.stringify({ data }) } : {}) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { ls.del('kyushu-trip-session'); throw fail('登入已過期，請重新登入', true); }
  if (!r.ok || j.success === false) throw fail([].concat(j.message || `HTTP ${r.status}`).join('、'));
  return j;
}
async function login(username, password) {
  const r = await fetch(`${API}/admin/signin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
  const j = await r.json().catch(() => ({}));
  if (!j.success || !j.token) throw fail(j.message || '登入失敗，請檢查帳號密碼');
  const x = typeof j.expired === 'number' ? (j.expired < 1e12 ? j.expired * 1000 : j.expired) : Date.parse(j.expired);
  ls.set('kyushu-trip-session', JSON.stringify({ token: j.token, expires: x || Date.now() + 864e5 }));
}
async function pull() { // 找出存行程的那篇文章；還沒有就回傳 null
  for (let page = 1, total = 1; page <= total; page++) {
    const j = await request('GET', `articles?page=${page}`);
    if (!Array.isArray(j.articles)) throw fail('六角 API 回應格式不符');
    total = +j.pagination?.total_pages || 1;
    const hit = j.articles.find(a => a.tag?.includes(TAG));
    if (hit) {
      const full = (await request('GET', `article/${hit.id}`)).article, data = JSON.parse(full.content);
      if (!LISTS.every(k => Array.isArray(data[k]))) throw fail('雲端行程資料不完整，已停止同步');
      return { id: hit.id, createAt: full.create_at, data };
    }
  }
  return null;
}
// 兩個人同時改時，逐筆合併；同一筆都改過才以目前這台為準。
function merge(b, mine, theirs) {
  const out = { ...theirs };
  for (const k of Object.keys(mine)) if (!LISTS.includes(k) && !same(mine[k], b[k])) out[k] = mine[k];
  for (const k of LISTS) {
    const B = new Map((b[k] || []).map(x => [x.id, x])), M = new Map((mine[k] || []).map(x => [x.id, x])), T = new Map((theirs[k] || []).map(x => [x.id, x]));
    out[k] = [...new Set([...T.keys(), ...M.keys()])].map(id => {
      const m = M.get(id), t = T.get(id), o = B.get(id);
      if (!o) return m || t;
      if (!m) return same(t, o) ? null : t;
      if (!t) return same(m, o) ? null : m;
      const row = { ...t }; for (const f of Object.keys(m)) if (!same(m[f], o[f])) row[f] = m[f];
      return row;
    }).filter(Boolean);
  }
  return out;
}
// 候選池整理：舊分類換成新分類；航班與入退房自動放進「其他」，跟著航班、住宿資料更新
// 候選改了哪些欄位，已排入日程的同一項就跟著改哪些；時間、預約狀態等日程自己的欄位不動
function follow(old, now, skip) {
  const ks = ['title', 'category', 'cost', 'location', 'desc', 'photo', ...(now.id.startsWith('auto-') ? ['day'] : [])].filter(k => !same(old[k] ?? '', now[k] ?? ''));
  if (ks.length) db.events = db.events.map(e => e.poolId === now.id && e.id !== skip ? { ...e, ...Object.fromEntries(ks.map(k => [k, k === 'desc' && old.desc && e.desc?.includes(old.desc) ? e.desc.replace(old.desc, () => now.desc) : now[k]])) } : e);
}
// 反過來：在日程改了內容，候選池的同一項也跟著改（航班、入退房由總覽自動產生，不在此列）
function back(old, now) {
  const i = db.pool.findIndex(p => p.id === now.poolId), p = db.pool[i];
  if (!p || p.id.startsWith('auto-')) return;
  const n = { ...p };
  for (const k of ['title', 'category', 'cost', 'location', 'photo']) if (!same(old[k] ?? '', now[k] ?? '')) n[k] = now[k];
  const a = old.desc || '', b = now.desc || '', c = p.desc || '';
  if (a !== b) { // 日程說明前面的交通備註只屬於日程，不帶進候選池
    const memo = c && a.endsWith(c) ? a.slice(0, a.length - c.length) : '';
    if (!memo) n.desc = b; else if (b.startsWith(memo)) n.desc = b.slice(memo.length); else if (!b.endsWith(c)) n.desc = b;
  }
  if (!same(p, n)) { db.pool[i] = n; follow(p, n, now.id); }
}
function tidy() {
  if (!db) return;
  db = clone(db);
  for (const p of db.pool) if (OLD[p.area]) p.area = p.category === 'food' ? (OLD[p.area] === '其他' ? '其他' : '福岡美食') : OLD[p.area];
  const auto = [
    ...db.flights.map(f => ({ id: 'auto-' + f.id, title: `${f.dir}航班：${f.number}`, category: 'transport', location: f.from, day: (/\d{4}\/\d{2}\/\d{2}/.exec(f.dep)?.[0] || '').replaceAll('/', '-'), desc: `${f.from} ${f.dep} → ${f.to} ${f.arr}` })),
    ...db.hotels.flatMap(h => [['in', '入住', h.checkIn], ['out', '退房', h.checkOut]].map(([k, t, d]) => ({ id: `auto-${k}-${h.id}`, title: `${t}：${h.area}・${h.name}`, category: 'hotel', location: h.address || h.name, day: d, desc: `${md(d)} ${t}` })))
  ];
  const keep = new Set(auto.map(a => a.id));
  db.pool = db.pool.filter(p => !p.id.startsWith('auto-') || keep.has(p.id));
  for (const a of auto) { const p = db.pool.find(x => x.id === a.id); if (p) { const old = { ...p }; Object.assign(p, a); follow(old, p); } else db.pool.push({ ...a, area: '其他', cost: 0, photo: '' }); }
}
const draft = () => ls.set('kyushu-trip-draft', JSON.stringify({ db, base }));
function lock(message, action = btn('login', '🔑 登入', '', 'btn btn-primary')) { // 沒有資料可顯示時的畫面
  document.body.classList.add('locked');
  $('gate').innerHTML = `<h2>登入後查看行程</h2><p>${esc(message)}</p>${action}`;
  $('account').textContent = session() ? '登出' : '🔑 登入'; $('account').dataset.act = session() ? 'logout' : 'login';
  status('');
}
async function load() {
  if (!session()) { db = base = null; return lock('航班、住宿和每日行程只有登入後才看得到。'); }
  if (!db) {
    try { const s = JSON.parse(ls.get('kyushu-trip-draft')); if (s?.db && s.base) { db = s.db; base = s.base; dirty = !same(db, base); } } catch {}
    if (db) { day = today(); render(); } else lock('讀取中…', '');
  }
  status('同步中…');
  try {
    const r = await pull();
    if (!r) {
      if (db) return await push();
      return lock('雲端還沒有行程資料。可以建立新行程自己填，或匯入之前的備份。', btn('blank', '＋ 建立新行程', '', 'btn btn-primary') + ' ' + btn('import', '匯入 JSON')); }
    if (db) db = merge(base, db, r.data); else db = clone(r.data);
    base = r.data; tidy(); dirty = !same(db, base); if (!day || day < db.startDate || day > db.endDate) day = today(); draft(); render();
    if (dirty) await push(); else status('✅ 已同步最新資料');
  } catch (e) { oops(e); }
}
const today = () => { const t = key(new Date()); return t >= db.startDate && t <= db.endDate ? t : db.startDate; };
function oops(e) {
  if (e.auth) { const d = dirty; db = base = null; return lock(e.message + (d ? '。還沒同步的修改仍保留在這個瀏覽器' : '')); }
  if (!db) return lock(`讀取失敗：${e.message}`, btn('retry', '再試一次', '', 'btn btn-primary'));
  render(); status(`❌ 同步失敗（${e.message}），修改仍保留在這個瀏覽器`, true);
}
function changed() {
  tidy(); dirty = true; draft();
  if (!session()) return oops(fail('登入已過期，請重新登入', true));
  render();
  status('同步中…'); clearTimeout(timer); timer = setTimeout(push, 1000);
}
async function push() {
  clearTimeout(timer);
  if (!db) return;
  if (saving) { timer = setTimeout(push, 800); return; }
  saving = true;
  try {
    const r = await pull(); // 寫入前先讀最新版，避免蓋掉另一個人的修改
    if (r) { db = merge(base, db, r.data); base = r.data; }
    const sent = clone(db), article = { title: '福岡行程資料', description: '行程網站自動同步，請勿手動修改', author: 'admin', tag: [TAG], isPublic: false, create_at: r?.createAt || Math.floor(Date.now() / 1000), content: JSON.stringify(sent) };
    if (r) await request('PUT', `article/${r.id}`, { ...article, id: r.id }); else await request('POST', 'article', article);
    base = sent; dirty = !same(db, sent); draft(); render();
    if (dirty) timer = setTimeout(push, 500); else status('✅ 已存到雲端');
  } catch (e) { oops(e); } finally { saving = false; }
}

/* ---------- 計算 ---------- */
function budget() {
  const sum = (l, f) => l.reduce((s, x) => s + (+x[f] || 0), 0), r = db.rate;
  const pre = (sum(db.flights, 'total') + sum(db.hotels, 'total')) / 2, act = sum(db.events, 'cost') * r;
  const gift = p => sum(db.souvenirs.filter(s => s[p]), 'price') * r;
  return { pre, act, me: gift('me'), mate: gift('mate') };
}
const jpy = n => '¥ ' + num(n / db.rate);
// 金額明細：點開預算卡片時顯示
function detailPanel(P, B) {
  const row = (t, twd, yen = twd / db.rate) => `<div class="budget-detail-item"><span class="item-label">${t}</span><span class="item-cost-jpy">¥ ${num(yen)}</span><span class="item-cost-twd">NT$ ${num(twd)}</span></div>`;
  const memo = (t, m) => `<div class="budget-detail-item"><span class="item-label">${t}</span><span class="item-memo">${m}</span></div>`;
  const sec = (t, n, body) => `<div class="budget-detail-section"><div class="budget-detail-section-header"><span>${t}</span><span>NT$ ${num(n)}</span></div><div class="budget-detail-section-body">${body}</div></div>`;
  const total = (l, f) => l.reduce((x, y) => x + (+y[f] || 0), 0), none = t => `<div class="budget-detail-empty">${t}</div>`;
  const V = {
    pre: () => ['機票＋住宿明細（單人）', sec('✈️ 機票', total(db.flights, 'total') / 2, db.flights.map(f => { const t = `${esc(f.dir)}・${esc(f.number)}`; return +f.total ? row(`${t}<small>雙人 NT$ ${num(f.total)}</small>`, f.total / 2) : memo(t, total(db.flights, 'total') ? '含在來回票價' : '金額待補'); }).join(''))
      + sec('🏨 住宿', total(db.hotels, 'total') / 2, [...db.hotels].sort((a, b) => a.checkIn.localeCompare(b.checkIn)).map(h => { const t = `${esc(h.area)}・${esc(h.name)}`, d = `${md(h.checkIn)}–${md(h.checkOut)}，${gap(h.checkIn, h.checkOut)} 晚`; return +h.total ? row(`${t}<small>${d}・雙人 NT$ ${num(h.total)}</small>`, h.total / 2) : memo(`${t}<small>${d}</small>`, '金額待補'); }).join('') || none('還沒有住宿'))],
    act: () => { const D = [...new Set(db.events.filter(e => +e.cost).map(e => e.day))].sort();
      return ['行程費用明細（單人）', (D.map(d => { const l = onDay(d).filter(e => +e.cost); return sec(`Day ${gap(db.startDate, d) + 1}・${md(d)}`, total(l, 'cost') * db.rate, l.map(e => row(`${(CATS[e.category] || CATS.other).split(' ')[0]} ${esc(e.title)}`, e.cost * db.rate, e.cost)).join('')); }).join('') || none('日程裡還沒有填花費的項目'))]; },
    gift: () => ['伴手禮明細', ['me', 'mate'].map(p => { const l = db.souvenirs.filter(x => x[p]); return sec(P[p], B[p], l.map(x => +x.price ? row(esc(x.name), x.price * db.rate, x.price) : memo(esc(x.name), '金額待補')).join('') || none('還沒有勾選要買的')); }).join('')],
    all: () => ['預計總費用明細', ['me', 'mate'].map(p => sec(P[p], B.pre + B.act + B[p], row('機票', total(db.flights, 'total') / 2) + row('住宿', total(db.hotels, 'total') / 2) + row('行程費用', B.act) + row('伴手禮', B[p]))).join('')]
  };
  if (!V[detail]) return '';
  const [t, body] = V[detail]();
  return `<div class="budget-detail-panel after-${detail}" id="budget-detail"><div class="budget-detail-header"><h4>${t}</h4></div><div class="budget-detail-content">${body}</div></div>`;
}

/* ---------- 畫面 ---------- */
function render() {
  if (!db) return;
  document.body.classList.remove('locked');
  const P = { me: esc(db.people.me), mate: esc(db.people.mate) }, B = budget(), today = key(new Date()), left = gap(today, db.startDate), A = areas();
  $('account').textContent = session() ? '⚙️ 設定' : '🔑 登入'; $('account').dataset.act = session() ? 'settings' : 'login'; document.title = db.title; $('main-title').textContent = db.title;
  $('main-dates').textContent = `${md(db.startDate)} - ${md(db.endDate)} • ${db.subtitle}`;
  $('stats').innerHTML = `<div class="stat"><small>${left > 0 ? '出發倒數' : '旅程'}</small><b>${left > 0 ? left + ' 天' : today <= db.endDate ? '旅途中' : '已結束'}</b></div><div class="stat"><small>總天數</small><b>${days().length} 天 ${days().length - 1} 夜</b></div>${['me', 'mate'].map(p => `<div class="stat"><small>${P[p]}的當地預算</small><b>NT$ ${num(B.act + B[p])}</b><small>¥ ${num((B.act + B[p]) / db.rate)}</small></div>`).join('')}`;
  $('route').innerHTML = [...db.hotels].sort((a, b) => a.checkIn.localeCompare(b.checkIn)).map(h => [h.area, h.checkIn, gap(h.checkIn, h.checkOut) + ' 晚']).concat([['回程', db.endDate, '']]).map(([a, d, n]) => `<li><button type="button" data-act="day" data-day="${d}"><b>${esc(a)}</b><small>${md(d)}${n ? '・' + n : ''}</small></button></li>`).join('');
  document.querySelectorAll('[data-tab]').forEach(b => { b.classList.toggle('active', b.dataset.tab === tab); b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'); });
  document.querySelectorAll('.content-section').forEach(s => s.classList.toggle('active', s.id === tab));

  // 總覽
  const live = today >= db.startDate && today <= db.endDate, fd = live ? today : today > db.endDate ? db.endDate : db.startDate, list = onDay(fd), now = new Date().getHours() * 60 + new Date().getMinutes();
  const next = live ? list.find(e => start(e.time) >= now) || list.at(-1) : list[0], booked = db.events.filter(e => e.booked).sort((a, b) => (a.day + a.time).localeCompare(b.day + b.time)), undone = db.checklist.filter(c => !c.done);
  $('dashboard').innerHTML = `<div class="travel-control-card card"><div class="travel-control-header"><div><span class="travel-control-kicker">TRIP CONTROL</span><h2>旅途中控台</h2></div><div class="travel-mode-badge">${live ? '今天' : today > db.endDate ? '旅程完成' : '行前預覽'}</div></div>
  <div class="travel-control-grid"><div class="travel-control-panel"><div class="travel-panel-heading"><div><div class="travel-panel-label">${live ? '今日行程' : '行程預覽'}</div><h3>Day ${gap(db.startDate, fd) + 1} · ${fd.replaceAll('-', '/')}（${wd(fd)}）</h3></div>${btn('day', '完整日程', `data-day="${fd}"`, 'btn btn-outline travel-small-btn')}</div>
  ${next ? `<div class="next-stop-card"><span class="next-stop-label">${live ? '下一站' : '重點行程'}</span><div class="next-stop-time">${esc(next.time || '時間未定')}</div><div class="next-stop-title">${esc(next.title)}</div><div class="next-stop-actions"><a class="btn btn-primary" target="_blank" rel="noopener" href="${esc(map(next.location, next.title))}">開啟導航</a>${btn('copy', '複製名稱', `data-text="${esc(next.title)}"`)}</div></div>` : '<div class="travel-empty">這一天還沒有排入行程。</div>'}
  <div class="today-mini-list">${list.slice(0, 5).map(e => `<div class="today-mini-item"><span class="today-mini-time">${esc(e.time || '未定')}</span><span class="today-mini-title">${esc(e.title)}</span></div>`).join('')}</div></div>
  <div class="travel-control-panel"><div class="travel-panel-heading"><div><div class="travel-panel-label">已預約中心</div><h3>重要預訂一次看</h3></div><span class="reservation-count">${booked.length} 筆</span></div><div class="reservation-list">${booked.map(e => `<button class="reservation-row" data-act="day" data-day="${e.day}"><span class="reservation-date">${md(e.day)}</span><span class="reservation-main"><strong>${esc(e.title)}</strong><small>${esc(e.time)}</small></span><span class="reservation-status ${e.booked === '已付款' ? 'paid' : ''}">${esc(e.booked)}</span></button>`).join('') || '<div class="travel-empty">編輯行程時把狀態設為「已預約」或「已付款」，就會出現在這裡。</div>'}</div></div></div></div>
  <div class="dashboard-grid"><div><div class="card"><div class="card-header"><h3 class="card-title">✈️ 雙人往返航班</h3></div>${db.flights.map(f => `<div class="flight-card-inner" style="padding:15px;background:var(--bg-base);border-radius:var(--radius-sm);margin-bottom:15px"><div class="flight-point"><h4>${esc(f.dir)}起飛</h4><p class="airport">${esc(f.from)}</p><p class="time">${esc(f.dep)}</p></div><div class="flight-connector"><div>${esc(f.number)}</div><div class="flight-line"></div><div style="font-size:.75rem">${+f.total ? `NT$ ${num(f.total / 2)}／人` : '票價待補'}</div></div><div class="flight-point"><h4>抵達</h4><p class="airport">${esc(f.to)}</p><p class="time">${esc(f.arr)}</p></div><div style="grid-column:1/-1;font-size:.85rem;color:var(--text-muted);border-top:1px dashed var(--border-color);padding-top:8px">💡 ${esc(f.notes)} ${edit('flights', f.id)}</div></div>`).join('')}</div>
  <div class="card"><div class="card-header"><h3 class="card-title">🏨 預定住宿詳情</h3>${btn('add', '＋', 'data-list="hotels" aria-label="新增住宿"')}</div>${[...db.hotels].sort((x, y) => x.checkIn.localeCompare(y.checkIn)).map(h => `<div class="hotel-item"><div class="hotel-info-row"><span class="hotel-name">${esc(h.area)}・${esc(h.name)} ${edit('hotels', h.id)}</span><span class="hotel-dates">${gap(h.checkIn, h.checkOut)} 晚 • ${md(h.checkIn)}–${md(h.checkOut)}</span></div><div class="hotel-meta">💵 ${+h.total ? `雙人 NT$ ${num(h.total)}（每人 NT$ ${num(h.total / 2)}）` : '房價待補'}<br>📍 ${url(h.address) ? '已存 Google 地圖連結' : esc(h.address || '地址待補')}<br>ℹ️ ${esc(h.notes)}</div><a class="btn-link" target="_blank" rel="noopener" href="${esc(map(h.address, h.name))}">開啟 Google 地圖 🗺️</a>${url(h.link) ? ` <a class="btn-link" target="_blank" rel="noopener" href="${esc(h.link)}">訂房頁面 ↗</a>` : ''}</div>`).join('')}</div></div>
  <div><div class="card"><div class="card-header"><h3 class="card-title">🚃 移動日提醒</h3></div><div style="display:flex;flex-direction:column;gap:12px;font-size:.95rem">${moves()}<div class="warning-tip"><div><strong>注意：</strong>機票不可退款；住宿可免費取消，期限請看訂單。</div></div></div></div>
  <div class="card"><div class="card-header"><h3 class="card-title">✅ 行前必辦進度</h3></div>${undone.slice(0, 4).map(checkRow).join('') || '🎉 全部完成，隨時可以出發！'}<button class="btn btn-outline" style="width:100%;margin-top:15px" data-tab="checklist">查看完整準備清單</button></div></div></div>`;

  // 日程
  $('itinerary').innerHTML = `<div class="itinerary-layout"><div class="days-sidebar">${days().map((d, i) => `<button class="day-tab-btn ${d === day ? 'active' : ''}" data-act="day" data-day="${d}"><span class="day-title">Day ${i + 1}</span><span class="day-date">${md(d)} (${wd(d)})</span></button>`).join('')}</div><div class="scheduler-main"><div class="card" style="margin-bottom:15px"><div class="flex justify-between align-center flex-wrap" style="gap:10px"><h3 style="font-size:1.3rem;font-weight:800">Day ${gap(db.startDate, day) + 1} - ${day.replaceAll('-', '/')} (${wd(day)})</h3>${btn('add', '＋ 新增行程', 'data-list="events"', 'btn btn-primary')}</div></div>
  <div class="timeline">${onDay(day).map(e => `<div class="timeline-item category-${esc(e.category)}"><div class="timeline-card timeline-card-${esc(e.category)} ${url(e.photo) ? 'has-photo' : ''}"><div class="timeline-actions">${edit('events', e.id)}</div><div class="timeline-card-body"><div class="timeline-card-text"><span class="timeline-time">${esc(e.time || '時間未定')}</span><h4 class="timeline-title">${(CATS[e.category] || CATS.other).split(' ')[0]} ${esc(e.title)}</h4><p class="timeline-desc">${esc(e.desc)}</p><div class="timeline-meta">${e.location ? `<div class="timeline-meta-item">📍 <a style="color:inherit" target="_blank" rel="noopener" href="${esc(map(e.location))}">導航地圖</a></div>` : ''}${+e.cost ? `<div class="timeline-meta-item">💵 ¥ ${num(e.cost)}／人</div>` : ''}${e.booked ? `<div class="timeline-meta-item">✅ ${esc(e.booked)}</div>` : ''}<div class="timeline-copy-actions">${btn('copy', '複製名稱', `data-text="${esc(e.title)}"`, 'quick-copy-btn')}${e.location ? btn('copy', '複製地址', `data-text="${esc(e.location)}"`, 'quick-copy-btn') : ''}</div></div></div>${url(e.photo) ? `<div class="timeline-card-photos"><div class="timeline-photo-item"><img src="${esc(e.photo)}" alt="" loading="lazy"></div></div>` : ''}</div></div></div>`).join('') || '<div class="empty-state"><p>這天還沒有排入任何行程。</p><p style="font-size:.85rem">按「新增行程」，或從候選池排進來。</p></div>'}</div></div></div>`;

  // 候選池
  const chips = A; area = Math.min(area, chips.length - 1);
  const pool = db.pool.filter(p => (AREAS.includes(p.area) ? p.area : '其他') === chips[area]);
  $('pool').innerHTML = `<div class="card"><div class="card-header"><h3 class="card-title">💬 景點與美食候選池</h3></div><div class="pool-filter-bar" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">${chips.map((a, i) => `<button class="filter-chip ${i === area ? 'active' : ''}" data-act="area" data-i="${i}">${esc(a)}</button>`).join('')}${btn('add', '＋ 新增候選', 'data-list="pool"', 'btn btn-primary')}</div><div class="pool-grid">${pool.map(p => { const on = db.events.find(e => e.poolId === p.id); return `<div class="pool-card c${area}"><div class="pool-card-body"><div class="pool-card-info"><div class="pool-card-header"><h4 class="pool-card-title">${esc(p.title)}</h4><div class="pool-card-tags"><span class="tag tag-city">${esc(p.area)}</span><span class="tag tag-city">${(CATS[p.category] || CATS.other).split(' ')[1]}</span>${+p.cost ? `<span class="tag tag-cost">¥ ${num(p.cost)}</span>` : ''}</div></div><p class="pool-card-desc">${esc(p.desc)}</p><div class="pool-links"><a class="btn-link" target="_blank" rel="noopener" href="${esc(map(p.location, p.title))}">🗺️ Google 地圖</a>${btn('copy', '複製名稱', `data-text="${esc(p.title)}"`, 'quick-copy-btn')}${btn('copy', '複製資訊', `data-text="${esc([p.title, p.location && '地點：' + p.location, +p.cost && '費用：¥ ' + num(p.cost), p.desc].filter(Boolean).join('\n'))}"`, 'quick-copy-btn')}</div>${url(p.photo) ? `<div class="pool-card-photos"><img src="${esc(p.photo)}" alt="" loading="lazy"></div>` : ''}</div></div><div class="pool-card-actions"><div class="pool-status">狀態：${on ? '🟢 已排入 ' + md(on.day) : '⚪ 候選未排'}</div><div class="pool-buttons">${btn('edit', '編輯', `data-list="pool" data-id="${esc(p.id)}"`)}${btn('drop', '刪除', `data-id="${esc(p.id)}"`)}${btn('plan', '排入日程', `data-id="${esc(p.id)}"`, 'btn btn-primary')}</div></div></div>`; }).join('') || '<div class="empty-state" style="grid-column:1/-1">這一區還沒有候選。</div>'}</div></div>`;

  // 清單與預算
  const two = f => `<div class="budget-person-total">${['me', 'mate'].map(p => `<div class="budget-person-total-row"><span class="budget-person-name">${P[p]}</span><strong>NT$ ${num(f(p))}</strong><small>${jpy(f(p))}</small></div>`).join('')}</div>`;
  const card = (k, t, body, cls = '') => `<button type="button" class="budget-badge clickable ${cls} ${detail === k ? 'active' : ''}" data-act="detail" data-k="${k}" aria-expanded="${detail === k}"><div class="budget-badge-label">${t}</div>${body}</button>`;
  const one = n => `<div class="budget-badge-value">NT$ ${num(n)}</div><div class="budget-badge-jpy">${jpy(n)}</div>`;
  const col = (p, title) => { const l = db.checklist.filter(c => c.who === 'both' || c.who === p), n = l.filter(c => c.done).length; return `<div class="checklist-card card"><div class="card-header"><h3 class="card-title">${title}</h3>${btn('add', '＋', `data-list="checklist" data-who="${p}" aria-label="新增準備項目"`)}</div><div class="checklist-progress-container"><span style="font-size:.85rem;font-weight:600">進度：${n} / ${l.length}</span><div class="progress-bar-bg"><div class="progress-bar-fill" style="width:${l.length ? n / l.length * 100 : 0}%"></div></div></div><div class="checklist-list">${l.map(checkRow).join('')}</div></div>`; };
  $('checklist').innerHTML = `<div class="budget-grid">${card('pre', '機票＋住宿（單人）' + (!db.flights.some(x => +x.total) || db.hotels.some(x => !+x.total) ? '・有價格待補' : ''), one(B.pre))}${card('act', '行程費用（單人）', one(B.act))}${card('gift', '伴手禮費用', two(p => B[p]))}${card('all', '預計總費用', two(p => B.pre + B.act + B[p]), 'total-badge')}${detailPanel(P, B)}</div><p class="budget-exchange-note">匯率以 1 JPY ≈ NT$ ${db.rate} 估算，登入後可在「設定」裡修改。</p>
  <div class="checklist-layout"><div>${col('me', `📌 共通準備與${P.me}的項目`)}</div><div>${col('mate', `📌 共通準備與${P.mate}的項目`)}<div class="card sync-card"><h4 style="margin-bottom:8px">💾 資料備份</h4><p style="font-size:.85rem;margin-bottom:15px">資料存在六角學院課程 API，沒有歷史版本。建議偶爾按「匯出 JSON」備份。</p><div class="sync-buttons">${btn('export', '匯出 JSON')}${btn('import', '匯入 JSON')}</div></div></div></div>`;

  // 伴手禮
  const gifts = db.souvenirs.filter(s => (SOUV.includes(s.category) ? s.category : '其他') === souv);
  $('souvenirs').innerHTML = `<div class="card-header"><h3>🎁 必買伴手禮</h3>${btn('add', '＋ 新增', 'data-list="souvenirs"', 'btn btn-primary')}</div><div class="pool-filter-bar">${SOUV.map(c => `<button class="filter-chip ${c === souv ? 'active' : ''}" data-act="souv" data-c="${c}">${c}</button>`).join('')}</div><div class="souvenir-grid">${gifts.map(s => `<div class="souvenir-card"><div class="souvenir-owner-checks">${['me', 'mate'].map(p => `<button type="button" class="souvenir-person-check ${s[p] ? 'checked' : ''}" aria-pressed="${!!s[p]}" data-act="want" data-id="${esc(s.id)}" data-p="${p}"><span class="souvenir-person-box">${s[p] ? '✓' : ''}</span><span>${P[p]}</span></button>`).join('')}</div><div class="souvenir-content"><div class="souvenir-info"><div class="souvenir-name">${esc(s.name)} <span class="tag tag-city" style="font-size:.7rem">${esc(s.category)}</span></div>${s.shop ? `<div class="souvenir-shop">📍 ${esc(s.shop)}</div>` : ''}${s.notes ? `<div class="souvenir-notes">${esc(s.notes)}</div>` : ''}</div>${+s.price ? `<div class="souvenir-price">¥${num(s.price)}</div>` : ''}<div class="souvenir-actions">${url(s.photo) ? `<button type="button" class="souvenir-photo" data-act="photo" data-id="${esc(s.id)}" title="看照片" aria-label="看 ${esc(s.name)} 的照片"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg></button>` : ''}${edit('souvenirs', s.id)}</div></div></div>`).join('') || '<div class="empty-state" style="grid-column:1/-1">這個分類還沒有伴手禮，按「新增」開始列。</div>'}</div>`;

}
const clock = (dir, k) => /\d{1,2}:\d{2}/.exec(db.flights.find(f => f.dir === dir)?.[k])?.[0] || '時間待補';
function moves() { // 依住宿日期自動產生移動日
  const H = [...db.hotels].sort((a, b) => a.checkIn.localeCompare(b.checkIn)), L = H.at(-1);
  if (!L) return '<div style="color:var(--text-muted)">還沒有住宿，按「預定住宿詳情」旁的＋新增後，這裡會自動列出移動日。</div>';
  return [...H.map((h, i) => i ? [h.checkIn, `${H[i - 1].area} → ${h.area}`, '換住宿的日子，先確認退房後與入住前行李放哪裡。'] : [h.checkIn, `機場 → ${h.area}`, `${clock('去程', 'arr')} 抵達，比入住時間早的話先問能否寄放行李。`]), [db.endDate, `${L.area} → 機場`, `${clock('回程', 'dep')} 起飛，退房後抓好時間去機場。`]]
    .map(([d, t, n]) => `<div><strong>${+d.slice(5, 7)}/${+d.slice(8)} ${esc(t)}</strong><p style="color:var(--text-muted)">${n}</p></div>`).join('');
}
function checkRow(c) { return `<div class="checklist-item ${c.done ? 'checked' : ''}"><label style="display:flex;gap:10px;align-items:center;flex:1;cursor:pointer"><input type="checkbox" data-check="${esc(c.id)}" ${c.done ? 'checked' : ''}><span>${esc(c.item)}</span></label><span class="check-edit">${edit('checklist', c.id)}</span></div>`; }

/* ---------- 編輯表單 ---------- */
const catOpts = () => Object.entries(CATS), dayOpts = () => days().map((d, i) => [d, `Day ${i + 1}・${md(d)} (${wd(d)})`]);
const people = () => [['me', db.people.me], ['mate', db.people.mate]];
const F = { // [欄位, 標籤, 型別, 選項]
  flights: () => ['航班', [['number', '班次'], ['total', '雙人總價 (NT$)', 'number'], ['from', '出發'], ['to', '抵達'], ['dep', '起飛時間'], ['arr', '抵達時間'], ['notes', '備註', 'area']]],
  hotels: () => ['住宿', [['name', '名稱*'], ['area', '區域*'], ['checkIn', '入住', 'date'], ['checkOut', '退房', 'date'], ['total', '雙人總價 (NT$)', 'number'], ['link', '訂房連結'], ['address', '地址', 'wide'], ['notes', '備註', 'area']]],
  events: () => ['行程', [['title', '名稱*', 'wide'], ['day', '日期', 'select', dayOpts()], ['time', '時間，例如 09:00 - 11:30'], ['category', '分類', 'select', catOpts()], ['cost', '每人花費 (¥)', 'number'], ['booked', '預約狀態', 'select', [['', '不需要／未預約'], ['已預約', '已預約'], ['已付款', '已付款']]], ['location', '地點或地址'], ['desc', '備註', 'area'], ['photo', '照片網址', 'wide']]],
  pool: () => ['候選', [['title', '名稱*', 'wide'], ['area', '區域', 'select', areas().map(a => [a, a])], ['category', '分類', 'select', catOpts()], ['cost', '每人花費 (¥)', 'number'], ['location', '地點或地址'], ['desc', '說明', 'area'], ['photo', '照片網址', 'wide']]],
  checklist: () => ['準備項目', [['item', '項目*', 'wide'], ['who', '誰要準備', 'select', [['both', '兩人都要'], ...people()]]]],
  souvenirs: () => ['伴手禮', [['name', '商品名稱*', 'wide'], ['category', '分類', 'select', SOUV.map(c => [c, c])], ['price', '價格 (¥)', 'number'], ['shop', '哪裡買'], ['photo', '照片網址'], ['notes', '備註', 'area']]],
  login: () => ['登入', [['email', 'Email*', 'email'], ['password', '密碼*', 'password']]],
  start: () => ['建立新行程', [['title', '旅程名稱*', 'wide'], ['subtitle', '副標題*', 'wide'], ['startDate', '出發日', 'date'], ['endDate', '回程日', 'date'], ['me', '我的稱呼*'], ['mate', '旅伴稱呼*'], ['rate', '匯率（1 日圓 = NT$）*', 'rate']]],
  settings: () => ['設定', [['me', '我的稱呼*'], ['mate', '旅伴稱呼*'], ['title', '旅程名稱*'], ['subtitle', '副標題*'], ['rate', '匯率（1 日圓 = NT$）*', 'rate']]]
};
function open(list, row, isNew) {
  const [name, fields] = F[list](); editing = { list, row, isNew };
  $('modal-title').textContent = list === 'settings' || list === 'login' || list === 'start' ? name : (isNew ? '新增' : '編輯') + name;
  $('form').innerHTML = (list === 'login' ? '<p style="font-size:.87rem;color:var(--text-muted);margin-bottom:12px">使用申請 ' + API_PATH + ' 的六角學院帳號登入。密碼不會存在瀏覽器裡。</p>' : '') + `<div class="form-grid">${fields.map(([k, l, t, o]) => {
    const v = esc(row[k] ?? ''), at = `id="f-${k}" name="${k}" class="form-control" ${l.endsWith('*') ? 'required' : ''}`;
    return `<div class="form-group ${['area', 'wide', 'password', 'email'].includes(t) ? 'full' : ''}"><label for="f-${k}">${l.replace('*', '')}</label>${t === 'select' ? `<select ${at}>${o.map(([a, b]) => `<option value="${esc(a)}" ${a === row[k] ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select>` : t === 'area' ? `<textarea ${at} rows="3">${v}</textarea>` : `<input ${at} value="${v}" ${t === 'number' ? 'type="number" min="0" step="1"' : t === 'rate' ? 'type="number" min="0.01" step="any"' : t === 'date' ? 'type="date" required' : t === 'password' ? 'type="password" autocomplete="current-password"' : t === 'email' ? 'type="email" autocomplete="username"' : 'type="text"'}>`}</div>`; }).join('')}</div>
  <div class="modal-footer">${list === 'settings' ? btn('logout', '登出') : list === 'login' || list === 'start' || isNew || list === 'flights' ? '' : btn('remove', '刪除')}${btn('close', '取消')}<button class="btn btn-primary">${list === 'login' ? '登入' : '儲存'}</button></div>`;
  $('modal').classList.add('open'); $('form').querySelector('input,select').focus();
}
const close = () => { $('modal').classList.remove('open'); editing = null; };
const DEF = { events: () => ({ day, time: '', category: 'sightseeing', cost: 0, booked: '' }), pool: () => ({ area: areas()[area], category: 'sightseeing', cost: 0 }), checklist: b => ({ who: b.dataset.who, done: false }), hotels: () => { const H = [...db.hotels].sort((a, b) => a.checkIn.localeCompare(b.checkIn)), d = H.at(-1)?.checkOut || db.startDate; return { area: AREAS[0], checkIn: d, checkOut: d < db.endDate ? db.endDate : d, total: 0 }; }, souvenirs: () => ({ category: souv, price: 0, me: true, mate: false }) };
$('form').addEventListener('submit', async e => {
  e.preventDefault(); const { list, row, isNew } = editing, v = Object.fromEntries(new FormData(e.target));
  if (list === 'login') {
    const b = e.target.querySelector('.btn-primary'); b.disabled = true;
    try { await login(v.email.trim(), v.password); close(); toast('登入成功'); load(); } catch (x) { toast(x.message === 'Failed to fetch' ? '連不上六角 API，請檢查網路' : x.message); b.disabled = false; }
    return;
  }
  for (const [k, , t] of F[list]()[1]) if (t === 'number' || t === 'rate') v[k] = +v[k] || 0; else v[k] = v[k].trim();
  if (list === 'hotels' && v.checkOut <= v.checkIn) return toast('退房日要晚於入住日');
  if (list === 'start') {
    if (v.endDate < v.startDate) return toast('回程日不能早於出發日');
    const { me, mate, ...t } = v;
    db = { ...t, people: { me, mate }, flights: [['去程', 'f-out'], ['回程', 'f-back']].map(([dir, id]) => ({ id, dir, number: '班次待補', from: '', to: '', dep: '', arr: '', total: 0, notes: '' })), hotels: [], events: [], pool: [], checklist: [], souvenirs: [] };
    base = clone(db); day = db.startDate; close(); changed(); toast('行程已建立'); return;
  }
  if (list === 'settings') {
    const n = { ...db, title: v.title, subtitle: v.subtitle, rate: v.rate, people: { me: v.me, mate: v.mate } }, diff = !same(n, db); db = n; close();
    if (diff) changed(); return;
  }
  if (isNew) db[list].push({ id: `${list}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, ...row, ...v });
  else { const i = db[list].findIndex(x => x.id === row.id); if (i < 0) db[list].push({ ...row, ...v }); else { const old = db[list][i]; db[list][i] = { ...old, ...v }; if (list === 'pool') follow(old, db[list][i]); if (list === 'events') back(old, db[list][i]); } }
  if (list === 'events') day = v.day;
  if (list === 'souvenirs') souv = v.category;
  close(); changed();
});
document.addEventListener('change', e => { const c = db?.checklist.find(x => x.id === e.target.dataset?.check); if (c) { c.done = e.target.checked; changed(); } });
document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
// 按下與放開都在白框外才關閉，避免選取文字拖到外面時誤關
let downOutside = false;
document.addEventListener('pointerdown', e => { downOutside = e.target === $('modal'); });
document.addEventListener('pointerup', e => { downOutside = downOutside && document.elementFromPoint(e.clientX, e.clientY) === $('modal'); });
document.addEventListener('click', async e => {
  if (e.target === $('photo-view')) return $('photo-view').close(); // 點照片外面也能關
  if (e.target === $('modal')) { if (downOutside) close(); return; }
  const b = e.target.closest('button'); if (!b) return;
  if (!db && !['login', 'logout', 'close', 'import', 'retry', 'blank'].includes(b.dataset.act) && b.type !== 'submit') return;
  if (b.dataset.tab) { tab = b.dataset.tab; render(); return scrollTo(0, 0); }
  const { act, list, id } = b.dataset;
  if (act === 'close') close();
  if (act === 'settings') open('settings', { me: db.people.me, mate: db.people.mate, title: db.title, subtitle: db.subtitle, rate: db.rate });
  if (act === 'login') open('login', {});
  if (act === 'retry') load();
  if (act === 'blank') open('start', { title: '福岡雙人之旅', subtitle: '福岡・九州', me: '我', mate: '男友', rate: 0.21 }, true);
  if (act === 'logout') {
    if (dirty && !confirm('還有修改沒同步，登出後會遺失。確定登出？')) return;
    clearTimeout(timer); ls.del('kyushu-trip-session'); ls.del('kyushu-trip-draft'); dirty = false; close(); load();
  }
  if (act === 'day') { const jump = tab !== 'itinerary'; day = b.dataset.day; tab = 'itinerary'; const x = document.querySelector('.days-sidebar')?.scrollLeft; render(); if (!jump) document.querySelector('.days-sidebar').scrollLeft = x; else scrollTo(0, 0); }
  if (act === 'area') { area = +b.dataset.i; render(); }
  if (act === 'detail') { detail = detail === b.dataset.k ? '' : b.dataset.k; render(); (detail ? $('budget-detail') : document.querySelector('.budget-grid')).scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  if (act === 'photo') {
    const x = db.souvenirs.find(y => y.id === id), d = $('photo-view');
    d.innerHTML = `<button type="button" class="photo-close" data-act="photo-close" aria-label="關閉">✕</button><img src="${esc(x.photo)}" alt="${esc(x.name)}"><p>${esc(x.name)}</p>`;
    d.querySelector('img').onerror = e => { e.target.remove(); d.querySelector('p').textContent = '照片載入失敗，請檢查照片網址'; };
    d.showModal();
  }
  if (act === 'photo-close') $('photo-view').close();
  if (act === 'souv') { souv = b.dataset.c; render(); }
  if (act === 'add') open(list, DEF[list](b), true);
  if (act === 'edit') open(list, db[list].find(x => x.id === id));
  if (act === 'remove') { const { list: l, row } = editing; db[l] = db[l].filter(x => x.id !== row.id); close(); changed(); toast('已刪除'); }
  if (act === 'drop') { const p = db.pool.find(x => x.id === id); if (p && confirm(`確定刪除候選「${p.title}」？已排入的行程會保留。`)) { db.pool = db.pool.filter(x => x.id !== id); changed(); toast('已刪除'); } }
  if (act === 'plan') { const p = db.pool.find(x => x.id === id), H = [...db.hotels].sort((a, b) => a.checkIn.localeCompare(b.checkIn)), h = H.find(x => x.area === p.area) || H[0], d = p.day >= db.startDate && p.day <= db.endDate ? p.day : h ? h.checkIn : day; open('events', { ...DEF.events(), title: p.title, category: p.category, cost: p.cost, location: p.location, desc: p.desc, photo: p.photo, poolId: p.id, day: d }, true); }
  if (act === 'want') { const s = db.souvenirs.find(x => x.id === id); s[b.dataset.p] = !s[b.dataset.p]; changed(); }
  if (act === 'copy') { try { await navigator.clipboard.writeText(b.dataset.text); toast('已複製'); } catch { toast('複製失敗，請長按文字手動複製'); } }
  if (act === 'export') { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' })); a.download = 'kyushu-trip-backup.json'; a.click(); }
  if (act === 'import') $('file').click();
});
$('file').addEventListener('change', async e => { try { const n = JSON.parse(await e.target.files[0].text()); if (!n.startDate || !n.endDate || !n.people || !LISTS.every(k => Array.isArray(n[k]))) throw 0; db = n; base ||= clone(n); day = db.startDate; changed(); toast('已匯入'); } catch { toast('這個檔案不是這個網站匯出的 JSON'); } e.target.value = ''; });
document.addEventListener('visibilitychange', () => { if (!document.hidden && !saving && !editing && session()) load(); });
load();
