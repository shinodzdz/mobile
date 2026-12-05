/* Gestion Mobile — Vente (offline + sync) */
'use strict';

/* ============ Config ============ */
const DEFAULT_CONFIG = { url: '', key: '', worker: '', shopName: '' };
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
    const rq = db.transaction(store, 'readonly').objectStore(store).getAll();
    rq.onsuccess = () => res(rq.result || []); rq.onerror = () => rej(rq.error);
  }));
}

/* ============ Helpers ============ */
function $(s) { return document.querySelector(s); }
function $$(s) { return Array.from(document.querySelectorAll(s)); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function fmt(n) { return (Math.round((Number(n) || 0) * 100) / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function today() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function uid() { return 's_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8); }
function toast(msg, type) {
  const t = $('#toast'); t.textContent = msg; t.className = 'toast show ' + (type || '');
  clearTimeout(t._t); t._t = setTimeout(() => t.className = 'toast', 2400);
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
  if (!CONFIG.url || !CONFIG.key) throw new Error('Paramètres incomplets');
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
        <label>Client</label>
        <input id="cSearch" placeholder="Code ou nom du client..." value="${esc(clientLabel)}" autocomplete="off">
        <div class="sugg-list" id="cSugg"></div>
      </div>
    </div>
    <div class="card">
      <div class="field">
        <label>Produit — tapez le code ou le nom</label>
        <input id="pSearch" placeholder="Rechercher un produit..." autocomplete="off">
      </div>
      <div id="pList" class="product-list"></div>
    </div>
    <div class="card">
      <div class="card-title">Panier</div>
      <div id="saleItems"></div>
      <div class="totals">
        <div class="total-row big"><span>Total</span><span id="saleTotal">${fmt(currentSale.total)}</span></div>
      </div>
    </div>
    <button class="btn btn-primary" id="saveSaleBtn">💾 Enregistrer & imprimer</button>`;

  $('#cSearch').addEventListener('input', onClientSearch);
  $('#cSearch').addEventListener('keydown', onClientKey);
  $('#pSearch').addEventListener('input', onProductSearch);
  $('#saveSaleBtn').addEventListener('click', saveSale);
  renderProductList('');
  renderSaleItems();
}

/* Product list (all, filtered by search) */
function renderProductList(q) {
  const box = $('#pList');
  if (!box) return;
  const products = (window._products || []);
  const filtered = products.filter(p => !q || (p.code || '').toLowerCase().includes(q) || (p.name || '').toLowerCase().includes(q));
  if (!filtered.length) { box.innerHTML = '<div class="muted">Aucun produit</div>'; return; }
  box.innerHTML = filtered.map(p => {
    const upc = Math.max(parseFloat(p.units_per_carton) || 1, 1);
    const retail = parseFloat(p.retail_price) || 0;
    const wholesale = parseFloat(p.wholesale_price) || 0;
    return `
    <div class="prod-item">
      <div class="pi-main"><div class="pi-name">${esc(p.name)}</div><div class="pi-code">${esc(p.code)}${upc > 1 ? ' · ' + upc + ' pièces/carton' : ''}</div></div>
      <div class="pi-prices">
        <div class="pi-unit">Pièce: <b>${fmt(retail)}</b></div>
        ${upc > 1 ? `<div class="pi-unit">Carton: <b>${fmt(wholesale)}</b></div>` : ''}
      </div>
      <div class="pi-actions">
        <button class="pi-add-piece" data-code="${esc(p.code)}" data-name="${esc(p.name)}" data-price="${retail}" data-unit="piece">+ Pièce</button>
        ${upc > 1 ? `<button class="pi-add-carton" data-code="${esc(p.code)}" data-name="${esc(p.name)}" data-price="${wholesale}" data-unit="carton">+ Carton</button>` : ''}
      </div>
    </div>`;
  }).join('');
  $$('#pList .pi-add-piece, #pList .pi-add-carton').forEach(b => b.addEventListener('click', (e) => { e.stopPropagation(); addProduct(b.dataset); }));
}

function onProductSearch() {
  const q = this.value.toLowerCase().trim();
  renderProductList(q);
}

function addProduct(d) {
  const price = parseFloat(d.price) || 0;
  const unit = d.unit || 'piece';
  const existing = currentSale.items.find(it => it.code === d.code && it.unit === unit);
  if (existing) { existing.qty += 1; }
  else { currentSale.items.push({ code: d.code, name: d.name, price, unit, qty: 1 }); }
  $('#pSearch').value = '';
  renderProductList('');
  recalc(); renderSaleItems();
  toast('+1 ' + d.name + ' (' + (unit === 'carton' ? 'carton' : 'pièce') + ')', 'ok');
}

/* Client search */
function onClientSearch() {
  const q = this.value.toLowerCase().trim();
  const box = $('#cSugg');
  if (!q) { box.classList.remove('show'); return; }
  const matches = window._clients.filter(c => (c.code || '').toLowerCase().includes(q) || (c.name || '').toLowerCase().includes(q)).slice(0, 8);
  box.innerHTML = matches.map(c => `<div class="sugg-item" data-code="${esc(c.code)}" data-name="${esc(c.name)}"><b>${esc(c.code)}</b> — ${esc(c.name)}</div>`).join('') || '<div class="sugg-item muted">Aucun</div>';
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

/* Cart */
function renderSaleItems() {
  const box = $('#saleItems');
  const items = currentSale.items;
  if (!items.length) { box.innerHTML = '<div class="muted">Panier vide — ajoutez des produits</div>'; return; }
  box.innerHTML = items.map((it, i) => `
    <div class="sale-row">
      <div class="prod"><div class="name">${esc(it.name)}</div><div class="code">${esc(it.code)} · ${fmt(it.price)} (${it.unit === 'carton' ? 'carton' : 'pièce'})</div></div>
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
  currentSale.total = currentSale.items.reduce((s, it) => s + (it.qty || 0) * it.price, 0);
  const t = $('#saleTotal'); if (t) t.textContent = fmt(currentSale.total);
}

/* Save sale */
async function saveSale() {
  if (!currentSale.client_code && !currentSale.client_name) { toast('Choisissez d\'abord le client', 'err'); return; }
  currentSale.items = currentSale.items.filter(it => it.qty > 0);
  if (!currentSale.items.length) { toast('Ajoutez d\'abord des produits', 'err'); return; }
  currentSale.date = today();
  await idbPut('sales', currentSale);
  printReceipt(currentSale);
  toast('Vente enregistrée', 'ok');
  resetSale(); renderSale();
}

/* ============ Receipt printing ============ */
function printReceipt(sale) {
  const items = sale.items.map((it) => `<tr><td>${esc(it.name)}</td><td class="num">${it.qty}${it.unit === 'carton' ? 'c' : ''}×${fmt(it.price)}</td><td class="num">${fmt(it.qty * it.price)}</td></tr>`).join('');
  const html = `
  <div class="receipt">
    <div class="center shop">${esc(CONFIG.shopName || 'GESTION')}</div>
    <hr>
    <div class="center">${today()} ${new Date().toLocaleTimeString('fr-FR', {hour:'2-digit',minute:'2-digit'})}</div>
    <div>Client: ${esc(sale.client_code || '')} — ${esc(sale.client_name || '')}</div>
    <div>Agent: ${esc(sale.worker_name || '')}</div>
    <hr>
    <table>${items}</table>
    <hr>
    <div class="center big">TOTAL: ${fmt(sale.total)} DA</div>
    <hr>
    <div class="center">Merci de votre visite</div>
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
      <div class="card-title">Mes ventes (${sales.length}) — Total: ${fmt(total)} DA</div>
      ${sales.map(s => `<div class="list-item">
        <div class="l1">${esc(s.client_name || s.client_code)} — ${fmt(s.total)} DA</div>
        <div class="l2">${s.date} · ${esc(s.worker_name)} · ${s.status === 'pending' ? '⏳ Non envoyée' : '✅ Envoyée'}</div>
      </div>`).join('') || '<div class="muted">Aucune vente</div>'}
    </div>`;
}

/* ============ Clients list ============ */
async function renderClients() {
  const clients = await idbGetAll('clients');
  clients.sort((a, b) => (parseInt(a.code) || 999999) - (parseInt(b.code) || 999999));
  $('#view').innerHTML = `
    <div class="card">
      <div class="card-title">Clients (${clients.length})</div>
      <div class="field"><input id="clSearch" placeholder="Rechercher..." oninput="filterClients(this.value)"></div>
      <div id="clList">${clients.map(c => `<div class="list-item" data-name="${esc(c.code)} ${esc(c.name)}"><div class="l1">${esc(c.code)} — ${esc(c.name)}</div><div class="l2">${esc(c.phone || '')}</div></div>`).join('') || '<div class="muted">Aucun client — synchronisez</div>'}</div>
    </div>`;
}
function filterClients(q) {
  q = q.toLowerCase();
  $$('#clList .list-item').forEach(el => el.style.display = (el.dataset.name || '').toLowerCase().includes(q) ? '' : 'none');
}

/* ============ Sync ============ */
async function doSync() {
  if (!CONFIG.url || !CONFIG.key) { openSettings(); toast('Saisissez les paramètres du serveur', 'err'); return; }
  const btn = $('#syncBtn'); btn.disabled = true; btn.textContent = '⏳';
  try {
    const pushed = await pushSales();
    const pulled = await pullCatalog();
    toast('OK : ' + pushed + ' vente(s) envoyée(s) · ' + pulled.products + ' produits, ' + pulled.clients + ' clients', 'ok');
  } catch (e) {
    toast('Échec de la synchronisation : ' + e.message, 'err');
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
      <div class="modal-title">⚙️ Paramètres</div>
      <div class="field"><label>Agent connecté</label><input value="${esc(CONFIG.worker || '')}" disabled></div>
      <div class="field"><label>Nom du magasin (sur le reçu)</label><input id="setShopName" value="${esc(CONFIG.shopName || '')}"></div>
      <div class="field"><label>URL du serveur (Supabase)</label><input id="setUrl" value="${esc(CONFIG.url)}" placeholder="https://xxxx.supabase.co"></div>
      <div class="field"><label>Clé (anon key)</label><input id="setKey" value="${esc(CONFIG.key)}"></div>
      <button class="btn btn-primary" id="saveSet">Enregistrer</button>
      <button class="btn btn-ghost" style="margin-top:8px" id="closeSet">Annuler</button>
      <button class="btn btn-danger" style="margin-top:8px" id="logoutBtn">Déconnexion</button>
    </div>`;
  document.body.appendChild(overlay);
  $('#saveSet').addEventListener('click', () => {
    CONFIG.shopName = $('#setShopName').value.trim();
    CONFIG.url = $('#setUrl').value.trim();
    CONFIG.key = $('#setKey').value.trim();
    saveConfig();
    overlay.remove(); render();
    toast('Paramètres enregistrés', 'ok');
  });
  $('#closeSet').addEventListener('click', () => overlay.remove());
  $('#logoutBtn').addEventListener('click', () => { overlay.remove(); logout(); });
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
}

/* ============ Login ============ */
async function verifyWorker(name, password) {
  if (!CONFIG.url || !CONFIG.key) throw new Error('Paramètres incomplets');
  const workers = await sbGet('workers', 'select=*');
  const w = workers.find(x => (x.name || '') === name);
  if (!w) return false;
  if (w.active === false) return false;
  return (w.password || '') === password;
}

function showLogin() {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal-box">
      <div class="modal-title">🔐 Connexion agent</div>
      <div class="field"><label>Nom</label><input id="loginName" placeholder="Votre nom" autocomplete="off"></div>
      <div class="field"><label>Mot de passe</label><input type="password" id="loginPw" placeholder="Mot de passe"></div>
      <button class="btn btn-primary" id="loginBtn">Se connecter</button>
      <button class="btn btn-ghost" style="margin-top:8px" id="loginSettings">⚙️ Paramètres</button>
      <div id="loginErr" style="color:#b91c1c;margin-top:10px;font-size:14px"></div>
    </div>`;
  document.body.appendChild(overlay);
  $('#loginBtn').addEventListener('click', doLogin);
  $('#loginPw').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
  $('#loginSettings').addEventListener('click', () => { overlay.remove(); openSettings(); });
  async function doLogin() {
    const name = $('#loginName').value.trim();
    const pw = $('#loginPw').value;
    if (!name) { $('#loginErr').textContent = 'Entrez votre nom'; return; }
    $('#loginBtn').disabled = true; $('#loginBtn').textContent = '...';
    try {
      const ok = await verifyWorker(name, pw);
      if (ok) {
        CONFIG.worker = name; saveConfig();
        overlay.remove(); render();
        toast('Bienvenue ' + name, 'ok');
      } else {
        $('#loginErr').textContent = 'Nom ou mot de passe incorrect';
      }
    } catch (e) {
      $('#loginErr').textContent = 'Erreur : ' + e.message;
    }
    $('#loginBtn').disabled = false; $('#loginBtn').textContent = 'Se connecter';
  }
}

function logout() {
  CONFIG.worker = ''; saveConfig();
  showLogin();
}

/* ============ Init ============ */
function init() {
  $('#syncBtn').addEventListener('click', doSync);
  $('#settingsBtn').addEventListener('click', openSettings);
  $$('.bottom-nav button').forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab; render(); }));
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (!CONFIG.worker) { showLogin(); }
  else { render(); }
}
document.addEventListener('DOMContentLoaded', init);
