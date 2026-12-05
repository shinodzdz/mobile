/* Gestion Mobile — بيع العمال (offline + sync) */
'use strict';

/* ============ Config ============ */
const DEFAULT_CONFIG = { url: '', key: '', worker: '' };
let CONFIG = loadConfig();

function loadConfig() {
  try { return Object.assign({}, DEFAULT_CONFIG, JSON.parse(localStorage.getItem('gm_config') || '{}')); }
  catch (e) { return Object.assign({}, DEFAULT_CONFIG); }
}
function saveConfig() { localStorage.setItem('gm_config', JSON.stringify(CONFIG)); }

/* ============ IndexedDB ============ */
const DB_NAME = 'gestion-mobile';
let _db = null;
function openDB() {
  if (_db) return Promise.resolve(_db);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('sales')) db.createObjectStore('sales', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('products')) db.createObjectStore('products', { keyPath: 'code' });
      if (!db.objectStoreNames.contains('clients')) db.createObjectStore('clients', { keyPath: 'code' });
    };
    req.onsuccess = (e) => { _db = e.target.result; resolve(_db); };
    req.onerror = () => reject(req.error);
  });
}
function idbPut(store, value) {
  return openDB().then(db => new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite'); tx.objectStore(store).put(value);
    tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
  }));
}
function idbGetAll(store) {
  return openDB().then(db => new Promise((res, rej) => {
    const tx = db.transaction(store, 'readonly'); const rq = tx.objectStore(store).getAll();
    rq.onsuccess = () => res(rq.result || []); rq.onerror = () => rej(rq.error);
  }));
}
function idbDelete(store, key) {
  return openDB().then(db => new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite'); tx.objectStore(store).delete(key);
    tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
  }));
}
function idbGet(store, key) {
  return openDB().then(db => new Promise((res, rej) => {
    const rq = db.transaction(store, 'readonly').objectStore(store).get(key);
    rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error);
  }));
}

/* ============ Helpers ============ */
function $(s) { return document.querySelector(s); }
function $$(s) { return Array.from(document.querySelectorAll(s)); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function fmt(n) { return (Math.round((Number(n) || 0) * 100) / 100).toLocaleString('fr-DZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function today() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function uid() { return 's_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8); }
function toast(msg, type) {
  const t = $('#toast'); t.textContent = msg; t.className = 'toast show ' + (type || '');
  clearTimeout(t._t); t._t = setTimeout(() => t.className = 'toast', 2200);
}

/* ============ Supabase REST ============ */
function sbHeaders() {
  const h = { 'apikey': CONFIG.key, 'Content-Type': 'application/json' };
  if (!(CONFIG.key || '').startsWith('sb_')) h['Authorization'] = 'Bearer ' + CONFIG.key;
  return h;
}
function sbBase() {
  let u = (CONFIG.url || '').replace(/\/+$/, '');
  u = u.replace(/\/rest\/v1$/, '');
  return u + '/rest/v1/';
}

async function sbGet(table, query) {
  const url = sbBase() + table + (query ? '?' + query : '');
  const res = await fetch(url, { headers: sbHeaders() });
  if (!res.ok) throw new Error(table + ' GET ' + res.status);
  return res.json();
}
async function sbPost(table, rows) {
  const res = await fetch(sbBase() + table, {
    method: 'POST', headers: Object.assign({ 'Prefer': 'return=minimal' }, sbHeaders()),
    body: JSON.stringify(Array.isArray(rows) ? rows : [rows]),
  });
  if (!res.ok) throw new Error(table + ' POST ' + res.status);
  return true;
}

/* ============ Catalog sync (pull) ============ */
async function pullCatalog() {
  if (!CONFIG.url || !CONFIG.key) throw new Error('الإعدادات غير مكتملة');
  const [products, clients] = await Promise.all([
    sbGet('products', 'select=*'),
    sbGet('clients', 'select=*'),
  ]);
  for (const p of products) await idbPut('products', p);
  for (const c of clients) await idbPut('clients', c);
  return { products: products.length, clients: clients.length };
}

/* ============ Sales push ============ */
async function pushSales() {
  const sales = await idbGetAll('sales');
  const pending = sales.filter(s => s.status === 'pending');
  for (const s of pending) {
    await sbPost('sales', {
      id: s.id, worker_name: s.worker_name, client_code: s.client_code || '',
      client_name: s.client_name || '', items: s.items, total: s.total,
      date: s.date, status: 'pending', created_at: new Date().toISOString(),
    });
    s.status = 'synced';
    await idbPut('sales', s);
  }
  return pending.length;
}

/* ============ App state ============ */
let currentSale = null;
let tab = 'sale';

function resetSale() {
  currentSale = { id: uid(), worker_name: CONFIG.worker, client_code: '', client_name: '', items: [], total: 0, date: today(), status: 'pending' };
}

/* ============ Router ============ */
function render() {
  $('#workerBadge').textContent = CONFIG.worker || '—';
  $$('.bottom-nav button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  if (tab === 'sale') renderSale();
  else if (tab === 'sales') renderSales();
  else if (tab === 'clients') renderClients();
}

async function renderSale() {
  if (!currentSale) resetSale();
  const clients = await idbGetAll('clients');
  const products = await idbGetAll('products');
  window._clients = clients; window._products = products;
  const clientLabel = currentSale.client_name ? (currentSale.client_code + ' — ' + currentSale.client_name) : '';
  $('#view').innerHTML = `
    <div class="card">
      <div class="field sugg">
        <label>الزبون</label>
        <input id="cSearch" placeholder="ابحث بالاسم أو الكود..." value="${esc(clientLabel)}" autocomplete="off">
        <div class="sugg-list" id="cSugg"></div>
      </div>
    </div>
    <div class="card">
      <div class="field sugg">
        <label>المنتج (اكتب الكود أو الاسم)</label>
        <input id="pSearch" placeholder="ابحث..." autocomplete="off">
        <div class="sugg-list" id="pSugg"></div>
      </div>
      <div class="sale-items" id="saleItems"></div>
      <div class="totals">
        <div class="total-row big"><span>المجموع</span><span id="saleTotal">${fmt(currentSale.total)}</span></div>
      </div>
    </div>
    <button class="btn btn-primary" id="saveSaleBtn">💾 حفظ وطباعة الوصل</button>`;

  $('#cSearch').addEventListener('input', onClientSearch);
  $('#cSearch').addEventListener('keydown', onClientKey);
  $('#pSearch').addEventListener('input', onProductSearch);
  $('#pSearch').addEventListener('keydown', onProductKey);
  $('#saveSaleBtn').addEventListener('click', saveSale);
  renderSaleItems();
}

function renderSaleItems() {
  const box = $('#saleItems');
  const items = currentSale.items;
  if (!items.length) { box.innerHTML = '<div class="muted">لا توجد منتجات — ابحث وأضف</div>'; return; }
  box.innerHTML = items.map((it, i) => `
    <div class="sale-row">
      <div class="prod"><div class="name">${esc(it.name)}</div><div class="code">${esc(it.code)} — ${fmt(it.price)}</div></div>
      <input type="text" inputmode="decimal" value="${it.qty}" data-i="${i}" class="qty">
      <div class="line-total" data-i="${i}">${fmt(it.qty * it.price)}</div>
      <button class="rm-btn" data-i="${i}">✕</button>
    </div>`).join('');
  $$('#saleItems .qty').forEach(inp => inp.addEventListener('input', e => {
    const i = +e.target.dataset.i;
    const val = parseFloat(String(e.target.value).replace(',', '.'));
    currentSale.items[i].qty = (val > 0 ? val : 0);
    const row = e.target.closest('.sale-row');
    const lt = row ? row.querySelector('.line-total') : null;
    if (lt) lt.textContent = fmt((currentSale.items[i].qty || 0) * currentSale.items[i].price);
    recalc();
  }));
  $$('#saleItems .rm-btn').forEach(b => b.addEventListener('click', e => { currentSale.items.splice(+e.target.dataset.i, 1); recalc(); renderSaleItems(); }));
}

function recalc() {
  currentSale.total = currentSale.items.reduce((s, it) => s + it.qty * it.price, 0);
  const t = $('#saleTotal'); if (t) t.textContent = fmt(currentSale.total);
}

/* Client search */
function onClientSearch() {
  const q = this.value.toLowerCase().trim();
  const box = $('#cSugg');
  if (!q) { box.classList.remove('show'); return; }
  const matches = window._clients.filter(c => (c.code || '').toLowerCase().includes(q) || (c.name || '').toLowerCase().includes(q)).slice(0, 8);
  box.innerHTML = matches.map(c => `<div class="sugg-item" data-code="${esc(c.code)}" data-name="${esc(c.name)}"><b>${esc(c.code)}</b> — ${esc(c.name)}</div>`).join('') || '<div class="sugg-item muted">لا يوجد</div>';
  box.classList.add('show');
  $$('#cSugg .sugg-item').forEach(el => el.addEventListener('click', () => {
    currentSale.client_code = el.dataset.code; currentSale.client_name = el.dataset.name;
    $('#cSearch').value = el.dataset.code + ' — ' + el.dataset.name;
    box.classList.remove('show');
  }));
}
function onClientKey(e) {
  if (e.key === 'Enter') { e.preventDefault(); const first = $('#cSugg .sugg-item'); if (first && !first.classList.contains('muted')) first.click(); }
}

/* Product search */
function onProductSearch() {
  const q = this.value.toLowerCase().trim();
  const box = $('#pSugg');
  if (!q) { box.classList.remove('show'); return; }
  const matches = window._products.filter(p => (p.code || '').toLowerCase().includes(q) || (p.name || '').toLowerCase().includes(q)).slice(0, 8);
  box.innerHTML = matches.map(p => `<div class="sugg-item" data-code="${esc(p.code)}" data-name="${esc(p.name)}" data-price="${p.retail_price}"><b>${esc(p.code)}</b> — ${esc(p.name)} <span class="muted">${fmt(p.retail_price)}</span></div>`).join('') || '<div class="sugg-item muted">لا يوجد</div>';
  box.classList.add('show');
  $$('#pSugg .sugg-item').forEach(el => el.addEventListener('click', () => addProduct(el.dataset)));
}
function onProductKey(e) {
  if (e.key === 'Enter') { e.preventDefault(); const first = $('#pSugg .sugg-item'); if (first && !first.classList.contains('muted')) first.click(); }
}
function addProduct(d) {
  const price = parseFloat(d.price) || 0;
  const existing = currentSale.items.find(it => it.code === d.code);
  if (existing) { existing.qty += 1; }
  else { currentSale.items.push({ code: d.code, name: d.name, price, qty: 1 }); }
  $('#pSearch').value = ''; $('#pSugg').classList.remove('show');
  recalc(); renderSaleItems();
}

/* Save sale */
async function saveSale() {
  if (!currentSale.client_code && !currentSale.client_name) { toast('اختر الزبون أولاً', 'err'); return; }
  currentSale.items = currentSale.items.filter(it => it.qty > 0);
  if (!currentSale.items.length) { toast('أضف منتجات أولاً', 'err'); return; }
  currentSale.date = today();
  await idbPut('sales', currentSale);
  printReceipt(currentSale);
  toast('تم الحفظ', 'ok');
  resetSale(); renderSale();
}

/* ============ Receipt printing ============ */
function printReceipt(sale) {
  const items = sale.items.map((it, i) => `<tr><td>${esc(it.name)}</td><td class="num">${it.qty}×${fmt(it.price)}</td><td class="num">${fmt(it.qty * it.price)}</td></tr>`).join('');
  const html = `
  <div class="receipt">
    <div class="center shop">GESTION</div>
    <div class="center">${esc(CONFIG.shopName || '')}</div>
    <hr>
    <div class="center">${today()} ${new Date().toLocaleTimeString('fr-FR', {hour:'2-digit',minute:'2-digit'})}</div>
    <div>Client: ${esc(sale.client_code || '')} — ${esc(sale.client_name || '')}</div>
    <div>Agent: ${esc(sale.worker_name || '')}</div>
    <hr>
    <table>${items}</table>
    <hr>
    <div class="center big">TOTAL: ${fmt(sale.total)} DA</div>
    <hr>
    <div class="center">Merci</div>
  </div>`;
  $('#printArea').innerHTML = html;
  window.print();
}

/* ============ Sales list ============ */
async function renderSales() {
  const sales = await idbGetAll('sales');
  sales.sort((a, b) => b.id.localeCompare(a.id));
  const total = sales.reduce((s, x) => s + x.total, 0);
  $('#view').innerHTML = `
    <div class="card">
      <div class="card-title">مبيعاتي (${sales.length}) — المجموع: ${fmt(total)} DA</div>
      ${sales.map(s => `<div class="list-item">
        <div class="l1">${esc(s.client_name || s.client_code)} — ${fmt(s.total)} DA</div>
        <div class="l2">${s.date} · ${esc(s.worker_name)} · ${s.status === 'pending' ? '⏳ غير مرسل' : '✅ مرسل'}</div>
      </div>`).join('') || '<div class="muted">لا توجد مبيعات بعد</div>'}
    </div>`;
}

/* ============ Clients list ============ */
async function renderClients() {
  const clients = await idbGetAll('clients');
  clients.sort((a, b) => (parseInt(a.code) || 999999) - (parseInt(b.code) || 999999));
  $('#view').innerHTML = `
    <div class="card">
      <div class="card-title">الزبائن (${clients.length})</div>
      <div class="field"><input id="clSearch" placeholder="بحث..." oninput="filterClients(this.value)"></div>
      <div id="clList">${clients.map(c => `<div class="list-item" data-name="${esc(c.code)} ${esc(c.name)}"><div class="l1">${esc(c.code)} — ${esc(c.name)}</div><div class="l2">${esc(c.phone || '')}</div></div>`).join('') || '<div class="muted">لا توجد زبائن — قم بالمزامنة</div>'}</div>
    </div>`;
}
function filterClients(q) {
  q = q.toLowerCase();
  $$('#clList .list-item').forEach(el => el.style.display = (el.dataset.name || '').toLowerCase().includes(q) ? '' : 'none');
}

/* ============ Sync ============ */
async function doSync() {
  if (!CONFIG.url || !CONFIG.key) { openSettings(); toast('أدخل إعدادات الخادم أولاً', 'err'); return; }
  const btn = $('#syncBtn'); btn.disabled = true; btn.textContent = '⏳';
  try {
    const pushed = await pushSales();
    const pulled = await pullCatalog();
    toast('تم: أرسل ' + pushed + ' مبيعات · حمّل ' + pulled.products + ' منتج و ' + pulled.clients + ' زبون', 'ok');
  } catch (e) {
    toast('فشل المزامنة: ' + e.message, 'err');
  } finally {
    btn.disabled = false; btn.textContent = '🔄';
  }
  render();
}

/* ============ Settings ============ */
function openSettings() {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal-box">
      <div class="modal-title">⚙️ الإعدادات</div>
      <div class="field"><label>اسم العامل</label><input id="setWorker" value="${esc(CONFIG.worker)}"></div>
      <div class="field"><label>اسم المحل (يظهر في الوصل)</label><input id="setShopName" value="${esc(CONFIG.shopName || '')}"></div>
      <div class="field"><label>رابط الخادم (Supabase URL)</label><input id="setUrl" value="${esc(CONFIG.url)}" placeholder="https://xxxx.supabase.co"></div>
      <div class="field"><label>المفتاح (anon key)</label><input id="setKey" value="${esc(CONFIG.key)}"></div>
      <div class="field"><label>طباعة الوصل</label><select id="setPrint"><option value="browser">عبر نافذة الطباعة (SII Print Service)</option></select></div>
      <button class="btn btn-primary" id="saveSet">حفظ</button>
      <button class="btn btn-ghost" style="margin-top:8px" id="closeSet">إلغاء</button>
    </div>`;
  document.body.appendChild(overlay);
  $('#saveSet').addEventListener('click', () => {
    CONFIG.worker = $('#setWorker').value.trim();
    CONFIG.shopName = $('#setShopName').value.trim();
    CONFIG.url = $('#setUrl').value.trim();
    CONFIG.key = $('#setKey').value.trim();
    saveConfig();
    overlay.remove(); render();
    toast('تم حفظ الإعدادات', 'ok');
  });
  $('#closeSet').addEventListener('click', () => overlay.remove());
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
}

/* ============ Init ============ */
function init() {
  $('#syncBtn').addEventListener('click', doSync);
  $('#settingsBtn').addEventListener('click', openSettings);
  $$('.bottom-nav button').forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab; render(); }));
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  render();
}
document.addEventListener('DOMContentLoaded', init);
