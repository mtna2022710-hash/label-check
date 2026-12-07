/* ラベル照合（試運転版）
   荷主のCSV（指図書のデータ）を読み込み、梱包ラベルをカメラで読んで「受注番号−行番号」ごとに入数を数える。
   加工品の束に付く「添付用」シートは、バーコードを読んでその行を「そろった」にする（1つの行に1枚）。
   データと読み取り結果は、このiPhoneの中（localStorage）だけに保存する。 */
(() => {
const KEY = 'lc.v6';  // 試験版：今の版（v5）とデータを分ける
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const DOW = ['日','月','火','水','木','金','土'];
const fmtD = d => { const t = new Date(d.replace(/\//g,'-') + 'T00:00:00'); return isNaN(t) ? d : `${t.getMonth()+1}/${t.getDate()}(${DOW[t.getDay()]})`; };

let S = { rows: [], file: '', date: '', driver: '', tab: 'nohin', scans: {}, open: null, attStats: {} };
try { Object.assign(S, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) {}
const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ rows: S.rows, file: S.file, date: S.date, driver: S.driver, tab: S.tab, scans: S.scans, attStats: S.attStats })); } catch (e) {} };
// 納品タブは今までと同じ保存場所、宵積みタブは別に分けて数える
const selKey = () => S.tab === 'yoi' ? `${S.date}|${S.driver}|宵積` : `${S.date}|${S.driver}`;
// 送り区分が「宵積」の行は宵積みタブ、それ以外（納品・納品直送など）は納品タブ
const isYoi = r => /宵積/.test(r.kind || '');
const inTab = (r, tab = S.tab) => (tab === 'yoi') === isYoi(r);
const TABNAME = { nohin: '納品', yoi: '宵積み' };
const todayStr = () => { const n = new Date(); return `${n.getFullYear()}/${String(n.getMonth()+1).padStart(2,'0')}/${String(n.getDate()).padStart(2,'0')}`; };
// タブを切り替えたときの納期：納品は今日、宵積みは今夜積む分＝明日以降でいちばん近い納期（ない日はそのまま）
function dateForTab(tab) {
  const ds = [...new Set(S.rows.filter(r => inTab(r, tab)).map(r => r.date))].sort(), td = todayStr();
  if (tab === 'yoi') return ds.find(d => d > td) || (ds.includes(S.date) ? S.date : ds[ds.length - 1] || S.date);
  return ds.includes(td) ? td : (ds.includes(S.date) ? S.date : ds[ds.length - 1] || S.date);
}
const scans = () => (S.scans[selKey()] ||= []);

/* ---------- CSV ---------- */
function parseCSV(text) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i+1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim() !== ''));
}
const normH = h => h.normalize('NFKC').replace(/^﻿/, '').replace(/\s/g, '');
async function readCSV(file) {
  const buf = await file.arrayBuffer();
  let text = new TextDecoder('utf-8').decode(buf);
  if (text.includes(String.fromCharCode(0xFFFD))) { try { text = new TextDecoder('shift_jis').decode(buf); } catch (e) {} }
  const rows = parseCSV(text); if (!rows.length) throw new Error('空のファイルです');
  const head = rows[0].map(normH), idx = n => head.indexOf(normH(n));
  const need = ['納期','受注番号','行番号','商品名','数量2'];
  const miss = need.filter(n => idx(n) < 0); if (miss.length) throw new Error(`列が見つかりません：${miss.join('・')}`);
  const g = (r, n) => { const i = idx(n); return i < 0 ? '' : (r[i] ?? '').trim(); };
  const num = s => Number(String(s).replace(/[^\d.]/g, '')) || 0;
  return rows.slice(1).map(r => ({
    date: g(r,'納期'), order: g(r,'受注番号'), line: num(g(r,'行番号')), product: g(r,'商品名'), qty: num(g(r,'数量2')),
    dest: g(r,'送り先名'), site: g(r,'摘要'), len: g(r,'商品長さ'), kind: g(r,'送り区分名称'),
    driver: g(r,'手動割振') || g(r,'担当ドライバー'),
  })).filter(r => r.order && r.line);
}

/* ---------- 集計 ---------- */
const current = () => S.rows.filter(r => r.date === S.date && inTab(r) && (!S.driver || r.driver === S.driver));
// 添付用シートを読んだ行は「att:」付きで覚える（入数は足さない）
function tally() { const t = {}; for (const s of scans()) { const k = `${s.order}-${s.line}`; if (s.att) t['att:' + k] = 1; else t[k] = (t[k] || 0) + s.qty; } return t; }
const isAtt = (r, t) => !!t[`att:${r.order}-${r.line}`];
function stateOf(r, t) { if (isAtt(r, t)) return 'done'; const got = t[`${r.order}-${r.line}`] || 0; return got === 0 ? 'none' : got === r.qty ? 'done' : got > r.qty ? 'over' : 'part'; }

/* ---------- 画面 ---------- */
function render() {
  const app = $('app');
  if (!S.rows.length) {
    app.innerHTML = `
      <h1>ラベル照合 <span class="pill p-warn">試験版v6</span></h1>
      <div class="card" style="display:flex;flex-direction:column;gap:10px">
        <b>はじめに：指図書のデータを読み込む</b>
        <div class="k" style="font-size:14px">パソコンで荷主のアプリから「CSV出力」したファイルを、このiPhoneに送って（AirDrop・ファイルアプリなど）選んでください。データはこのiPhoneの中だけに保存されます。</div>
        <label class="btn primary block">CSVを選ぶ<input id="csv" type="file" accept=".csv,text/csv,text/plain" hidden></label>
      </div>
      ${debugCard()}`;
    bind(); return;
  }
  const dates = [...new Set([S.date, ...S.rows.filter(r => inTab(r)).map(r => r.date)])].filter(Boolean).sort();
  const drivers = [...new Set(S.rows.filter(r => r.date === S.date && inTab(r)).map(r => r.driver).filter(Boolean))];
  const tabN = tab => S.rows.filter(r => r.date === dateForTab(tab) && inTab(r, tab) && (!S.driver || r.driver === S.driver)).length;
  const list = current(), t = tally();
  const orders = [...new Set(list.map(r => r.order))];
  const nDone = list.filter(r => stateOf(r, t) === 'done').length, nOver = list.filter(r => stateOf(r, t) === 'over').length, nAtt = scans().filter(s => s.att).length;
  app.innerHTML = `
    <div class="row between"><h1>ラベル照合 <span class="pill p-warn">試験版v6</span></h1><label class="btn small">CSVを入れ替え<input id="csv" type="file" accept=".csv,text/csv,text/plain" hidden></label></div>
    <div class="card" style="display:flex;flex-direction:column;gap:10px">
      <div class="row" style="gap:8px">
        <label style="flex:1"><span class="k">納期</span><select class="inp" id="sel-date">${dates.map(d => `<option value="${esc(d)}" ${d===S.date?'selected':''}>${esc(fmtD(d))}</option>`).join('')}</select></label>
        <label style="flex:1"><span class="k">ドライバー</span><select class="inp" id="sel-driver"><option value="">全員</option>${drivers.map(d => `<option ${d===S.driver?'selected':''}>${esc(d)}</option>`).join('')}</select></label>
      </div>
      <div class="row between" style="align-items:flex-end">
        <div><div class="k">照合できた行</div><div class="big">${nDone}<span style="font-size:16px;color:var(--muted)"> / ${list.length}行</span></div></div>
        <div style="text-align:right"><div class="k">読み取ったラベル${nAtt ? '・添付用' : ''}</div><div style="font-size:22px;font-weight:700">${scans().length - nAtt}<small style="font-size:13px;color:var(--muted)"> 枚</small>${nAtt ? `<span style="font-size:15px;color:var(--muted)">・</span>${nAtt}<small style="font-size:13px;color:var(--muted)"> 枚</small>` : ''}</div></div>
      </div>
      <div class="bar"><i style="width:${list.length ? nDone / list.length * 100 : 0}%"></i></div>
      ${nOver ? `<span class="pill p-bad" style="align-self:flex-start">数が多い行 ${nOver}件</span>` : ''}
    </div>
    <div class="tabs" role="group" aria-label="納品と宵積みの切替">${['nohin', 'yoi'].map(k => `<button class="tab" data-tab="${k}" aria-pressed="${S.tab === k}">${TABNAME[k]}<small>${tabN(k)}行</small></button>`).join('')}</div>
    ${orders.map(o => {
      const ls = list.filter(r => r.order === o).sort((a,b) => a.line - b.line), f = ls[0];
      const done = ls.filter(r => stateOf(r, t) === 'done').length;
      return `<div class="card order">
        <div class="oh"><div class="row between"><b>${esc(o)}</b>${done === ls.length ? '<span class="pill p-ok">全部そろった</span>' : `<span class="pill p-muted">${done} / ${ls.length}行</span>`}</div>
          <div class="dest">${esc(f.dest)}${f.site ? `・${esc(f.site)}` : ''}${!S.driver && f.driver ? `・${esc(f.driver)}` : ''}</div></div>
        ${ls.map(r => { const st = stateOf(r, t), got = t[`${r.order}-${r.line}`] || 0, open = S.open === `${r.order}-${r.line}`; return `
          <div class="ln ${st}" data-open="${esc(r.order)}-${r.line}">
            <span class="no">${r.line}</span>
            <span><span class="pn">${esc(r.product)}</span>${r.len && r.len !== '0' ? `<span class="k" style="display:block">長さ ${esc(r.len)}</span>` : ''}</span>
            ${isAtt(r, t) ? `<span class="q">添付用<small>そろった（数量 ${r.qty}）</small></span>` : `<span class="q">${got} / ${r.qty}<small>${st==='done'?'そろった':st==='over'?'多い':st==='part'?`あと ${r.qty-got}`:'まだ'}</small></span>`}
          </div>
          ${open ? `<div class="manual ${st}"><span class="k">手で</span><input id="man-q" type="number" inputmode="numeric" min="1" value="${Math.max(1, r.qty - got)}"><button class="btn small" data-man-add="${esc(r.order)}-${r.line}">追加</button><button class="btn small" data-man-undo="${esc(r.order)}-${r.line}">1つ取消</button></div>` : ''}`; }).join('')}
      </div>`; }).join('') || `<div class="card k">この納期・ドライバーの${TABNAME[S.tab]}の行はありません</div>`}
    <button class="btn small" id="reset" style="align-self:flex-start">この納期・ドライバーの${TABNAME[S.tab]}の読み取りをやり直す</button>
    ${debugCard()}
    <button class="btn primary fab" id="open-scan">カメラで読み取る</button>`;
  bind();
}
function debugCard() {
  return `<details class="card"><summary class="k">写真から読み取りを試す（確認用）</summary>
    <div style="display:flex;flex-direction:column;gap:8px;margin-top:10px">
      <label class="btn small">ラベル・添付用の写真を選ぶ<input id="photo" type="file" accept="image/*" hidden></label>
      <div id="dbg" class="dbg"></div>
      ${attStatsHtml()}</div></details>`;
}
// バーコード末尾2桁と行番号の関係（印字の行番号が読めたときに数える。運用で意味を確かめるため）
function attStatsHtml() {
  const a = S.attStats || {}, n = (a.same || 0) + (a.plus1 || 0) + (a.other || 0);
  const log = (a.log || []).slice(-5).reverse().map(x => `${esc(x.code)} → 行${x.line}`).join('<br>');
  return n || log ? `<div class="dbg">添付用バーコードの末尾2桁：行番号と同じ ${a.same || 0}回・行番号−1 ${a.plus1 || 0}回・ほか ${a.other || 0}回${log ? `<br>最近：<br>${log}` : ''}</div>` : '';
}

let toastT;
function toast(m) { const t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 2600); }

function bind() {
  const csv = $('csv');
  if (csv) csv.onchange = async () => {
    const f = csv.files[0]; if (!f) return;
    try {
      const rows = await readCSV(f);
      S.rows = rows; S.file = f.name;
      const dates = [...new Set(rows.map(r => r.date))].sort();
      const now = new Date(), today = `${now.getFullYear()}/${String(now.getMonth()+1).padStart(2,'0')}/${String(now.getDate()).padStart(2,'0')}`;
      S.date = dates.includes(today) ? today : dates[dates.length - 1]; S.driver = '';
      if (!S.rows.some(r => r.date === S.date && inTab(r))) S.date = dateForTab(S.tab);
      save(); render(); toast(`${rows.length}行を読み込みました`);
    } catch (e) { toast(e.message); }
  };
  document.querySelectorAll('[data-tab]').forEach(el => el.onclick = () => {
    if (S.tab === el.dataset.tab) return;
    S.tab = el.dataset.tab; S.date = dateForTab(S.tab); S.open = null;
    // 同じドライバーの分がそのタブにもあれば、ドライバーはそのまま
    if (S.driver && !current().length) S.driver = '';
    save(); render();
  });
  const sd = $('sel-date'); if (sd) sd.onchange = () => { S.date = sd.value; S.driver = ''; S.open = null; save(); render(); };
  const sv = $('sel-driver'); if (sv) sv.onchange = () => { S.driver = sv.value; S.open = null; save(); render(); };
  document.querySelectorAll('[data-open]').forEach(el => el.onclick = () => { S.open = S.open === el.dataset.open ? null : el.dataset.open; render(); });
  document.querySelectorAll('[data-man-add]').forEach(el => el.onclick = () => {
    const [order, line] = el.dataset.manAdd.split('-'); const q = Number($('man-q').value) || 0; if (q <= 0) return;
    scans().push({ order, line: Number(line), qty: q, t: Date.now(), manual: true }); save(); render(); toast(`行${line}に ${q} を足しました`);
  });
  document.querySelectorAll('[data-man-undo]').forEach(el => el.onclick = () => {
    const [order, line] = el.dataset.manUndo.split('-'); const arr = scans();
    for (let i = arr.length - 1; i >= 0; i--) if (arr[i].order === order && arr[i].line === Number(line)) { arr.splice(i, 1); break; }
    save(); render();
  });
  const rs = $('reset'); if (rs) rs.onclick = () => { if (rs.dataset.confirm) { S.scans[selKey()] = []; save(); render(); toast('やり直しました'); } else { rs.dataset.confirm = '1'; rs.textContent = 'もう一度押すと、読み取りを全部消します'; rs.classList.add('p-bad'); } };
  const os = $('open-scan'); if (os) os.onclick = openScan;
  const ph = $('photo'); if (ph) ph.onchange = () => testPhoto(ph.files[0]);
}

/* ---------- 照合 ---------- */
function judge(r) {
  // r = {order, line, qty}
  const list = current(), hit = list.find(x => x.order === r.order && x.line === r.line);
  if (hit) {
    const got = (tally()[`${r.order}-${r.line}`] || 0) + r.qty;
    return { ok: true, hit, got, over: got > hit.qty };
  }
  // 同じ納期・ドライバーで、もう片方のタブにある荷物
  const other = S.rows.find(x => x.order === r.order && x.line === r.line && x.date === S.date && !inTab(x) && (!S.driver || x.driver === S.driver));
  if (other) { const o = isYoi(other) ? 'yoi' : 'nohin'; return { ok: false, msg: `${TABNAME[o]}の荷物です（上の「${TABNAME[o]}」タブに切り替えて読んでください）` }; }
  const any = S.rows.find(x => x.order === r.order);
  if (any) {
    const sameOrder = list.some(x => x.order === r.order);
    if (sameOrder) return { ok: false, msg: `行${r.line} はこの受注番号の指図書にありません` };
    return { ok: false, msg: `この便の荷物ではありません（${fmtD(any.date)}・${any.driver || '担当なし'}）` };
  }
  return { ok: false, unknown: true, msg: `データにない受注番号です（${r.order}）` };
}

/* ---------- 音 ---------- */
let AC = null;
function beep(ok) {
  try {
    AC ||= new (window.AudioContext || window.webkitAudioContext)();
    const tone = (f, at, d) => { const o = AC.createOscillator(), g = AC.createGain(); o.frequency.value = f; o.connect(g); g.connect(AC.destination); g.gain.setValueAtTime(0.25, AC.currentTime + at); g.gain.exponentialRampToValueAtTime(0.001, AC.currentTime + at + d); o.start(AC.currentTime + at); o.stop(AC.currentTime + at + d); };
    if (ok) { tone(1320, 0, 0.12); } else { tone(330, 0, 0.18); tone(330, 0.22, 0.18); }
  } catch (e) {}
}
function flash(kind) { const f = $('flash'); f.className = 'flash ' + kind; setTimeout(() => f.className = 'flash', 350); }

/* ---------- カメラ ---------- */
let lastT = -1, lastTAt = Date.now(), lastBad = null, lastW = 0, stream = null, running = false, pending = null, stable = 0, lastKey = null, emptyCount = 0, partial = 0;
async function openScan() {
  try { if (navigator.audioSession) navigator.audioSession.type = 'ambient'; } catch (e) {}
  try { AC ||= new (window.AudioContext || window.webkitAudioContext)(); AC.resume(); } catch (e) {}
  $('scan').hidden = false; $('result').hidden = true; setHint('カメラを起動しています…'); restarts = 0;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } }, audio: false });
  } catch (e) { setHint('カメラを使えませんでした。設定でカメラを許可してください'); return; }
  const v = $('video'); v.srcObject = stream;
  await v.play().catch(() => {}); startDraw(); lastTAt = Date.now();
  setHint('読み取りの準備をしています…（初回は少し時間がかかります）');
  await LabelOCR.init();
  setHint('ラベルか、添付用のバーコードを枠に合わせてください'); updateCount();
  running = true; pending = null; stable = 0; lastKey = null; emptyCount = 0; loop();
}
function closeScan() { running = false; if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; $('scan').hidden = true; render(); }
function setHint(t) { $('hint').textContent = t; }
function updateCount() { const t = tally(), list = current(); $('scan-count').textContent = `${list.filter(r => stateOf(r, t) === 'done').length} / ${list.length}行`; }

// 映像はSafariに映させず、アプリが1コマずつ画面の板（canvas）に描く。
// iPhoneのSafariは、たまに映像を枠の中で小さく描いて、黒い帯や歪みが出るため。
// 読み取る場所も同じ計算で決めるので、見えている枠＝読む場所になる。
let restarts = 0, drawing = false, vctx = null, fps = 0, fpsN = 0, fpsAt = 0, lastDrawT = -1, lastDrawAt = 0;
const vidInfo = () => { const v = $('video'); return `映像 ${v.videoWidth}x${v.videoHeight}・描画 ${fps}コマ/秒・再起動${restarts}`; };
// 映像を画面いっぱい（はみ出す分は切る）に置いたときの、大きさとずれ
function coverMap() {
  const v = $('video'), vw = v.videoWidth, vh = v.videoHeight, sc = $('scan');
  const W = sc.clientWidth || window.innerWidth, H = sc.clientHeight || window.innerHeight;
  if (!vw || !vh || !W || !H) return null;
  const s = Math.max(W / vw, H / vh);
  return { v, vw, vh, W, H, s, ox: (W - vw * s) / 2, oy: (H - vh * s) / 2 };
}
function drawFrame(now) {
  if ($('scan').hidden) { drawing = false; return; }
  requestAnimationFrame(drawFrame);
  const m = coverMap(), v = $('video');
  if (!m || v.readyState < 2) return;
  /* 多くても1秒に約30回。新しいコマが来ていなければ0.2秒に1回だけ描く */
  if (now - lastDrawAt < 30) return;
  if (v.currentTime === lastDrawT && now - lastDrawAt < 200) return;
  lastDrawT = v.currentTime; lastDrawAt = now;
  const c = $('view'), dpr = Math.min(2, window.devicePixelRatio || 1), cw = Math.round(m.W * dpr), ch = Math.round(m.H * dpr);
  if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
  vctx ||= c.getContext('2d', { alpha: false });
  /* 画面に入る部分だけを映像から切り出して、板いっぱいに描く */
  const sw = m.W / m.s, sh = m.H / m.s;
  try { vctx.drawImage(v, (m.vw - sw) / 2, (m.vh - sh) / 2, sw, sh, 0, 0, cw, ch); } catch (e) { return; }
  fpsN++; if (now - fpsAt >= 1000) { fps = fpsN; fpsN = 0; fpsAt = now; }
}
function startDraw() { if (!drawing) { drawing = true; requestAnimationFrame(drawFrame); } }
function grabGuide() {
  const m = coverMap(); if (!m) return null;
  const sr = $('scan').getBoundingClientRect(), g = $('guide').getBoundingClientRect();
  const mg = 0.06; // 枠の外も少し含める
  let sx = (g.left - sr.left - m.ox) / m.s - g.width / m.s * mg, sy = (g.top - sr.top - m.oy) / m.s - g.height / m.s * mg;
  let sw = g.width / m.s * (1 + 2 * mg), sh = g.height / m.s * (1 + 2 * mg);
  sx = Math.max(0, sx); sy = Math.max(0, sy); sw = Math.min(m.vw - sx, sw); sh = Math.min(m.vh - sy, sh);
  // 同じ1枚の作業用画像を使い回し、幅は最大1400pxに縮める（メモリを食わないように）
  const k = Math.min(1, 1400 / sw), c = grabCanvas;
  c.width = Math.round(sw * k); c.height = Math.round(sh * k);
  c.getContext('2d').drawImage(m.v, sx, sy, sw, sh, 0, 0, c.width, c.height); return c;
}
const grabCanvas = document.createElement('canvas');
async function loop() {
  let fails = 0;
  while (running) {
    if (document.hidden) { await new Promise(r => setTimeout(r, 500)); continue; }
    // カメラが止まっていたら（映像が来ない・止められた）立ち上げ直す
    const tr = stream && stream.getVideoTracks()[0], v = $('video');
    if (v.paused) v.play().catch(() => {});
    if (v.currentTime !== lastT) { lastT = v.currentTime; lastTAt = Date.now(); }
    if (!tr || tr.readyState === 'ended' || Date.now() - lastTAt > 4000) { await restartCamera(); lastTAt = Date.now(); continue; }
    if (tr.muted || !v.videoWidth) { await new Promise(r => setTimeout(r, 200)); continue; }
    const c = grabGuide();
    if (c) {
      lastW = c.width;
      try {
        const sh = await LabelOCR.readSheet(c);
        if (sh) handleSheet(sh); else handle(await LabelOCR.readLabel(c, null, { known: knownSet(), twins: twinSet() }));
        fails = 0;
      }
      catch (e) { console.error(e); if (++fails >= 5) { fails = 0; await restartCamera(); } }
    }
    await new Promise(r => setTimeout(r, 120));
  }
}
let restarting = false;
async function restartCamera() {
  if (restarting || !running) return; restarting = true;
  try {
    setHint('カメラを立ち上げ直しています…');
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } }, audio: false });
    // 古い映像の表示をそのまま使うと、縦横の比率がずれて黒い帯や歪みが出ることがあるので、映像の部品ごと作り直す
    restarts++;
    const old = $('video'); old.srcObject = null;
    const v = old.cloneNode(false); v.removeAttribute('style'); v.muted = true; v.playsInline = true; old.replaceWith(v);
    v.srcObject = stream; lastT = -1; lastDrawT = -1; await v.play().catch(() => {}); startDraw();
    setHint('ラベルか、添付用のバーコードを枠に合わせてください');
  } catch (e) { setHint('カメラを使えませんでした。閉じてもう一度開いてください'); await new Promise(r => setTimeout(r, 1500)); }
  finally { restarting = false; }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && running) { const v = $('video'); v.play().catch(() => {}); } });
// 読んだ数字の並びに、データにある受注番号が含まれていればそれを使う（罫線が数字に読まれても大丈夫なように）
// 数字の形での読み（shapeOrder）と文字読み取り（orderDigits）が、別々の受注番号を指したら決めない。
// 1桁違いの受注番号がデータにある（＝似た番号がある）ときは、2つの読み方がそろったときだけ決める。
function resolveOrder(r) {
  const K = knownOrders();
  const kOf = x => !x ? null : K.includes(x) ? x : (K.find(o => x.includes(o)) || null);
  const a = kOf(r.shapeOrder), b = kOf(r.orderDigits);
  if (a && b && a !== b) { r.order = null; r.orderHow = 'conflict'; r.twinOf = `${a}か${b}`; return r; }
  const exact = a || b;
  if (exact) {
    if (twinSet().has(exact) && !(a === exact && b === exact)) { r.order = null; r.orderHow = 'twin'; r.twinOf = exact; return r; }
    r.order = exact; r.orderHow = 'exact'; return r;
  }
  // 1〜2桁の読み違いなら、データにある受注番号のうち一番近いもの（ほかと紛れないときだけ）
  const cands = [r.shapeOrder, r.orderDigits].filter(x => x && x.length >= 7 && x.length <= 11);
  let best = null, second = 99;
  const pool = K;
  for (const c of cands) for (const o of pool) {
    const d = lev(c, o);
    if (!best || d < best.d) { if (best && best.o !== o) second = Math.min(second, best.d); best = { o, d }; }
    else if (o !== best.o) second = Math.min(second, d);
  }
  if (best && best.d <= 2 && second >= best.d + 2 && !twinSet().has(best.o)) { r.order = best.o; r.orderHow = 'near'; }
  else r.order = null;
  return r;
}
function lev(a, b) {
  const m = a.length, n = b.length, dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) dp[i][j] = Math.min(dp[i-1][j] + 1, dp[i][j-1] + 1, dp[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1));
  return dp[m][n];
}
let KO = null, KOsrc = null;
let KS = null, KSsrc = null;
function knownSet() { if (KSsrc !== S.rows) { KSsrc = S.rows; KS = new Set(knownOrders()); } return KS; }
// 1桁だけ違う受注番号がほかにもある番号（読み違いで取り違えやすい）
let TW = null, TWsrc = null;
function twinSet() {
  if (TWsrc === S.rows) return TW; TWsrc = S.rows; TW = new Set(); const K = knownOrders();
  for (let i = 0; i < K.length; i++) for (let j = i + 1; j < K.length; j++) {
    const x = K[i], y = K[j]; if (x.length !== y.length) continue;
    let d = 0; for (let k = 0; k < x.length && d < 2; k++) if (x[k] !== y[k]) d++;
    if (d === 1) { TW.add(x); TW.add(y); }
  }
  return TW;
}
function knownOrders() { if (KOsrc !== S.rows) { KOsrc = S.rows; KO = [...new Set(S.rows.map(x => x.order))].filter(o => /^\d{6,}$/.test(o)); } return KO; }
function handle(r) {
  const raw = `読み：受注 ${r.shapeOrder || '―'} / ${r.orderDigits || '―'}・行 ${r.line ?? '―'}・入数 ${r.qty ?? '―'}（${lastW}px・${vidInfo()}）`;
  r = resolveOrder(r);
  $('readout').textContent = raw;
  const guide = $('guide');
  if (!r.order || !r.line) {
    emptyCount++; if (emptyCount >= 2) { lastKey = null; guide.classList.remove('hit'); }
    pending = null; stable = 0;
    if (!$('result').dataset.sticky) setHint(r.order ? `受注番号 ${r.order} … 行番号を読んでいます` : r.twinOf ? `似た受注番号があるので確かめています…（${r.twinOf}）` : 'ラベルか、添付用のバーコードを枠に合わせてください');
    return;
  }
  emptyCount = 0;
  const key = `${r.order}-${r.line}-${r.qty ?? '?'}`;
  if (key === pending) stable++; else { pending = key; stable = 1; }
  if (lastKey && key.startsWith(lastKey.split('-').slice(0,2).join('-') + '-')) { setHint('読み取り済み。次のラベルへ（同じラベルをもう一度数えるときは、いったん枠から外す）'); return; }
  if (r.qty == null) { setHint(`受注番号 ${r.order}・行${r.line} … 入数を読んでいます`); partial++; if (partial >= 4) askQty(r); return; }
  partial = 0;
  if (stable < (twinSet().has(r.order) ? 3 : 2)) { setHint(`受注番号 ${r.order}・行${r.line}・入数 ${r.qty} を確認中…`); return; }
  const j = judge(r);
  if (!j.ok) {
    // まちがいの警告は、3回続けて同じ読みのときだけ。ラベルはロックしない（正しく読めたらすぐ数える）
    if (stable < 3 || key === lastBad) return;
    lastBad = key; showResult(r, j); return;
  }
  lastKey = key; lastBad = null; guide.classList.add('hit');
  scans().push({ order: r.order, line: r.line, qty: r.qty, t: Date.now() }); save();
  showResult(r, j); updateCount();
}
function showResult(r, j) {
  const el = $('result');
  if (j.ok) {
    el.className = 'result ' + (j.over ? 'warn' : 'ok');
    el.innerHTML = `<div class="row between"><span class="pill ${j.over ? 'p-bad' : j.got === j.hit.qty ? 'p-ok' : 'p-warn'}">${j.over ? '数が多い' : j.got === j.hit.qty ? 'そろった' : `あと ${j.hit.qty - j.got}`}</span><span class="k">${esc(r.order)}</span></div>
      <div class="t">行${r.line}　${esc(j.hit.product)}</div>
      <div class="row between"><span>入数 <b style="font-size:20px">${r.qty}</b></span><span>合計 <b style="font-size:20px">${j.got}</b> / ${j.hit.qty}</span></div>`;
    beep(!j.over); flash(j.over ? 'bad' : 'ok');
  } else {
    el.className = 'result bad';
    el.innerHTML = `<div class="t">${esc(j.msg)}</div><div class="k">読み取り：${esc(r.order)} − 行${r.line} ・ 入数 ${r.qty ?? '？'}　（読み間違いなら、もう一度かざしてください）</div>`;
    beep(false); flash('bad');
  }
  el.hidden = false; delete el.dataset.sticky;
}
function askQty(r) {
  const list = current(), hit = list.find(x => x.order === r.order && x.line === r.line); if (!hit) return;
  const got = tally()[`${r.order}-${r.line}`] || 0, rest = Math.max(1, hit.qty - got), el = $('result');
  el.className = 'result warn'; el.dataset.sticky = '1';
  el.innerHTML = `<div class="t">行${r.line}　${esc(hit.product)}</div><div class="k">入数が読めません。ラベルの入数を見て押してください</div>
    <div class="row"><button class="btn primary" id="q-rest">入数 ${rest} で数える</button><button class="btn" id="q-skip">やめる</button></div>`;
  el.hidden = false;
  $('q-rest').onclick = () => { scans().push({ order: r.order, line: r.line, qty: rest, t: Date.now(), manualQty: true }); save(); lastKey = `${r.order}-${r.line}-?`; partial = 0; showResult({ ...r, qty: rest }, judgeAfter(r, rest)); updateCount(); };
  $('q-skip').onclick = () => { delete el.dataset.sticky; el.hidden = true; partial = 0; };
}
function judgeAfter(r, q) { const hit = current().find(x => x.order === r.order && x.line === r.line); const got = tally()[`${r.order}-${r.line}`] || 0; return { ok: true, hit, got, over: got > hit.qty }; }

/* ---------- 添付用シート ---------- */
// バーコード末尾2桁の意味（行番号そのまま／行番号−1）。印字の行番号で3回以上そろって確かめられたら、それを使う
function learnedOffset() {
  const a = S.attStats || {};
  if ((a.same || 0) >= 3 && !a.plus1 && !a.other) return 0;
  if ((a.plus1 || 0) >= 3 && !a.same && !a.other) return 1;
  return null;
}
function learn(r, line) {
  const a = S.attStats ||= {}, d = line - r.suffix;
  if ((a.log || []).some(x => x.code === r.code)) return;  // 同じシートは1回だけ数える
  if (d === 0) a.same = (a.same || 0) + 1; else if (d === 1) a.plus1 = (a.plus1 || 0) + 1; else a.other = (a.other || 0) + 1;
  (a.log ||= []).push({ code: r.code, line }); if (a.log.length > 20) a.log.shift();
}
// どの行のシートか決める：①印字の行番号 ②確かめ済みの末尾2桁の意味 ③末尾2桁「そのまま」「+1」のうちデータにある行
function resolveSheet(r) {
  const rowsOf = S.rows.filter(x => x.order === r.order);
  if (!rowsOf.length) return { msg: `データにない受注番号です（${r.order}）` };
  const has = l => rowsOf.some(x => x.line === l);
  if (r.printedLine && has(r.printedLine)) return { line: r.printedLine, how: 'printed' };
  const off = learnedOffset();
  if (off != null && has(r.suffix + off)) return { line: r.suffix + off, how: 'learned' };
  const c = [...new Set([r.suffix, r.suffix + 1])].filter(l => l > 0 && has(l));
  if (c.length === 1) return { line: c[0], how: 'guess' };
  if (c.length > 1) return { choices: c };
  return { msg: `この受注番号の、どの行か分かりません（バーコード ${r.code}）` };
}
let sheetPend = null;
function handleSheet(r) {
  $('readout').textContent = `読み：添付用 バーコード ${r.code}・印字 ${r.printed || '―'}（行 ${r.printedLine ?? '―'}）（${lastW}px・${vidInfo()}）`;
  emptyCount = 0; pending = null; stable = 0; partial = 0;
  const key = 'att-' + r.code;
  if (lastKey === key) { if (!$('result').dataset.sticky) setHint('添付用は読み取り済み。次へ'); return; }
  if (!r.order) {
    if (lastBad !== key) { lastBad = key; showSheetBad(r, `このバーコードは添付用の形ではありません（${r.code}）`); }
    return;
  }
  // 印字の行番号が読めるまで少し待つ（3回まで）
  if (!sheetPend || sheetPend.code !== r.code) sheetPend = { code: r.code, n: 0, last: null };
  sheetPend.n++;
  // 末尾2桁と合わない行番号は、2回続けて同じに読めたときだけ信じる
  if (r.printedLine && r.printedLine !== r.suffix && r.printedLine !== r.suffix + 1 && sheetPend.last !== r.printedLine) { sheetPend.last = r.printedLine; r.printedLine = null; }
  else if (r.printedLine) sheetPend.last = r.printedLine;
  if (!r.printedLine && sheetPend.n < 3) { setHint(`添付用 ${r.order} … 行番号を読んでいます`); return; }
  const v = resolveSheet(r);
  if (v.choices) { lastKey = key; askLine(r, v.choices); return; }
  if (v.msg) { if (lastBad !== key) { lastBad = key; showSheetBad(r, v.msg); } return; }
  commitSheet(r, v.line, v.how);
}
function commitSheet(r, line, how) {
  lastKey = 'att-' + r.code; lastBad = null; sheetPend = null;
  const j = judge({ order: r.order, line, qty: 0 });
  if (!j.ok) { showSheetBad(r, j.msg, line); return; }
  const already = isAtt(j.hit, tally());
  if (!already) {
    scans().push({ order: r.order, line, qty: 0, att: true, code: r.code, how, t: Date.now() });
    if (how === 'printed' || how === 'chosen') learn(r, line);
    save();
  }
  $('guide').classList.add('hit');
  const el = $('result'); delete el.dataset.sticky; el.className = 'result ok';
  el.innerHTML = `<div class="row between"><span class="pill p-ok">${already ? '読み取り済み' : 'そろった'}</span><span class="k">添付用・${esc(r.order)}</span></div>
    <div class="t">行${line}　${esc(j.hit.product)}</div>
    <div>数量 <b style="font-size:20px">${j.hit.qty}</b> <span class="k">← シートの受注数量と同じか見てください</span></div>
    <div class="k">バーコード ${esc(r.code)}${how === 'guess' ? '・行番号はバーコードからの推定です' : ''}</div>`;
  el.hidden = false; beep(true); flash('ok'); updateCount();
}
function showSheetBad(r, msg, line) {
  const el = $('result'); delete el.dataset.sticky; el.className = 'result bad';
  el.innerHTML = `<div class="t">${esc(msg)}</div><div class="k">添付用：${esc(r.order || '')}${line ? ` − 行${line}` : ''}（バーコード ${esc(r.code)}）</div>`;
  el.hidden = false; beep(false); flash('bad');
}
// 行番号が決められないとき：シートを見て選んでもらう
function askLine(r, lines) {
  const el = $('result'); el.className = 'result warn'; el.dataset.sticky = '1';
  el.innerHTML = `<div class="t">添付用 ${esc(r.order)}</div><div class="k">行番号が読めません。シートの「部番」を見て選んでください</div>
    ${lines.map(l => { const x = S.rows.find(y => y.order === r.order && y.line === l); return `<button class="btn" data-pick="${l}" style="justify-content:flex-start;text-align:left">行${l}　${esc(x ? x.product : '')}　数量 ${x ? x.qty : '?'}</button>`; }).join('')}
    <button class="btn" id="pick-skip">やめる</button>`;
  el.hidden = false; beep(false);
  el.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => commitSheet(r, Number(b.dataset.pick), 'chosen'));
  $('pick-skip').onclick = () => { delete el.dataset.sticky; el.hidden = true; lastKey = null; sheetPend = null; };
}

$('close-scan').onclick = closeScan;
$('undo-scan').onclick = () => { const s = scans().pop(); save(); updateCount(); lastKey = null; if (s) { const el = $('result'); el.className = 'result warn'; el.innerHTML = `<div class="t">1つ戻しました</div><div class="k">${esc(s.order)} − 行${s.line}・${s.att ? '添付用' : `入数 ${s.qty}`}</div>`; el.hidden = false; } };

/* ---------- 写真で試す ---------- */
async function testPhoto(file) {
  if (!file) return;
  const out = $('dbg'); out.textContent = '読み取り中…（初回は準備に時間がかかります）';
  const bmp = await createImageBitmap(file);
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; c.getContext('2d').drawImage(bmp, 0, 0);
  let dbg = null; const t0 = performance.now();
  const sh = await LabelOCR.readSheet(c, d => dbg = d);
  if (sh) {
    const v = sh.order ? resolveSheet(sh) : { msg: '添付用の形ではないバーコードです' }, ms = Math.round(performance.now() - t0);
    const hit = v.line ? S.rows.find(x => x.order === sh.order && x.line === v.line) : null;
    out.innerHTML = `<div><b>添付用</b>　バーコード ${esc(sh.code)}　印字 ${esc(sh.printed || '読めず')}（行 ${esc(sh.printedLine ?? '読めず')}）　（${ms}ms）</div>
      <div>${v.line ? `照合OK：行${v.line} ${esc(hit.product)}（数量 ${hit.qty}・${{ printed: '印字の行番号', learned: '末尾2桁', guess: '末尾2桁からの推定' }[v.how]}）` : v.choices ? `行${v.choices.join('か行')}のどちらか（シートの部番で選ぶ）` : esc(v.msg)}</div>`;
    if (dbg) out.appendChild(dbg.top);
    c.width = c.height = 0; return;
  }
  const r = resolveOrder(await LabelOCR.readLabel(c, d => dbg = d));
  const ms = Math.round(performance.now() - t0);
  const j = r.order && r.line ? judge({ ...r, qty: r.qty ?? 0 }) : null;
  out.innerHTML = `<div><b>受注番号</b> ${esc(r.order ?? '読めず')}　<b>行</b> ${esc(r.line ?? '読めず')}　<b>入数</b> ${esc(r.qty ?? '読めず')}　（${ms}ms）</div>
    <div>${j ? (j.ok ? `照合OK：行${r.line} ${esc(j.hit.product)}（数量 ${j.hit.qty}）` : esc(j.msg)) : ''}</div>
    <div>生の文字：${esc(dbg?.rawOrder)}（形：${esc(dbg?.shapeOrder)}） / ${esc(dbg?.rawQty)}</div>`;
  if (dbg) { out.appendChild(dbg.top); out.appendChild(dbg.q); }
}

render();
})();
