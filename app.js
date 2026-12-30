'use strict';

const LS_KEY = 'presupuesto_usd_v1';
const DB_NAME = 'presupuesto_usd_db';
const STORE_NAME = 'state';
const BACKUP_AGE = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_CATS = [
  { id: 'vivienda', nombre: 'Vivienda', emoji: '🏠', color: '#007aff', tipo: 'gasto', limite: 1200 },
  { id: 'comida', nombre: 'Supermercado', emoji: '🛒', color: '#34c759', tipo: 'gasto', limite: 500 },
  { id: 'restaurantes', nombre: 'Restaurantes', emoji: '🍽️', color: '#ff9f0a', tipo: 'gasto', limite: 200 },
  { id: 'transporte', nombre: 'Transporte', emoji: '🚗', color: '#5856d6', tipo: 'gasto', limite: 250 },
  { id: 'servicios', nombre: 'Servicios', emoji: '💡', color: '#ffcc00', tipo: 'gasto', limite: 180 },
  { id: 'salud', nombre: 'Salud', emoji: '🩺', color: '#ff3b30', tipo: 'gasto', limite: 150 },
  { id: 'ocio', nombre: 'Ocio', emoji: '🎬', color: '#af52de', tipo: 'gasto', limite: 120 },
  { id: 'compras', nombre: 'Compras', emoji: '🛍️', color: '#ff2d55', tipo: 'gasto', limite: 150 },
  { id: 'sueldo', nombre: 'Sueldo', emoji: '💼', color: '#34c759', tipo: 'ingreso', limite: 0 },
  { id: 'freelance', nombre: 'Extra', emoji: '⚡', color: '#007aff', tipo: 'ingreso', limite: 0 }
];

const $ = (id) => document.getElementById(id);
const now = new Date();
const mesActual = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
const fechaHoy = `${mesActual}-${String(now.getDate()).padStart(2, '0')}`;
let state = { mes: mesActual, categorias: DEFAULT_CATS.map(c => ({ ...c })), movimientos: [], metas: [], fijos: [], ultimoRespaldo: null };
let mostrarTodos = false;
let respaldoPendiente = null;
let toastTimer;

const fmtUSD = (n) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(n) || 0);
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const safeColor = (value) => /^#[0-9a-f]{6}$/i.test(String(value)) ? value : '#8e8e93';
const newId = () => crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function normalizeState(raw) {
  const source = raw?.state && typeof raw.state === 'object' ? raw.state : raw || {};
  const inputCats = source.categorias || source.categories;
  let categorias = Array.isArray(inputCats) && inputCats.length ? inputCats.map((c, i) => ({
    id: String(c.id ?? `cat_${i}`),
    nombre: String(c.nombre ?? c.name ?? 'Categoría'),
    emoji: String(c.emoji || '🏷️'),
    color: safeColor(c.color),
    tipo: c.tipo === 'ingreso' || c.type === 'income' ? 'ingreso' : 'gasto',
    limite: Number(c.limite ?? source.limits?.[c.nombre ?? c.name] ?? 0)
  })) : DEFAULT_CATS.map(c => ({ ...c }));
  const byName = new Map(categorias.map(c => [c.nombre, c.id]));
  const inputMovs = source.movimientos || source.transactions;
  const movimientos = Array.isArray(inputMovs) ? inputMovs.map((m, i) => {
    const tipo = m.tipo === 'ingreso' || m.type === 'income' ? 'ingreso' : 'gasto';
    const oldCategory = m.catId ?? m.category;
    const catId = categorias.some(c => c.id === String(oldCategory)) ? String(oldCategory) : byName.get(String(oldCategory)) || categorias.find(c => c.tipo === tipo)?.id || '';
    const fecha = String(m.fecha || m.isoDate || fechaHoy);
    return {
      id: String(m.id ?? `mov_${i}`), tipo, monto: Number(m.monto ?? m.amount) || 0, catId, fecha,
      nota: String(m.nota ?? m.desc ?? ''), metodo: String(m.metodo ?? m.method ?? '')
    };
  }) : [];
  const metas = Array.isArray(source.metas || source.goals) ? (source.metas || source.goals).map((m, i) => ({
    id: String(m.id ?? `meta_${i}`), nombre: String(m.nombre ?? m.name ?? 'Meta'),
    objetivo: Number(m.objetivo ?? m.target) || 0, actual: Number(m.actual ?? m.current) || 0
  })) : [];
  const fijos = Array.isArray(source.fijos || source.recurring) ? (source.fijos || source.recurring).map((f, i) => {
    const oldCategory = f.catId ?? f.category;
    return {
      id: String(f.id ?? `fijo_${i}`), nombre: String(f.nombre ?? f.name ?? 'Gasto fijo'),
      monto: Number(f.monto ?? f.amount) || 0, dia: Number(f.dia ?? f.day) || 1,
      catId: categorias.some(c => c.id === String(oldCategory)) ? String(oldCategory) : byName.get(String(oldCategory)) || categorias.find(c => c.id === 'servicios')?.id || categorias.find(c => c.tipo === 'gasto')?.id || ''
    };
  }) : [];
  if (source.limits && typeof source.limits === 'object') {
    for (const cat of categorias) if (!cat.limite) cat.limite = Number(source.limits[cat.nombre]) || 0;
  }
  return {
    mes: /^\d{4}-\d{2}$/.test(source.mes || '') ? source.mes : mesActual,
    categorias, movimientos, metas, fijos,
    ultimoRespaldo: Number(source.ultimoRespaldo || source.lastBackupTimestamp) || null
  };
}

function openDB() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('IndexedDB no disponible'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) req.result.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('No se pudo abrir IndexedDB'));
  });
}

async function saveAll() {
  let saved = false;
  try { localStorage.setItem(LS_KEY, JSON.stringify(state)); saved = true; } catch (_) {}
  try {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(state, 'main');
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error('No se pudo guardar en IndexedDB'));
      tx.onabort = () => reject(tx.error || new Error('Guardado cancelado'));
    });
    db.close();
    saved = true;
  } catch (_) {}
  $('storageDot').className = saved ? 'dot' : 'dot warn';
  $('storageText').textContent = saved ? 'Guardado en este dispositivo' : 'Error al guardar';
  updateBackupUI();
  return saved;
}

async function loadAll() {
  let loaded = null;
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) loaded = normalizeState(JSON.parse(raw));
  } catch (_) {}
  try {
    const db = await openDB();
    const idbData = await new Promise((resolve, reject) => {
      const req = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get('main');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    const normalized = idbData ? normalizeState(idbData) : null;
    if (normalized && (!loaded || normalized.movimientos.length > loaded.movimientos.length)) loaded = normalized;
  } catch (_) {}
  if (loaded) state = loaded;
  try {
    if (navigator.storage?.persist) {
      const persisted = await navigator.storage.persist();
      $('storageDot').className = persisted ? 'dot' : 'dot warn';
      $('storageText').textContent = persisted ? 'Almacenamiento protegido' : 'Guardado local';
    } else {
      $('storageText').textContent = 'Guardado en este dispositivo';
    }
  } catch (_) {
    $('storageText').textContent = 'Guardado en este dispositivo';
  }
  render();
}

function getCat(id) {
  return state.categorias.find(c => c.id === id) || { nombre: 'Otro', emoji: '💳', color: '#8e8e93', limite: 0 };
}

function getMovimientosMes() {
  return mostrarTodos ? state.movimientos : state.movimientos.filter(m => (m.fecha || '').startsWith(state.mes));
}

function populateSelectors() {
  const tipo = $('txTipo').value;
  const formCat = $('txCat');
  const previous = formCat.value;
  formCat.innerHTML = state.categorias.filter(c => c.tipo === tipo)
    .map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.emoji)} ${escapeHtml(c.nombre)}</option>`).join('');
  if ([...formCat.options].some(o => o.value === previous)) formCat.value = previous;
  const filter = $('filtroCategoria');
  const filterValue = filter.value;
  filter.innerHTML = '<option value="todas">Todas las categorías</option>' +
    state.categorias.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.emoji)} ${escapeHtml(c.nombre)}</option>`).join('');
  if ([...filter.options].some(o => o.value === filterValue)) filter.value = filterValue;
  const fixedCategory = $('fijoCat').value;
  $('fijoCat').innerHTML = state.categorias.filter(c => c.tipo === 'gasto')
    .map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.emoji)} ${escapeHtml(c.nombre)}</option>`).join('');
  if ([...$('fijoCat').options].some(o => o.value === fixedCategory)) $('fijoCat').value = fixedCategory;
  else if (state.categorias.some(c => c.id === 'servicios' && c.tipo === 'gasto')) $('fijoCat').value = 'servicios';
}

function updateMonthLabel() {
  const label = $('monthLabel');
  label.textContent = mostrarTodos ? 'Todos' : new Date(`${state.mes}-01T12:00:00`).toLocaleDateString('es-ES', { month: 'short', year: 'numeric' });
  $('nextMonth').disabled = mostrarTodos;
}

function render() {
  updateMonthLabel();
  populateSelectors();
  const movMes = getMovimientosMes();
  const ingresos = movMes.filter(m => m.tipo === 'ingreso').reduce((sum, m) => sum + Number(m.monto), 0);
  const gastos = movMes.filter(m => m.tipo === 'gasto').reduce((sum, m) => sum + Number(m.monto), 0);
  const balance = ingresos - gastos;
  $('kpiIngresos').textContent = fmtUSD(ingresos);
  $('kpiGastos').textContent = fmtUSD(gastos);
  $('kpiBalance').textContent = fmtUSD(balance);
  $('anIngresos').textContent = fmtUSD(ingresos);
  $('anGastos').textContent = fmtUSD(gastos);
  $('anAhorro').textContent = fmtUSD(balance);
  const flow = ingresos + gastos;
  $('cfIncome').style.width = flow ? `${(ingresos / flow) * 100}%` : '50%';
  $('cfExpense').style.width = flow ? `${(gastos / flow) * 100}%` : '50%';
  $('savingsRate').textContent = `Tasa de ahorro: ${ingresos > 0 ? Math.round((balance / ingresos) * 100) : 0}%`;

  const query = $('buscarTx').value.trim().toLocaleLowerCase();
  const type = $('filtroTipo').value;
  const catId = $('filtroCategoria').value;
  const filtered = movMes.filter(m => {
    const cat = getCat(m.catId);
    return (type === 'todos' || m.tipo === type) && (catId === 'todas' || m.catId === catId) &&
      (!query || `${m.nota} ${cat.nombre} ${m.metodo || ''}`.toLocaleLowerCase().includes(query));
  });
  $('txCount').textContent = String(filtered.length);
  $('txList').innerHTML = filtered.length ? filtered.map(m => {
    const cat = getCat(m.catId);
    const income = m.tipo === 'ingreso';
    return `<div class="item"><div class="item-left"><div class="badge" style="background:${safeColor(cat.color)}22;">${escapeHtml(cat.emoji)}</div><div><div class="item-title">${escapeHtml(m.nota || cat.nombre)}</div><div class="item-sub">${escapeHtml(cat.nombre)} · ${escapeHtml(m.fecha)}${m.metodo ? ` · ${escapeHtml(m.metodo)}` : ''}</div></div></div><div style="display:flex;align-items:center;gap:8px;"><strong style="color:${income ? 'var(--ok)' : 'var(--text)'};">${income ? '+' : '−'}${fmtUSD(m.monto)}</strong><button class="btn danger" data-action="delete-tx" data-id="${escapeHtml(m.id)}" aria-label="Eliminar movimiento" style="padding:6px 9px;font-size:12px;">✕</button></div></div>`;
  }).join('') : '<div class="item-sub">Sin movimientos para este filtro.</div>';

  const gastoPorCat = new Map();
  for (const m of movMes) if (m.tipo === 'gasto') gastoPorCat.set(m.catId, (gastoPorCat.get(m.catId) || 0) + Number(m.monto));
  const catsConGasto = state.categorias.filter(c => c.tipo === 'gasto' && gastoPorCat.has(c.id))
    .map(c => ({ ...c, total: gastoPorCat.get(c.id) }));
  const totalG = catsConGasto.reduce((sum, c) => sum + c.total, 0);
  let offset = 0;
  const radius = 54, circumference = 2 * Math.PI * radius;
  $('donutSvg').innerHTML = totalG ? catsConGasto.map(c => {
    const length = (c.total / totalG) * circumference;
    const circle = `<circle cx="75" cy="75" r="${radius}" fill="none" stroke="${safeColor(c.color)}" stroke-width="20" stroke-dasharray="${length} ${circumference}" stroke-dashoffset="${-offset}" transform="rotate(-90 75 75)"/>`;
    offset += length;
    return circle;
  }).join('') : `<circle cx="75" cy="75" r="${radius}" fill="none" stroke="#e5e5ea" stroke-width="20"/>`;
  $('donutLegend').innerHTML = catsConGasto.length ? catsConGasto.map(c =>
    `<div class="legend-row"><span><span class="swatch" style="background:${safeColor(c.color)}"></span>${escapeHtml(c.emoji)} ${escapeHtml(c.nombre)}</span><strong>${fmtUSD(c.total)} · ${Math.round(c.total / totalG * 100)}%</strong></div>`
  ).join('') : '<div class="item-sub">Aún no hay gastos este periodo.</div>';

  $('limitsList').innerHTML = state.categorias.filter(c => c.tipo === 'gasto' && Number(c.limite) > 0).map(c => {
    const spent = gastoPorCat.get(c.id) || 0;
    const pct = Math.round(spent / Number(c.limite) * 100);
    const color = pct >= 100 ? 'var(--bad)' : pct >= 80 ? 'var(--warn)' : 'var(--ok)';
    return `<div class="item" style="display:block;"><div style="display:flex;justify-content:space-between;font-size:13px;gap:8px;"><span>${escapeHtml(c.emoji)} ${escapeHtml(c.nombre)}</span><strong>${fmtUSD(spent)} / ${fmtUSD(c.limite)} (${pct}%)</strong></div><div class="bar-bg"><div class="bar-fill" style="width:${Math.min(100, pct)}%;background:${color};"></div></div></div>`;
  }).join('') || '<div class="item-sub">Define límites en Ajustes.</div>';

  $('metasList').innerHTML = state.metas.map(m => {
    const pct = m.objetivo > 0 ? Math.min(100, Math.round(m.actual / m.objetivo * 100)) : 0;
    return `<div class="item" style="display:block;"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><div><div class="item-title">${escapeHtml(m.nombre)}</div><div class="item-sub">${fmtUSD(m.actual)} de ${fmtUSD(m.objetivo)} · ${pct}%</div></div><div style="display:flex;gap:6px;"><button class="btn secondary" data-action="deposit-goal" data-id="${escapeHtml(m.id)}" style="padding:7px 10px;font-size:12px;">Abonar</button><button class="btn danger" data-action="delete-goal" data-id="${escapeHtml(m.id)}" aria-label="Eliminar meta" style="padding:7px 10px;font-size:12px;">✕</button></div></div><div class="bar-bg"><div class="bar-fill" style="width:${pct}%;background:var(--accent);"></div></div></div>`;
  }).join('') || '<div class="item-sub">Sin metas todavía.</div>';

  $('fijosList').innerHTML = state.fijos.map(f => {
    const cat = getCat(f.catId);
    return `<div class="item"><div class="item-left"><div class="badge" style="background:${safeColor(cat.color)}22;">${escapeHtml(cat.emoji)}</div><div><div class="item-title">${escapeHtml(f.nombre)}</div><div class="item-sub">${fmtUSD(f.monto)} · ${escapeHtml(cat.nombre)} · Día ${Number(f.dia) || 1}</div></div></div><div style="display:flex;gap:6px;"><button class="btn ok" data-action="register-fixed" data-id="${escapeHtml(f.id)}" style="padding:7px 10px;font-size:12px;">Registrar hoy</button><button class="btn danger" data-action="delete-fixed" data-id="${escapeHtml(f.id)}" aria-label="Eliminar fijo" style="padding:7px 10px;font-size:12px;">✕</button></div></div>`;
  }).join('') || '<div class="item-sub">Sin gastos fijos.</div>';

  $('catsList').innerHTML = state.categorias.map(c => `<div class="item"><div class="item-left"><div class="badge" style="background:${safeColor(c.color)}22;">${escapeHtml(c.emoji)}</div><div><div class="item-title">${escapeHtml(c.nombre)}</div><div class="item-sub">${c.tipo === 'gasto' ? 'Gasto' : 'Ingreso'}</div>${c.tipo === 'gasto' ? `<label style="margin:5px 0 0;">Límite mensual ($)<input type="number" min="0" step="0.01" value="${Number(c.limite) || ''}" data-action="set-limit" data-id="${escapeHtml(c.id)}" aria-label="Límite de ${escapeHtml(c.nombre)}" style="padding:5px 8px;font-size:12px;"></label>` : ''}</div></div><button class="btn danger" data-action="delete-cat" data-id="${escapeHtml(c.id)}" aria-label="Eliminar categoría" style="padding:6px 9px;font-size:12px;">✕</button></div>`).join('');
  updateBackupUI();
}

function updateBackupUI() {
  const last = Number(state.ultimoRespaldo) || 0;
  $('lastBackupLabel').textContent = last ? `Último respaldo: ${new Date(last).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' })}` : 'Último respaldo: Nunca';
  const reminder = $('backupReminder');
  if (!state.movimientos.length || (last && Date.now() - last < BACKUP_AGE)) {
    reminder.classList.add('hidden');
    return;
  }
  const days = last ? Math.floor((Date.now() - last) / 86400000) : 0;
  $('backupReminderText').textContent = last ? `Han pasado ${days} días desde tu último respaldo.` : 'Aún no has guardado un respaldo de tus movimientos.';
  reminder.classList.remove('hidden');
}

async function deleteTx(id) {
  state.movimientos = state.movimientos.filter(m => m.id !== id);
  await saveAll(); render(); toast('Movimiento eliminado');
}
async function registerFixed(id) {
  const fixed = state.fijos.find(f => f.id === id);
  if (!fixed) return;
  state.movimientos.unshift({ id: newId(), tipo: 'gasto', monto: fixed.monto, catId: fixed.catId, fecha: fechaHoy, nota: fixed.nombre, metodo: 'Débito' });
  await saveAll(); render(); toast('Gasto fijo registrado');
}
async function makeBackup() {
  const stamp = fechaHoy;
  state.ultimoRespaldo = Date.now();
  const payload = { app: 'Mis finanzas', currency: 'USD', exportedAt: new Date().toISOString(), state };
  downloadFile(`respaldo_presupuesto_${stamp}.json`, JSON.stringify(payload, null, 2), 'application/json');
  const quote = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const rows = [['Fecha', 'Tipo', 'Categoría', 'Descripción', 'Método', 'Monto (USD)']];
  for (const m of state.movimientos) rows.push([
    m.fecha, m.tipo === 'ingreso' ? 'Ingreso' : 'Gasto', getCat(m.catId).nombre,
    m.nota, m.metodo, `${m.tipo === 'ingreso' ? '' : '-'}${Number(m.monto).toFixed(2)}`
  ]);
  downloadFile(`presupuesto_${stamp}.csv`, `\uFEFF${rows.map(row => row.map(quote).join(',')).join('\r\n')}`, 'text/csv;charset=utf-8');
  const income = state.movimientos.filter(m => m.tipo === 'ingreso').reduce((s, m) => s + Number(m.monto), 0);
  const expense = state.movimientos.filter(m => m.tipo === 'gasto').reduce((s, m) => s + Number(m.monto), 0);
  const summary = `Mis finanzas | Balance ${fmtUSD(income - expense)} | Ingresos ${fmtUSD(income)} | Gastos ${fmtUSD(expense)} | Movimientos ${state.movimientos.length}`;
  try { await navigator.clipboard.writeText(summary); } catch (_) {}
  await saveAll();
  toast('Respaldo JSON + CSV listo');
}

function downloadFile(filename, content, mime) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function mergeImported(imported) {
  const categoryIds = new Map();
  for (const category of imported.categorias) {
    const sameName = state.categorias.find(current => current.nombre.toLocaleLowerCase() === category.nombre.toLocaleLowerCase());
    if (sameName) {
      categoryIds.set(category.id, sameName.id);
    } else if (state.categorias.some(current => current.id === category.id)) {
      const copy = { ...category, id: newId() };
      state.categorias.push(copy);
      categoryIds.set(category.id, copy.id);
    } else {
      state.categorias.push({ ...category });
      categoryIds.set(category.id, category.id);
    }
  }
  for (const movement of imported.movimientos) movement.catId = categoryIds.get(movement.catId) || movement.catId;
  for (const fixed of imported.fijos) fixed.catId = categoryIds.get(fixed.catId) || fixed.catId;
  const txIds = new Set(state.movimientos.map(m => m.id));
  state.movimientos.push(...imported.movimientos.filter(m => !txIds.has(m.id)));
  const goalIds = new Set(state.metas.map(m => m.id));
  state.metas.push(...imported.metas.filter(m => !goalIds.has(m.id)));
  const fixedIds = new Set(state.fijos.map(f => f.id));
  state.fijos.push(...imported.fijos.filter(f => !fixedIds.has(f.id)));
  for (const cat of state.categorias) {
    const importedCat = imported.categorias.find(c => c.nombre === cat.nombre);
    if (importedCat && importedCat.limite > 0) cat.limite = importedCat.limite;
  }
}

$('txFecha').value = fechaHoy;
$('txForm').addEventListener('submit', async event => {
  event.preventDefault();
  const monto = Number($('txMonto').value);
  const nota = $('txNota').value.trim();
  if (!Number.isFinite(monto) || monto <= 0 || !nota) return;
  state.movimientos.unshift({ id: newId(), tipo: $('txTipo').value, monto, catId: $('txCat').value, fecha: $('txFecha').value || fechaHoy, nota, metodo: $('txMetodo').value });
  $('txMonto').value = ''; $('txNota').value = '';
  await saveAll(); render(); toast('Movimiento guardado');
});

$('addMetaBtn').addEventListener('click', async () => {
  const nombre = $('metaNombre').value.trim(), objetivo = Number($('metaObj').value), actual = Number($('metaInicial').value) || 0;
  if (!nombre || !Number.isFinite(objetivo) || objetivo <= 0 || actual < 0) return;
  state.metas.push({ id: newId(), nombre, objetivo, actual });
  $('metaNombre').value = ''; $('metaObj').value = ''; $('metaInicial').value = '';
  await saveAll(); render(); toast('Meta agregada');
});

$('addFijoBtn').addEventListener('click', async () => {
  const nombre = $('fijoNombre').value.trim(), monto = Number($('fijoMonto').value), dia = Number($('fijoDia').value);
  if (!nombre || !Number.isFinite(monto) || monto <= 0 || !Number.isInteger(dia) || dia < 1 || dia > 31) {
    toast('Completa el gasto y un día entre 1 y 31'); return;
  }
  state.fijos.push({ id: newId(), nombre, monto, dia, catId: $('fijoCat').value });
  $('fijoNombre').value = ''; $('fijoMonto').value = ''; $('fijoDia').value = '';
  await saveAll(); render(); toast('Gasto fijo agregado');
});

$('addCatBtn').addEventListener('click', async () => {
  const nombre = $('catNombre').value.trim();
  const limite = Number($('catLimite').value) || 0;
  if (!nombre || limite < 0 || state.categorias.some(c => c.nombre.toLocaleLowerCase() === nombre.toLocaleLowerCase() && c.tipo === $('catTipo').value)) {
    toast('Nombre vacío o categoría duplicada'); return;
  }
  const palette = ['#007aff', '#34c759', '#ff9f0a', '#af52de', '#ff2d55', '#5ac8fa'];
  state.categorias.push({ id: newId(), nombre, emoji: $('catEmoji').value.trim() || '🏷️', color: palette[state.categorias.length % palette.length], tipo: $('catTipo').value, limite });
  $('catNombre').value = ''; $('catLimite').value = '';
  await saveAll(); render(); toast('Categoría creada');
});
$('quickAddCatBtn').addEventListener('click', async () => {
  const nombre = prompt('Nombre de la nueva categoría');
  if (!nombre?.trim()) return;
  const normalizedName = nombre.trim();
  const tipo = $('txTipo').value;
  if (state.categorias.some(c => c.tipo === tipo && c.nombre.toLocaleLowerCase() === normalizedName.toLocaleLowerCase())) {
    toast('Esa categoría ya existe'); return;
  }
  const palette = ['#007aff', '#34c759', '#ff9f0a', '#af52de', '#ff2d55', '#5ac8fa'];
  const category = { id: newId(), nombre: normalizedName, emoji: '🏷️', color: palette[state.categorias.length % palette.length], tipo, limite: 0 };
  state.categorias.push(category);
  await saveAll(); render(); $('txCat').value = category.id; toast('Categoría creada');
});

document.querySelectorAll('.tab').forEach(button => button.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach(tab => tab.classList.toggle('active', tab === button));
  ['inicio', 'analisis', 'metas', 'ajustes'].forEach(name => $(`tab-${name}`).classList.toggle('hidden', name !== button.dataset.tab));
}));

$('txTipo').addEventListener('change', render);
$('buscarTx').addEventListener('input', render);
$('filtroTipo').addEventListener('change', render);
$('filtroCategoria').addEventListener('change', render);
$('prevMonth').addEventListener('click', async () => {
  mostrarTodos = false;
  const [year, month] = state.mes.split('-').map(Number);
  const date = new Date(year, month - 2, 1);
  state.mes = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  await saveAll(); render();
});
$('nextMonth').addEventListener('click', async () => {
  if (mostrarTodos) return;
  const [year, month] = state.mes.split('-').map(Number);
  const date = new Date(year, month, 1);
  state.mes = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  await saveAll(); render();
});
$('monthLabel').addEventListener('click', () => { mostrarTodos = !mostrarTodos; render(); });
$('reminderBackup').addEventListener('click', makeBackup);
$('backupBtn').addEventListener('click', makeBackup);
$('restoreInput').addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (!parsed || typeof parsed !== 'object' || !(Array.isArray(parsed.movimientos) || Array.isArray(parsed.transactions) || Array.isArray(parsed.state?.movimientos) || Array.isArray(parsed.state?.transactions))) throw new Error('Formato no reconocido');
    respaldoPendiente = normalizeState(parsed);
    $('restoreDetails').textContent = `Se encontraron ${respaldoPendiente.movimientos.length} movimientos, ${respaldoPendiente.metas.length} metas y ${respaldoPendiente.fijos.length} gastos fijos.`;
    $('restoreModal').hidden = false;
  } catch (_) {
    toast('Archivo JSON inválido o formato no compatible');
  }
  event.target.value = '';
});
$('mergeRestore').addEventListener('click', async () => {
  if (!respaldoPendiente) return;
  mergeImported(respaldoPendiente); respaldoPendiente = null; $('restoreModal').hidden = true;
  await saveAll(); render(); toast('Respaldo fusionado');
});
$('replaceRestore').addEventListener('click', async () => {
  if (!respaldoPendiente) return;
  state = respaldoPendiente; respaldoPendiente = null; $('restoreModal').hidden = true;
  await saveAll(); render(); toast('Respaldo restaurado');
});
$('cancelRestore').addEventListener('click', () => { respaldoPendiente = null; $('restoreModal').hidden = true; });
$('clearAllBtn').addEventListener('click', async () => {
  if (!confirm('¿Borrar todos los movimientos, metas y gastos fijos? Tus categorías se conservarán.')) return;
  state.movimientos = []; state.metas = []; state.fijos = [];
  await saveAll(); render(); toast('Datos eliminados');
});

document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const { action, id } = button.dataset;
  if (action === 'delete-tx') await deleteTx(id);
  if (action === 'delete-cat') {
    const cat = state.categorias.find(c => c.id === id);
    if (!cat) return;
    if (state.movimientos.some(m => m.catId === id) || state.fijos.some(f => f.catId === id)) { toast('No se puede borrar una categoría en uso'); return; }
    state.categorias = state.categorias.filter(c => c.id !== id);
    await saveAll(); render(); toast('Categoría eliminada');
  }
  if (action === 'delete-goal') {
    state.metas = state.metas.filter(m => m.id !== id);
    await saveAll(); render(); toast('Meta eliminada');
  }
  if (action === 'deposit-goal') {
    const goal = state.metas.find(m => m.id === id);
    if (!goal) return;
    const value = prompt(`¿Cuánto deseas abonar a "${goal.nombre}"?`, '50');
    if (value === null) return;
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0) { toast('Ingresa un monto válido'); return; }
    goal.actual += amount;
    await saveAll(); render(); toast('Abono registrado');
  }
  if (action === 'register-fixed') await registerFixed(id);
  if (action === 'delete-fixed') {
    state.fijos = state.fijos.filter(f => f.id !== id);
    await saveAll(); render(); toast('Gasto fijo eliminado');
  }
});
document.addEventListener('change', async event => {
  const input = event.target.closest('[data-action="set-limit"]');
  if (!input) return;
  const category = state.categorias.find(c => c.id === input.dataset.id);
  const limit = Number(input.value);
  if (!category || !Number.isFinite(limit) || limit < 0) { toast('Ingresa un límite válido'); render(); return; }
  category.limite = limit;
  await saveAll(); render(); toast(limit ? 'Límite actualizado' : 'Límite eliminado');
});

loadAll();
