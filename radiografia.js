/* radiografia.js: qué tengo, qué pago y cada cuánto, qué se puede bajar, y el historial de movimientos.
   El historial de statements se queda SOLO en este teléfono (localStorage): no va a la sincronización.
   Las decisiones (mantener / bajar / cancelar) y lo que tienen (patrimonio) sí se comparten.
   Todo se calcula en centavos enteros. */
(function(root){
'use strict';
const F = () => (root.FinanzasPlus && root.FinanzasPlus._calc) || (typeof require === 'function' ? require('./finanzas-plus.js') : null);
const c$ = v => F().cents(v);
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
const START = '2027-01'; // desde aquí manda el app; antes, el historial de statements
const plain = s => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const median = a => { const b = a.slice().sort((x, y) => x - y), n = b.length; return n ? (n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2) : 0; };
const monthEnd = ym => F().dateIn(ym, 31);

/* ===================== HISTORIAL ===================== */
// Archivo: { type:'historial', cuentas:[{id,label,owner,desde,hasta}], movs:[[fecha, monto con signo, nombre, categoría, cuentaId, 'g'|'i'|'t']] }
function cleanHist(raw){
  const okD = F().validIso, cuentas = (Array.isArray(raw && raw.cuentas) ? raw.cuentas : []).filter(a => a && a.id && okD(a.desde) && okD(a.hasta) && a.desde <= a.hasta)
    .map(a => ({ id: String(a.id).slice(0, 40), label: String(a.label || a.id).slice(0, 60), owner: ['Yo', 'Esposa'].includes(a.owner) ? a.owner : 'Compartido', desde: a.desde, hasta: a.hasta }));
  const ids = new Set(cuentas.map(a => a.id)); let bad = 0;
  const movs = (Array.isArray(raw && raw.movs) ? raw.movs : []).filter(m => {
    const ok = Array.isArray(m) && okD(m[0]) && isFinite(Number(m[1])) && Number(m[1]) !== 0 && ids.has(String(m[4])) && ['g', 'i', 't'].includes(m[5]); if (!ok) bad++; return ok;
  }).map(m => [m[0], c$(m[1]), String(m[2] || 'Sin descripción').slice(0, 80), String(m[3] || 'Otro').slice(0, 50), String(m[4]), m[5]]);
  return { cuentas, movs, bad };
}
const inRange = (r, d) => d >= r.desde && d <= r.hasta;
// Cargar de nuevo un periodo lo reemplaza: nunca duplica.
function mergeHist(old, add){
  const o = old && Array.isArray(old.movs) ? old : { cuentas: [], movs: [] };
  const hit = m => add.cuentas.some(a => a.id === m[4] && inRange(a, m[0]));
  return { cuentas: o.cuentas.filter(a => !add.cuentas.some(b => b.id === a.id && b.desde <= a.desde && b.hasta >= a.hasta)).concat(add.cuentas),
    movs: o.movs.filter(m => !hit(m)).concat(add.movs).sort((a, b) => a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0) };
}
function accountsOf(h){ const m = new Map(); (h.cuentas || []).forEach(a => { if (!m.has(a.id)) m.set(a.id, { id: a.id, label: a.label, owner: a.owner, ranges: [] }); m.get(a.id).ranges.push(a); }); return [...m.values()]; }
function covers(acc, ym){ // 'full' | 'part' | ''
  let need = ym + '-01', any = false; const end = monthEnd(ym);
  acc.ranges.slice().sort((a, b) => a.desde < b.desde ? -1 : 1).forEach(r => { if (r.hasta < ym + '-01' || r.desde > end) return; any = true; if (r.desde <= need && r.hasta >= need) need = F().addDays(r.hasta, 1); });
  return need > end ? 'full' : any ? 'part' : '';
}

/* ===================== MOVIMIENTOS UNIFICADOS ===================== */
// Un mes sale del historial O del app, nunca de los dos: así no se cuenta doble.
function allTx(data, hist, today){
  const accs = accountsOf(hist), lab = new Map(accs.map(a => [a.id, a])), src = {}, tx = [];
  const months = new Set((hist.movs || []).filter(m => m[0].slice(0, 7) < START).map(m => m[0].slice(0, 7)));
  months.forEach(ym => { src[ym] = 'hist'; });
  (hist.movs || []).forEach((m, i) => { const ym = m[0].slice(0, 7); if (ym >= START) return; const a = lab.get(m[4]);
    tx.push({ id: 'h' + i, date: m[0], ym, cents: Math.abs(m[1]), back: m[5] === 'g' && m[1] > 0, kind: m[5], name: m[2], category: m[3], account: a ? a.label : '', who: a ? a.owner : 'Compartido' }); });
  const free = ym => ym && !months.has(ym), rec = r => r.month || (r.date || '').slice(0, 7);
  const add = (r, kind, x) => { const ym = rec(r); if (!free(ym) || c$(r.amount) <= 0) return; src[ym] = 'app'; tx.push(Object.assign({ id: r.id, date: r.date || ym + '-01', ym, cents: c$(r.amount), kind, name: r.name || 'Sin descripción', category: r.category || '', account: r.account || '' }, x)); };
  (data.expenses || []).forEach(e => add(e, 'g', { who: e.paidBy || 'Yo' }));
  (data.incomes || []).forEach(i => add(i, 'i', { who: i.receivedBy || i.person || 'Yo' }));
  (data.transfers || []).forEach(t => add(t, 't', { who: '', category: 'Transferencia' }));
  // Fijos y cobros recurrentes: igual que el resumen mensual del app (mensuales al confirmar; semanales por fecha).
  const cur = today.slice(0, 7), first = Object.keys(src).filter(m => src[m] === 'app').sort()[0] || cur;
  for (let ym = first; ym <= cur; ym = F().addMonths(ym, 1)){
    if (!free(ym)) continue;
    const put = (it, kind, confirm) => F().occurrences(it, ym + '-01', monthEnd(ym)).forEach(d => {
      if (confirm ? !(it.confirmations || {})[ym] : d > today) return; if (c$(it.amount) <= 0) return; src[ym] = 'app';
      tx.push({ id: it.id + d, date: d > today ? today : d, ym, cents: c$(it.amount), kind, name: it.name, category: it.category || (kind === 'g' ? 'Otro' : ''), account: '', who: it.paidBy || it.receivedBy || '', sub: it.id }); });
    (data.subscriptions || []).forEach(s => put(s, 'g', ['monthly', 'yearly'].includes(s.frequency || 'monthly')));
    (data.recurringIncomes || []).forEach(i => put(i, 'i', !!i.requiresConfirmation && ['monthly', 'yearly'].includes(i.frequency || 'monthly')));
  }
  tx.sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
  return { tx, src, accs };
}
const val = t => t.back ? -t.cents : t.cents;
function monthTable(all, today){
  const cur = today.slice(0, 7), out = {};
  Object.keys(all.src).forEach(ym => { out[ym] = { ym, src: all.src[ym], in: 0, out: 0, cats: {} }; });
  all.tx.forEach(t => { const m = out[t.ym]; if (!m) return; if (t.kind === 'i') m.in += t.cents; else if (t.kind === 'g'){ m.out += val(t); const k = t.category || 'Otro'; m.cats[k] = (m.cats[k] || 0) + val(t); } });
  const used = all.accs;
  return Object.values(out).sort((a, b) => a.ym < b.ym ? -1 : 1).map(m => { const miss = m.src === 'hist' ? used.filter(a => covers(a, m.ym) !== 'full').map(a => a.label) : [];
    return Object.assign(m, { missing: miss, complete: m.ym < cur && m.out > 0 && !miss.length }); });
}
function averages(months, today){
  const cur = today.slice(0, 7), full = months.filter(m => m.complete), some = months.filter(m => m.ym < cur && m.out > 0);
  const base = (full.length ? full : some).slice(-6), n = base.length; if (!n) return null;
  const cats = {}; base.forEach(m => Object.keys(m.cats).forEach(k => { cats[k] = (cats[k] || 0) + m.cats[k]; }));
  return { n, partial: !full.length, from: base[0].ym, to: base[n - 1].ym, in: Math.round(sum(base, m => m.in) / n), out: Math.round(sum(base, m => m.out) / n),
    cats: Object.keys(cats).map(k => ({ name: k, avg: Math.round(cats[k] / n) })).filter(x => x.avg > 0).sort((a, b) => b.avg - a.avg) };
}

/* ===================== COBROS REPETIDOS ===================== */
const GROUPS = [['video', 'video', 'netflix|disney|disneyplus|hulu|hbo|hbomax|max com|prime video|paramount|peacock|apple tv|youtube tv|youtube premium|youtubepremium|vix|crunchyroll'],
  ['música', 'música', 'spotify|apple music|youtube music|amazon music|pandora|tidal|deezer'],
  ['nube', 'espacio en la nube', 'icloud|google one|dropbox|onedrive|microsoft 365'],
  ['IA', 'inteligencia artificial', 'openai|chatgpt|anthropic|claude|gemini|perplexity|midjourney|grok'],
  ['juegos', 'juegos', 'xbox|playstation|nintendo|roblox|steam']].map(g => ({ id: g[0], label: g[1], re: new RegExp(' (' + g[2] + ') ') }));
const RE_SUB = new RegExp(' (netflix|disney|disneyplus|hulu|hbo|hbomax|max com|prime|paramount|peacock|youtube|youtubepremium|vix|crunchyroll|spotify|pandora|tidal|icloud|apple com bill|google one|google play|dropbox|onedrive|microsoft|adobe|canva|openai|chatgpt|anthropic|claude|gemini|perplexity|midjourney|grok|xbox|playstation|nintendo|roblox|audible|kindle|duolingo|instant ink|membership|membresia|subscription|suscripcion|gym|gimnasio|planet fitness|tradingview|patreon|onlyfans|linkedin|norton|mcafee|vpn) ');
const RE_FEE = / (overdraft|sobregiro|nsf|insufficient funds|fondos insuficientes|late fee|cargo por (mora|atraso|tardanza|intereses|servicio|mantenimiento)|interest charge|interest charged|finance charge|cash advance fee|foreign transaction fee|atm fee|cargo atm|maintenance fee|service fee|service charge|annual fee|cuota anual|returned payment) /;
const RE_VARY = /comida|gasolina|supermercado|restaurante|fastfood/;
const PER = [['weekly', 7, 6, 8, 5, 'Cada semana', 52 / 12], ['biweekly', 14, 13, 16, 4, 'Cada 2 semanas', 26 / 12], ['monthly', 30, 26, 35, 3, 'Cada mes', 1], ['quarterly', 91, 84, 98, 3, 'Cada 3 meses', 1 / 3], ['yearly', 365, 350, 380, 2, 'Cada año', 1 / 12]]
  .map(p => ({ id: p[0], days: p[1], lo: p[2], hi: p[3], min: p[4], label: p[5], f: p[6] }));
const perOf = id => PER.find(p => p.id === id) || PER[2];
function cadence(dates){
  const d = [...new Set(dates)].sort(), gaps = d.slice(1).map((x, i) => F().diffDays(d[i], x)); if (!gaps.length) return null;
  const m = median(gaps), p = PER.find(q => m >= q.lo && m <= q.hi); if (!p || d.length < p.min) return null;
  const k = p.id === 'weekly' ? 1 : p.id === 'biweekly' ? 2 : p.id === 'monthly' ? 6 : 12;
  return gaps.filter(g => Math.abs(g - p.days) <= k + (p.id === 'monthly' ? 0 : 1)).length >= gaps.length * 0.7 ? p : null;
}
const pad = s => ' ' + plain(s) + ' ';
const isSub = s => RE_SUB.test(pad(s));
function recurring(tx, today){
  const g = tx.filter(t => t.kind === 'g' && !t.back && !t.sub), by = new Map(), lastSeen = g.reduce((m, t) => t.date > m ? t.date : m, ''), out = [];
  g.forEach(t => { const k = F().merchantKey(t.name); if (!k) return; if (!by.has(k)) by.set(k, []); by.get(k).push(t); });
  by.forEach((list, key) => {
    if (RE_FEE.test(pad(list[0].name))) return;
    let cl = []; list.slice().sort((a, b) => a.cents - b.cents).forEach(t => { const c = cl[cl.length - 1]; if (c && t.cents <= c.base * 1.12 + 1){ c.tx.push(t); } else cl.push({ base: t.cents, tx: [t] }); });
    cl.forEach(c => { c.tx.sort((a, b) => a.date < b.date ? -1 : 1); c.a = c.tx[0].date; c.b = c.tx[c.tx.length - 1].date; });
    // Cambio de precio: un grupo termina donde empieza otro de monto cercano.
    cl.sort((a, b) => a.a < b.a ? -1 : 1);
    for (let i = 0; i < cl.length - 1; i++){ const x = cl[i], y = cl[i + 1], r = y.base / x.base; if (y.a > x.b && F().diffDays(x.b, y.a) <= 45 && r < 1.6 && r > 0.6){ x.tx = x.tx.concat(y.tx); x.b = y.b; x.base = y.base; cl.splice(i + 1, 1); i--; } }
    // Monto que cambia cada vez (luz, agua): se mira el comercio completo.
    if (cl.length > 1 && !cl.some(c => cadence(c.tx.map(t => t.date)))){ const w = list.slice().sort((a, b) => a.date < b.date ? -1 : 1); if (cadence(w.map(t => t.date))) cl = [{ tx: w, vary: Math.round(median(w.slice(-6).map(t => t.cents))) }]; }
    cl.forEach(c => {
      const last = c.tx[c.tx.length - 1], known = isSub(last.name); if (RE_VARY.test(plain(last.category)) && !known) return;
      const p = cadence(c.tx.map(t => t.date)); if (!p) return;
      const first = c.tx[0];
      out.push({ key: key + (cl.length > 1 ? ' ' + Math.round(last.cents / 100) : ''), name: last.name, category: last.category, per: p, vary: !!c.vary, amount: c.vary || last.cents, month: Math.round((c.vary || last.cents) * p.f), n: c.tx.length, total: sum(c.tx, t => t.cents), first: first.date, last: last.date,
        was: !c.vary && Math.abs(last.cents - first.cents) > Math.max(50, first.cents * 0.03) ? first.cents : null, active: F().diffDays(last.date, lastSeen) <= p.days * 1.5 + 3, sub: known, who: last.who, dates: c.tx.map(t => t.date) });
    });
  });
  return out.sort((a, b) => b.month - a.month);
}
function matchSub(r, subs){
  const w = s => plain(s).split(' ').filter(x => x.length > 3), rw = w(r.name);
  return subs.find(s => { const a = c$(s.amount), near = Math.abs(a * F().monthly({ amount: 1, frequency: s.frequency }) / 100 - r.month) <= Math.max(100, r.month * 0.35); return near && w(s.name + ' ' + (s.alias || '')).some(x => rw.includes(x)); }) || null;
}
// Todo lo que se paga repetido: los pagos fijos del app + lo que aparece en los movimientos y no está anotado.
function commitments(data, tx, today){
  const cur = today.slice(0, 7), subs = (data.subscriptions || []).filter(s => c$(s.amount) > 0 && !(s.activeUntil && s.activeUntil < cur) && !(s.activeFrom && s.activeFrom > cur)), debts = data.debts || [], dec = data.radiografia || {};
  const rec = recurring(tx, today), taken = new Map(), items = [];
  rec.slice().sort((a, b) => b.active - a.active).forEach(r => { const s = matchSub(r, r.active ? subs.filter(x => !taken.has(x.id)) : subs); if (s){ if (r.active) taken.set(s.id, r); r.inApp = s.id; } });
  subs.forEach(s => { const debt = debts.find(d => d.linkedSubId === s.id), r = taken.get(s.id), p = perOf(s.frequency || 'monthly');
    items.push({ id: 's:' + s.id, name: s.name, category: s.category || 'Otro', per: p, amount: c$(s.amount), month: F().monthly(s), next: F().occurrences(s, today, F().addDays(today, 400)).find(d => !(['monthly', 'yearly'].includes(p.id) && (s.confirmations || {})[d.slice(0, 7)])) || null, who: s.paidBy || (debt && debt.owner) || 'Compartido', app: true, debt: !!debt, sub: isSub(s.name + ' ' + (s.alias || '')) || /entretenimiento|suscrip/.test(plain(s.category)), real: r || null, was: r ? r.was : null }); });
  debts.filter(d => c$(d.balance) > 0 && c$(d.minimum) > 0 && !subs.some(s => s.id === d.linkedSubId)).forEach(d => items.push({ id: 'd:' + d.id, name: d.name, category: 'Deudas', per: PER[2], amount: c$(d.minimum), month: c$(d.minimum), next: F().nextDue(d, today, null), who: d.owner || 'Compartido', app: true, debt: true }));
  rec.filter(r => r.active && !r.inApp).forEach(r => items.push({ id: 'm:' + r.key, name: r.name, category: r.category || 'Otro', per: r.per, amount: r.amount, month: r.month, next: null, who: r.who, app: false, debt: false, sub: r.sub, real: r, was: r.was }));
  items.forEach(i => { const d = i.debt ? null : dec[i.id]; i.dec = d && d.d || ''; i.to = d && d.to != null ? d.to : null; i.at = d && d.at || '';
    i.save = i.dec === 'cancelar' ? i.month : i.dec === 'bajar' && i.to != null ? Math.max(0, i.month - i.to) : 0;
    i.again = i.dec === 'cancelar' && i.real && i.real.last > i.at ? i.real.last : null; });
  const shown = items.filter(i => i.dec !== 'no');
  return { items: shown.sort((a, b) => b.month - a.month), hidden: items.filter(i => i.dec === 'no'), stopped: rec.filter(r => !r.active && !r.inApp), month: sum(shown, i => i.month), save: sum(shown, i => i.save) };
}
function findings(items, tx, today){
  const groups = GROUPS.map(g => { const l = items.filter(i => i.dec !== 'cancelar' && g.re.test(pad(i.name))); return { label: g.label, list: l, month: sum(l, i => i.month) }; }).filter(g => g.list.length > 1);
  const ref = tx.reduce((m, t) => t.date > m && t.date <= today ? t.date : m, ''), since = ref ? F().addDays(ref, -365) : '', year = tx.filter(t => t.kind === 'g' && t.date > since);
  const fees = year.filter(t => RE_FEE.test(pad(t.name)));
  const small = new Map(); year.filter(t => !t.sub && !t.back && t.cents <= 3000 && !RE_FEE.test(pad(t.name)) && !isSub(t.name)).forEach(t => { const k = F().merchantKey(t.name); if (!small.has(k)) small.set(k, { name: t.name, n: 0, total: 0, months: new Set() }); const s = small.get(k); s.n++; s.total += t.cents; s.months.add(t.ym); });
  const habits = [...small.values()].map(s => ({ name: s.name, n: s.n, total: s.total, perMonth: s.n / s.months.size, month: Math.round(s.total / s.months.size) })).filter(s => s.n >= 8 && s.perMonth >= 4).sort((a, b) => b.month - a.month).slice(0, 8);
  return { groups, fees: { n: fees.length, total: sum(fees, val), list: fees }, habits, hikes: items.filter(i => i.was && i.real && i.real.amount > i.was) };
}

/* ===================== DEUDA ===================== */
// Consolidar: un préstamo nuevo contra seguir pagando lo mismo de hoy.
function consolidate(debts, apr, n, fee, startYm){
  const bal = sum(debts, d => c$(d.balance)), P = Math.round(bal * (1 + fee / 100)), r = apr / 1200;
  if (!bal || !(n > 0) || !(apr >= 0)) return null;
  const pay = r ? Math.ceil(P * r / (1 - Math.pow(1 + r, -n))) : Math.ceil(P / n), cost = Math.max(0, pay * n - bal), now = F().simulate(debts, 'avalanche', 0, startYm), mins = sum(debts, d => c$(d.minimum));
  return { bal, P, pay, n, cost, mins, now: now.never ? null : now.interest, nowMonths: now.never ? null : now.months };
}
const debtOk = d => c$(d.balance) > 0 && d.apr !== '' && d.apr != null && isFinite(Number(d.apr)) && c$(d.minimum) > 0;
function debtBoost(data, today, save){
  const s = data.planSettings || {}, L = (data.debts || []).filter(debtOk); if (!L.length) return null;
  const extra = s.splitMode === 'fixed' ? c$(s.fixedYo) + c$(s.fixedEsposa) : Math.max(0, c$(s.extra)), st = F().planStart(L, data, today), a = F().simulate(L, 'avalanche', extra, st), b = save ? F().simulate(L, 'avalanche', extra + save, st) : null;
  return { base: a, boost: b, extra };
}
const calc = { cleanHist, mergeHist, accountsOf, covers, allTx, monthTable, averages, cadence, recurring, commitments, findings, consolidate, debtBoost };
if (typeof module !== 'undefined' && module.exports) module.exports = calc;
if (typeof document === 'undefined') return;

/* ===================== PANTALLA ===================== */
const HK = 'presupuesto-historial-local';
let H = { cuentas: [], movs: [] };
try { const h = JSON.parse(localStorage.getItem(HK)); if (h && Array.isArray(h.movs)) H = h; } catch (e) {}
const ui = { tab: 'resumen', msg: '', edit: null, year: '', q: '', ym: '', lim: 40, open: {}, con: null, sel: null };
const D = () => root.PF.data, today = () => F().isoOf(new Date());
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = c => (c < 0 ? '-' : '') + '$' + (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MO = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const dl = d => Number(d.slice(8)) + ' ' + MO[Number(d.slice(5, 7)) - 1] + (d.slice(0, 4) === today().slice(0, 4) ? '' : ' ' + d.slice(0, 4));
const ml = ym => MO[Number(ym.slice(5)) - 1] + ' ' + ym.slice(0, 4);
const nameOf = p => { const n = (D().planSettings || {}).names || {}; return p === 'Yo' ? n.yo || 'Yo' : p === 'Esposa' ? n.esposa || 'Esposa' : p || ''; };
const card = (h, b) => `<div class="fp-card">${h ? `<h3>${h}</h3>` : ''}${b}</div>`;
const hero = (l, b, s, bad) => `<div class="fp-hero"><p class="fp-lab">${l}</p><p class="fp-big ${bad ? 'bad' : ''}">${b}</p><p class="fp-sub">${s}</p></div>`;
const row = (a, small, b, cls) => `<div class="fp-row"><div>${a}${small ? `<small>${small}</small>` : ''}</div><b class="${cls || ''}">${b}</b></div>`;
const btn = (act, t, cls, x) => `<button type="button" class="fp-btn ${cls || ''}" data-ract="${act}"${x || ''}>${t}</button>`;
const det = (k, t, b) => `<details class="fp-det" data-rdet="${esc(k)}"${ui.open[k] ? ' open' : ''}><summary>${t}</summary><div>${b}</div></details>`;
const f = (l, h, w) => `<label class="fp-f ${w ? 'w' : ''}"><span>${l}</span>${h}</label>`;
const opts = (l, v) => l.map(o => `<option value="${esc(o[0])}"${o[0] === v ? ' selected' : ''}>${esc(o[1])}</option>`).join('');
const note = (t, bad) => `<p class="fp-note ${bad ? 'bad' : ''}">${t}</p>`;
const KINDS = [['ahorro', 'Ahorros'], ['efectivo', 'Efectivo'], ['inversion', 'Inversiones'], ['retiro', '401(k) y retiro'], ['vehiculo', 'Vehículo'], ['propiedad', 'Casa o propiedad'], ['otro', 'Otro']];
const kindName = k => (KINDS.find(x => x[0] === k) || KINDS[6])[1];
const CSS = `#radiografia{--fp-r:16px;font-family:var(--body);color:var(--ink);max-width:900px;margin:0 auto}#radiografia *{box-sizing:border-box}
#radiografia .fp-tabs{grid-template-columns:repeat(5,minmax(0,1fr))}#radiografia .fp-tabs button{font-size:13.5px;padding:0 2px}#radiografia .fp-bad{color:var(--rust)}
.rx-bar{height:8px;border-radius:4px;background:var(--surface-2);margin-top:6px;overflow:hidden}.rx-bar i{display:block;height:100%;background:var(--gold);border-radius:4px}
.rx-it{padding:12px 0;border-top:1px solid var(--line)}.rx-it:first-of-type{border-top:0}.rx-it .top{display:flex;justify-content:space-between;gap:10px;font-weight:650;font-size:15px}.rx-it .top span:first-child{min-width:0;overflow-wrap:anywhere}.rx-it small{display:block;color:var(--muted);font-size:13px;margin-top:2px}
.rx-dec{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-top:8px}.rx-dec button{border:1px solid var(--line);background:none;color:var(--ink);border-radius:10px;min-height:44px;font:600 13.5px var(--body);cursor:pointer}.rx-dec button[aria-pressed=true]{border-color:var(--gold);box-shadow:inset 0 0 0 1px var(--gold);color:var(--gold)}
.rx-to{display:flex;gap:8px;margin-top:8px}.rx-to input{flex:1;min-width:0;padding:0 10px}
.rx-cov{width:100%;border-collapse:collapse;font-size:12px;table-layout:fixed}.rx-cov th{font-weight:600;color:var(--muted);padding:4px 0;text-align:center}.rx-cov td{text-align:center;padding:3px 0}.rx-cov i{display:inline-block;width:14px;height:14px;border-radius:4px;border:1px solid var(--line)}.rx-cov i.full{background:var(--gold);border-color:var(--gold)}.rx-cov i.part{background:linear-gradient(90deg,var(--gold) 50%,transparent 50%);border-color:var(--gold)}
#radiografia input[type=search]{width:100%;min-height:46px;border-radius:12px;border:1px solid var(--line);background:var(--paper);color:var(--ink);font:500 16px var(--body);padding:0 12px}
body:has(#radiografiaView[style*="block"]) :is(#weeklyControlCard,.month-nav,.balance-label,#balanceAmount){display:none!important}
.rx-it .fp-btns{gap:6px;margin-top:6px}.rx-it .fp-btns .fp-btn{flex:1 1 0;padding:0 6px;font-size:13px;font-weight:600}
#btnGoToRx{display:block;width:100%;text-align:left;margin:0 0 16px;padding:14px 16px;border:1px solid var(--gold);border-radius:16px;background:var(--surface);color:var(--ink);cursor:pointer;font-family:var(--body)}#btnGoToRx b{display:block;font:650 18px var(--display)}#btnGoToRx span{font-size:14px;color:var(--muted)}`;

let memo = null;
function model(){
  const t = today(), all = allTx(D(), H, t), months = monthTable(all, t), com = commitments(D(), all.tx, t);
  return (memo = { t, all, months, avg: averages(months, t), com, find: findings(com.items, all.tx, t) });
}
function wealth(){
  const d = D(), b = ((d.planSettings || {}).balances) || {}, cash = ['Yo', 'Esposa', 'Compartido'].filter(p => b[p] != null && b[p] !== '').map(p => ({ who: p, cents: c$(b[p]) }));
  const list = d.patrimonio || [], bank = sum(cash, x => x.cents), liquid = bank + sum(list.filter(x => ['ahorro', 'efectivo'].includes(x.kind)), x => c$(x.amount)), assets = bank + sum(list, x => c$(x.amount)), debt = sum(d.debts || [], x => Math.max(0, c$(x.balance)));
  return { cash, date: b.date, list, liquid, assets, debt, net: assets - debt };
}

function vResumen(m){
  const w = wealth(), d = D(), a = m.avg, steps = [
    [H.movs.length > 0, 'Cargar el historial de 2026', 'Mándale los statements a Claude y sube aquí el archivo que te devuelva.', 'load', 'Subir historial'],
    [w.assets > 0, 'Anotar lo que tienen', 'Cuentas, ahorros, inversiones y propiedades.', 'tab:tengo', 'Anotar'],
    [(d.debts || []).length > 0, 'Anotar las deudas', 'Balance, interés y pago mínimo.', 'plan', 'Ir a deudas'],
    [m.com.items.some(i => i.dec), 'Decidir qué se queda', 'Marca cada pago: mantener, bajar o cancelar.', 'tab:mejorar', 'Revisar pagos']];
  let o = '';
  if (a){ const left = a.in - a.out; o += card('', hero(left >= 0 ? 'Les sobra al mes' : 'Les falta al mes', money(Math.abs(left)), `Promedio de ${a.n} ${a.n === 1 ? 'mes' : 'meses'} (${ml(a.from)}${a.n > 1 ? ' a ' + ml(a.to) : ''}): entran <b>${money(a.in)}</b> y salen <b>${money(a.out)}</b>.`, left < 0)
      + (a.partial ? note('Todavía no hay un mes con todas las cuentas completas. Este promedio va a cambiar.', true) : '')); }
  if (steps.some(s => !s[0])) o += card('Para completar la radiografía', `<ol class="fp-steps">${steps.map((s, i) => `<li class="${s[0] ? 'ok' : ''}"><i>${s[0] ? '✓' : i + 1}</i><div><b>${s[1]}</b>${s[0] ? '' : `<small>${s[2]}</small>${btn(s[3], s[4], 'sec', ' style="margin-top:8px"')}`}</div></li>`).join('')}</ol>`);
  o += card('La foto de hoy', row('Lo que tienen', w.date ? 'Saldo de banco al ' + dl(w.date) : 'Todavía sin saldo de banco', money(w.assets)) + row('Lo que deben', `${(d.debts || []).filter(x => c$(x.balance) > 0).length} deudas`, money(w.debt)) + row('Pagos que se repiten', `${m.com.items.length} pagos, al mes`, money(m.com.month)) + row('Ahorro ya decidido', 'Al mes, por lo que marcaste bajar o cancelar', money(m.com.save)));
  if (a){ const top = a.cats.slice(0, ui.open.cats ? 99 : 7), mx = top[0] ? top[0].avg : 1;
    o += card('A dónde se va', top.map(c => `<div class="fp-row" style="display:block"><div style="display:flex;justify-content:space-between;gap:10px"><span>${esc(c.name)}</span><b>${money(c.avg)}</b></div><div class="rx-bar"><i style="width:${Math.max(2, c.avg / mx * 100).toFixed(1)}%"></i></div></div>`).join('') + (a.cats.length > 7 ? `<div class="fp-btns">${btn('cats', ui.open.cats ? 'Ver menos' : 'Ver todas', 'lite')}</div>` : '')); }
  const b = debtBoost(d, m.t, m.com.save);
  if (b){ const x = b.base, y = b.boost; o += card('Deudas', (x.never ? note('Con los pagos de hoy la deuda no baja. Hay que pagar más al mes o conseguir un interés más bajo.', true) : row('Terminan de pagar', 'Interés más alto primero', ml(x.endYm)) + row('Intereses que faltan', '', money(x.interest)))
      + (y && !y.never ? note(x.never ? `Con los ${money(m.com.save)} que decidieron ahorrar, terminan en <b>${ml(y.endYm)}</b>.` : `Si ponen ahí los <b>${money(m.com.save)}</b> que decidieron ahorrar, terminan en <b>${ml(y.endYm)}</b> y se ahorran <b>${money(x.interest - y.interest)}</b> en intereses.`) : '') + `<div class="fp-btns">${btn('plan', 'Ver el plan de deudas', 'sec')}</div>`); }
  return o;
}
function vTengo(){
  const w = wealth(), e = ui.edit;
  if (e){ const x = w.list.find(z => z.id === e) || {};
    return card(e === 'new' ? 'Añadir algo que tienen' : 'Editar', `<form data-rform="asset"><div class="fp-grid">${f('Nombre', `<input type="text" name="name" maxlength="60" required value="${esc(x.name || '')}" placeholder="Ej. Ahorros de emergencia">`, 1)}
      ${f('Tipo', `<select name="kind">${opts(KINDS, x.kind || 'ahorro')}</select>`)}${f('De quién', `<select name="owner">${opts([['Yo', nameOf('Yo')], ['Esposa', nameOf('Esposa')], ['Compartido', 'Compartido']], x.owner || 'Compartido')}</select>`)}
      ${f('Cuánto vale hoy', `<input type="number" inputmode="decimal" step="0.01" min="0" name="amount" required value="${x.amount != null ? esc(x.amount) : ''}" placeholder="0.00">`)}${f('Al día', `<input type="date" name="date" required max="${today()}" value="${today()}">`)}</div>
      <div class="fp-btns"><button class="fp-btn">Guardar</button>${btn('cancel', 'Cancelar', 'lite')}${e !== 'new' ? btn('delasset', 'Eliminar', 'lite') : ''}</div></form>`); }
  const snap = D().patrimonioHist || {}, prev = Object.keys(snap).filter(k => k < today().slice(0, 7) && snap[k]).sort().pop();
  return card('', hero('Lo que tienen menos lo que deben', money(w.net), `Tienen <b>${money(w.assets)}</b> y deben <b>${money(w.debt)}</b>.${prev ? ` En ${ml(prev)} era ${money(c$(snap[prev].n))}.` : ''}`, w.net < 0) + (w.assets ? note(`Disponible ya, en banco, ahorros y efectivo: <b>${money(w.liquid)}</b>${memo.avg && memo.avg.out ? `. Cubre <b>${(w.liquid / memo.avg.out).toFixed(1)} meses</b> de sus gastos.` : '.'}`) : ''))
    + card('Cuentas de banco', (w.cash.map(x => row(x.who === 'Yo' ? 'Tu cuenta' : x.who === 'Esposa' ? 'Cuenta de ' + esc(nameOf('Esposa')) : 'Cuenta compartida', w.date ? 'Al ' + dl(w.date) : '', money(x.cents))).join('') || '<p class="fp-sub">Todavía no hay saldos.</p>') + `<div class="fp-btns">${btn('saldo', 'Actualizar saldos', 'sec')}</div>`)
    + card('Todo lo demás', w.list.slice().sort((a, b) => c$(b.amount) - c$(a.amount)).map(x => `<div class="fp-row"><div>${esc(x.name)}<small>${kindName(x.kind)} · ${esc(nameOf(x.owner))} · al ${dl(x.date)}</small>${btn('asset', 'Editar', 'lite', ` data-id="${esc(x.id)}" style="min-height:44px;margin-top:6px"`)}</div><b>${money(c$(x.amount))}</b></div>`).join('') + (w.list.length ? '' : '<p class="fp-sub">Ahorros, 401(k), inversiones, carros o la casa.</p>') + `<div class="fp-btns">${btn('newasset', 'Añadir')}</div>`);
}
function vPagos(m){
  const L = m.com.items, inc = m.avg ? m.avg.in : 0; if (!L.length) return card('Pagos que se repiten', '<p class="fp-sub">Aquí sale cada pago fijo, cada cuánto se cobra y cuánto suma al año. Añade tus pagos fijos o sube el historial.</p>' + `<div class="fp-btns">${btn('rec', 'Añadir pagos fijos', 'sec')}${btn('load', 'Subir historial', 'sec')}</div>`);
  let o = card('', hero('Pagos que se repiten, al mes', money(m.com.month), `Son <b>${money(m.com.month * 12)}</b> al año${inc ? ` y se llevan el <b>${Math.round(m.com.month / inc * 100)}%</b> de lo que entra` : ''}.`));
  PER.forEach(p => { const l = L.filter(i => i.per.id === p.id); if (!l.length) return;
    o += card(p.label, l.map(i => row(esc(i.name), [i.next ? 'Próximo: ' + dl(i.next) : i.real ? 'Último: ' + dl(i.real.last) : '', esc(nameOf(i.who)), i.real && i.real.vary && !i.app ? 'monto típico, varía' : '', i.app ? '' : 'visto en los movimientos', p.id === 'monthly' ? money(i.month * 12) + ' al año' : money(i.month) + ' al mes'].filter(Boolean).join(' · '), money(i.amount))).join('')); });
  if (m.com.stopped.length) o += card('', det('stop', `Ya no se cobran (${m.com.stopped.length})`, m.com.stopped.map(r => row(esc(r.name), r.per.label + ' · último: ' + dl(r.last), money(r.amount))).join('')));
  return o;
}
function decide(i){
  const b = (v, t) => `<button type="button" data-rdec="${v}" data-id="${esc(i.id)}" aria-pressed="${i.dec === v}">${t}</button>`, yr = i.real && i.real.total;
  const real = i.app && i.real && !i.real.vary && Math.abs(i.real.amount - i.amount) > 50 ? `En el app dice ${money(i.amount)}; el banco cobró ${money(i.real.amount)}` : '';
  return `<div class="rx-it"><div class="top"><span>${esc(i.name)}</span><span>${money(i.amount)}</span></div><small>${i.per.label} · ${money(i.month * 12)} al año${yr ? ` · ${i.real.n} cobros vistos` : ''}</small>
    ${i.was && i.real && i.real.amount > i.was ? `<small class="fp-bad">Subió de ${money(i.was)} a ${money(i.real.amount)}</small>` : ''}${real ? `<small class="fp-bad">${real}</small>` : ''}${i.again ? `<small class="fp-bad">Lo marcaste cancelar y volvió a cobrar el ${dl(i.again)}</small>` : ''}
    <div class="rx-dec" role="group" aria-label="Decisión: ${esc(i.name)}">${b('mantener', 'Mantener')}${b('bajar', 'Bajar')}${b('cancelar', 'Cancelar')}</div>
    ${i.dec === 'bajar' ? `<form class="rx-to" data-rform="to" data-id="${esc(i.id)}"><input type="number" inputmode="decimal" step="0.01" min="0" name="to" required aria-label="Meta al mes para ${esc(i.name)}" placeholder="Meta al mes" value="${i.to != null ? i.to / 100 : ''}"><button class="fp-btn sec">Guardar</button></form>` : ''}
    ${i.app ? '' : `<div class="fp-btns">${i.per.id === 'quarterly' ? '' : btn('fix', 'Añadir a pagos fijos', 'lite', ` data-id="${esc(i.id)}"`)}${btn('nofix', 'No es un pago fijo', 'lite', ` data-id="${esc(i.id)}"`)}</div>`}</div>`;
}
function vMejorar(m){
  const L = m.com.items.filter(i => !i.debt), subs = L.filter(i => i.sub), un = L.filter(i => !i.sub && !i.app), rest = L.filter(i => !i.sub && i.app), F1 = m.find, pend = L.filter(i => !i.dec).length;
  let o = card('', hero('Ahorro ya decidido, al mes', money(m.com.save), m.com.save ? `Son <b>${money(m.com.save * 12)}</b> al año.${pend ? ` Faltan ${pend} pagos por decidir.` : ''} Cancelar aquí es solo la decisión: el servicio se cancela con la compañía.` : 'Marca cada pago abajo. El app suma lo que se ahorran.'));
  if (F1.groups.length) o += card('Pagan por lo mismo más de una vez', F1.groups.map(g => row(`${g.list.length} de ${g.label}`, esc(g.list.map(i => i.name).join(', ')), money(g.month) + '/mes')).join('') + '<p class="fp-sub" style="margin-top:8px">Pueden dejar uno y rotarlo cada mes o dos.</p>');
  if (F1.fees.n) o += card('Cargos que no les dan nada', row('Multas, intereses y cuotas', `${F1.fees.n} cargos en los últimos 12 meses`, money(F1.fees.total), 'fp-bad') + det('fees', 'Ver cargos', F1.fees.list.map(t => row(esc(t.name), dl(t.date) + (t.account ? ' · ' + esc(t.account) : ''), money(val(t)))).join('')));
  if (subs.length) o += card(`Suscripciones (${money(sum(subs, i => i.month))}/mes)`, subs.map(decide).join(''));
  if (un.length) o += card('Se cobran solos y no están anotados', un.map(decide).join(''));
  if (rest.length) o += card('Otros pagos fijos', det('rest', `Revisar ${rest.length} pagos`, rest.map(decide).join('')));
  if (F1.habits.length) o += card('Compras pequeñas que se repiten', F1.habits.map(h => row(esc(h.name), `${Math.round(h.perMonth)} veces al mes`, money(h.month) + '/mes')).join(''));
  const ds = (D().debts || []).filter(debtOk);
  if (ds.length){ const c = ui.con || {}, sel = ui.sel || ds.map(d => d.id), pick = ds.filter(d => sel.includes(d.id)), r = ui.con ? consolidate(pick, Number(c.apr), Number(c.n), Number(c.fee || 0), F().planStart(pick, D(), m.t)) : null;
    o += card('¿Conviene consolidar?', `<p class="fp-sub">Compara un préstamo nuevo con seguir pagando lo mismo de hoy.</p><form data-rform="con">${ds.map(d => `<label class="fp-check"><input type="checkbox" name="d" value="${esc(d.id)}" ${sel.includes(d.id) ? 'checked' : ''}>${esc(d.name)} · ${money(c$(d.balance))} al ${esc(d.apr)}%</label>`).join('')}
      <div class="fp-grid" style="margin-top:8px">${f('Interés nuevo (APR %)', `<input type="number" inputmode="decimal" step="0.01" min="0" name="apr" required value="${esc(c.apr || '')}">`)}${f('Plazo en meses', `<input type="number" inputmode="numeric" min="1" max="480" step="1" name="n" required value="${esc(c.n || '')}">`)}${f('Cargo por abrirlo (%), si hay', `<input type="number" inputmode="decimal" step="0.01" min="0" name="fee" value="${esc(c.fee || '')}" placeholder="0">`, 1)}</div><div class="fp-btns"><button class="fp-btn">Comparar</button></div></form>
      ${ui.con && !r ? note('Marca al menos una deuda.', true) : ''}${r ? `<div style="margin-top:12px">${row('Pago al mes', `Hoy: ${money(r.mins)}`, money(r.pay))}${row('Intereses y cargo en total', r.now == null ? 'Hoy: nunca terminan' : 'Hoy: ' + money(r.now), money(r.cost))}${row('Tiempo', r.nowMonths == null ? '' : `Hoy: ${r.nowMonths} meses`, r.n + ' meses')}</div>` +
        note(r.now == null ? 'Conviene revisarlo: con el pago de hoy la deuda no baja.' : r.cost < r.now ? `Se ahorran <b>${money(r.now - r.cost)}</b> en total${r.pay > r.mins ? `, pero el pago sube ${money(r.pay - r.mins)} al mes` : ''}.` : r.pay < r.mins ? `El pago baja, pero al final pagan <b>${money(r.cost - r.now)}</b> más.` : `No conviene: pagan <b>${money(r.cost - r.now)}</b> más.`, r.now != null && r.cost >= r.now) : ''}`); }
  if (m.com.hidden.length) o += card('', det('hid', `Marcados como no fijos (${m.com.hidden.length})`, m.com.hidden.map(i => `<div class="fp-row"><div>${esc(i.name)}</div>${btn('undo', 'Devolver', 'lite', ` data-id="${esc(i.id)}"`)}</div>`).join('')));
  return L.length || F1.fees.n || ds.length ? o : card('Mejorar', '<p class="fp-sub">Cuando subas el historial, aquí salen las suscripciones, los cargos repetidos, las multas y lo que más conviene bajar.</p>' + `<div class="fp-btns">${btn('load', 'Subir historial')}</div>`);
}
function vHist(m){
  const yrs = [...new Set(m.months.map(x => x.ym.slice(0, 4)))].sort(), y = yrs.includes(ui.year) ? ui.year : yrs[yrs.length - 1], ms = m.months.filter(x => x.ym.slice(0, 4) === y);
  let o = card('Statements', (H.movs.length ? `<p class="fp-sub"><b>${H.movs.length.toLocaleString('en-US')}</b> movimientos guardados. Están solo en este teléfono.</p>` : '<p class="fp-sub">Sube el archivo de historial que Claude prepara con tus statements. Se queda solo en este teléfono.</p>') + (ui.msg ? note(esc(ui.msg)) : '') + coverage(m, y) + `<div class="fp-btns">${btn('load', 'Subir historial')}${H.movs.length ? btn('clear', 'Borrar historial', 'lite') : ''}</div>`);
  if (!ms.length) return o;
  if (yrs.length > 1) o += `<div class="fp-tabs" style="grid-template-columns:repeat(${yrs.length},1fr)">${yrs.map(v => `<button type="button" data-ryear="${v}" aria-selected="${v === y}">${v}</button>`).join('')}</div>`;
  o += card('Mes por mes', ms.slice().reverse().map(x => { const n = x.in - x.out; return row(ml(x.ym), `Entró ${money(x.in)} · salió ${money(x.out)}${x.missing.length ? ' · faltan cuentas' : ''}`, money(n), n < 0 ? 'fp-bad' : ''); }).join('') + row('Total ' + y, `Entró ${money(sum(ms, x => x.in))} · salió ${money(sum(ms, x => x.out))}`, money(sum(ms, x => x.in - x.out))));
  return o + card('Movimientos', `<div class="fp-grid">${f('Buscar', `<input type="search" data-rq value="${esc(ui.q)}" placeholder="Comercio, categoría o cuenta">`, 1)}${f('Mes', `<select data-rym>${opts([['', 'Todo ' + y]].concat(ms.slice().reverse().map(x => [x.ym, ml(x.ym)])), ui.ym)}</select>`, 1)}</div><div data-rlist>${movs(m, y)}</div>`);
}
function movs(m, y){
  const q = plain(ui.q), l = m.all.tx.filter(t => (ui.ym && ui.ym.slice(0, 4) === y ? t.ym === ui.ym : t.ym.slice(0, 4) === y) && (!q || plain(t.name + ' ' + t.category + ' ' + t.account).includes(q))), g = sum(l.filter(t => t.kind === 'g'), val), i = sum(l.filter(t => t.kind === 'i'), t => t.cents);
  return `<p class="fp-sub" style="margin:12px 0 4px"><b>${l.length.toLocaleString('en-US')}</b> movimientos · gastos ${money(g)} · ingresos ${money(i)}</p>` + l.slice(0, ui.lim).map(t => row(esc(t.name), `${dl(t.date)} · ${t.kind === 't' ? 'Transferencia, no es gasto' : t.kind === 'i' ? 'Ingreso' : esc(t.category || 'Otro')}${t.back ? ' · reembolso' : ''}${t.account ? ' · ' + esc(t.account) : ''}`, (t.kind === 'i' || t.back ? '+' : '') + money(t.cents))).join('') + (l.length > ui.lim ? `<div class="fp-btns">${btn('more', 'Ver más', 'lite')}</div>` : '');
}
function coverage(m, y){
  if (!m.all.accs.length || y >= START.slice(0, 4)) return '';
  return `<table class="rx-cov" style="margin-top:12px"><tbody>${m.all.accs.map(a => `<tr><th colspan="12" style="text-align:left">${esc(a.label)}</th></tr><tr>${MO.map((_, i) => { const c = covers(a, y + '-' + String(i + 1).padStart(2, '0')); return `<td><i class="${c}" title="${MO[i]}: ${c === 'full' ? 'completo' : c ? 'parcial' : 'falta'}"></i></td>`; }).join('')}</tr>`).join('')}<tr>${MO.map(x => `<th>${x}</th>`).join('')}</tr></tbody></table><p class="fp-sub">Lleno: mes completo. Vacío: falta ese statement.</p>`;
}

const TABS = [['resumen', 'Resumen'], ['tengo', 'Tengo'], ['pagos', 'Pagos'], ['mejorar', 'Mejorar'], ['historial', 'Historial']];
let box = null, file = null, dirty = false;
function paint(){
  const el = document.getElementById('radiografia'); if (!el || !root.PF || !F()) return;
  if (!document.getElementById('rxCss')){ const s = document.createElement('style'); s.id = 'rxCss'; s.textContent = CSS; document.head.appendChild(s); }
  if (el !== box){ box = el; bind(el); }
  dirty = false; const m = model(), b = document.getElementById('btnGoToRx');
  if (b) b.innerHTML = `<b>Radiografía</b><span>${m.com.items.length ? `${m.com.items.length} pagos se repiten: ${money(m.com.month)} al mes` : 'Lo que tienen, lo que pagan y qué pueden bajar'}${m.com.save ? ` · ahorro decidido ${money(m.com.save)}` : ''}</span>`;
  if (el.offsetParent === null && el.innerHTML) { el.dataset.old = '1'; return; }
  el.innerHTML = `<div class="fp-tabs" role="tablist">${TABS.map(t => `<button type="button" role="tab" data-rtab="${t[0]}" aria-selected="${ui.tab === t[0]}">${t[1]}</button>`).join('')}</div><div role="tabpanel">${{ resumen: vResumen, tengo: vTengo, pagos: vPagos, mejorar: vMejorar, historial: vHist }[ui.tab](m)}</div>`;
}
// El app llama render() al sincronizar: no se pisa lo que se está escribiendo.
function render(){ const a = document.activeElement; if (box && box.innerHTML && box.offsetParent !== null && (dirty || (a && box.contains(a) && /INPUT|SELECT/.test(a.tagName)))) return; paint(); }
function save(){ const w = wealth(); if (w.assets || w.debt) D().patrimonioHist = Object.assign({}, D().patrimonioHist, { [today().slice(0, 7)]: { a: w.assets / 100, d: w.debt / 100, n: w.net / 100 } }); root.PF.render(); root.PF.save(); paint(); }
function setDec(id, v){ D().radiografia = Object.assign({}, D().radiografia, { [id]: v }); }
function go(tab){ ui.tab = tab; ui.edit = null; paint(); box.scrollIntoView({ block: 'start' }); }
function loadFile(x){
  const r = new FileReader(); r.onload = () => { let j = null; try { j = JSON.parse(r.result); } catch (e) {} take(j); }; r.readAsText(x);
}
function take(j){
  ui.tab = 'historial';
  if (!j || j.type !== 'historial'){ ui.msg = 'Ese no es un archivo de historial.'; paint(); return; }
  const n = cleanHist(j), late = n.movs.filter(m => m[0].slice(0, 7) >= START); n.movs = n.movs.filter(m => m[0].slice(0, 7) < START);
  if (n.movs.length){ const old = H; H = mergeHist(H, n); try { localStorage.setItem(HK, JSON.stringify(H)); ui.msg = `Listo: ${n.movs.length.toLocaleString('en-US')} movimientos cargados.${n.bad ? ` ${n.bad} no se pudieron leer.` : ''}`; } catch (e) { H = old; ui.msg = 'No hay espacio en este teléfono para guardar el historial.'; } }
  else if (!late.length) ui.msg = 'Ese archivo no tiene movimientos.';
  ui.year = ''; ui.ym = ''; paint();
  if (late.length){ const lab = new Map(n.cuentas.map(a => [a.id, a])), seen = {};
    root.PF.openConciliation(late.filter(m => !(m[5] === 'g' && m[1] > 0)).map(m => { const a = lab.get(m[4]), k = [m[4], m[0], m[1], F().slug(m[2])].join(':'); seen[k] = (seen[k] || 0) + 1; return { ref: 'st:' + k + ':' + seen[k], kind: { g: 'expense', i: 'income', t: 'transfer' }[m[5]], date: m[0], name: m[2], amount: Math.abs(m[1]) / 100, category: m[3], paidBy: a.owner, account: a.label, from: m[1] < 0 ? a.label : 'Otra cuenta', to: m[1] < 0 ? 'Otra cuenta' : a.label }; })); }
}
function bind(el){
  file = document.createElement('input'); file.type = 'file'; file.accept = '.json,application/json'; file.id = 'rxFile'; file.style.display = 'none'; document.body.appendChild(file);
  file.addEventListener('change', () => { if (file.files[0]) loadFile(file.files[0]); file.value = ''; });
  el.addEventListener('toggle', e => { const k = e.target.dataset && e.target.dataset.rdet; if (k) ui.open[k] = e.target.open; }, true);
  el.addEventListener('input', e => { if (e.target.closest('form')) dirty = true; if ('rq' in e.target.dataset){ ui.q = e.target.value; ui.lim = 40; relist(); } });
  el.addEventListener('change', e => { if ('rym' in e.target.dataset){ ui.ym = e.target.value; ui.lim = 40; relist(); } });
  const relist = () => { const yrs = [...new Set(memo.months.map(x => x.ym.slice(0, 4)))].sort(); el.querySelector('[data-rlist]').innerHTML = movs(memo, yrs.includes(ui.year) ? ui.year : yrs[yrs.length - 1]); };
  el.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; const s = b.dataset, a = s.ract;
    if (s.rtab){ ui.tab = s.rtab; ui.edit = null; paint(); return; }
    if (s.ryear){ ui.year = s.ryear; ui.ym = ''; ui.lim = 40; paint(); return; }
    if (s.rdec){ const c = (D().radiografia || {})[s.id] || {}; setDec(s.id, c.d === s.rdec ? null : { d: s.rdec, to: s.rdec === 'bajar' && c.to != null ? c.to : null, at: today() }); save(); return; }
    if (!a) return;
    if (a.startsWith('tab:')) go(a.slice(4));
    else if (a === 'load') file.click();
    else if (a === 'plan' || a === 'saldo'){ root.PF.navTo('planView'); const t = document.querySelector(`#finanzasPlus [data-tab="${a === 'plan' ? 'deudas' : 'cobros'}"]`); if (t) t.click(); }
    else if (a === 'rec') root.PF.navTo('recurrentesView');
    else if (a === 'cats'){ ui.open.cats = !ui.open.cats; paint(); }
    else if (a === 'more'){ ui.lim += 100; relist(); }
    else if (a === 'newasset' || a === 'asset'){ ui.edit = a === 'asset' ? s.id : 'new'; paint(); }
    else if (a === 'cancel'){ ui.edit = null; paint(); }
    else if (a === 'delasset'){ if (root.confirm('¿Eliminar esto de la lista?')){ D().patrimonio = (D().patrimonio || []).filter(x => x.id !== ui.edit); ui.edit = null; save(); } }
    else if (a === 'clear'){ if (root.confirm('¿Borrar el historial de statements de este teléfono? El resto del app no cambia.')){ H = { cuentas: [], movs: [] }; try { localStorage.removeItem(HK); } catch (x) {} ui.msg = ''; paint(); } }
    else if (a === 'nofix'){ setDec(s.id, { d: 'no', at: today() }); save(); }
    else if (a === 'undo'){ setDec(s.id, null); save(); }
    else if (a === 'fix'){ const i = memo.com.items.find(x => x.id === s.id); if (!i) return; const last = i.real.last, yr = i.per.id === 'yearly', wk = ['weekly', 'biweekly'].includes(i.per.id), day = wk ? new Date(last + 'T12:00:00').getDay() : Number(last.slice(8)), id = 's' + Date.now() + Math.random().toString(36).slice(2, 6);
      D().subscriptions.push({ id, name: i.name, category: root.PF.titleCase(i.category), amount: i.amount / 100, paidBy: i.who || 'Yo', frequency: i.per.id, payDay: String(day), payMonth: yr ? String(Number(last.slice(5, 7))) : null, anchorDate: i.per.id === 'biweekly' ? last : null, activeFrom: today().slice(0, 7), activeUntil: null, alias: i.name });
      const d = (D().radiografia || {})[s.id]; if (d) { setDec('s:' + id, d); setDec(s.id, null); } save(); }
  });
  el.addEventListener('submit', e => { e.preventDefault(); const fm = e.target, k = fm.dataset.rform, v = new FormData(fm);
    if (k === 'asset'){ const x = { name: v.get('name').trim(), kind: v.get('kind'), owner: v.get('owner'), amount: Number(v.get('amount')), date: v.get('date') }; if (!x.name) return; const l = D().patrimonio = D().patrimonio || [], o = l.find(z => z.id === ui.edit); if (o) Object.assign(o, x); else l.push(Object.assign({ id: 'p' + Date.now() + Math.random().toString(36).slice(2, 6) }, x)); ui.edit = null; save(); }
    else if (k === 'to'){ setDec(fm.dataset.id, { d: 'bajar', to: c$(v.get('to')), at: today() }); save(); }
    else if (k === 'con'){ ui.sel = v.getAll('d'); ui.con = { apr: v.get('apr'), n: v.get('n'), fee: v.get('fee') }; paint(); }
  });
}
root.Radiografia = { render, paint, take, _calc: calc };
if (root.PF) paint();
})(typeof window !== 'undefined' ? window : globalThis);
