/* finanzas-plus.js: cobros, deudas, entradas e importación CSV para el Presupuesto Familiar.
   Todo se calcula en centavos enteros. No usa red: el CSV nunca sale del teléfono. */
(function(root){
'use strict';

/* ===================== CÁLCULO PURO ===================== */
const DAY = 86400000;
const cents = v => { const n = Number(v); return isFinite(n) ? Math.round((n + (n < 0 ? -1e-9 : 1e-9)) * 100) : 0; };
const has = v => v !== null && v !== undefined && v !== '' && isFinite(Number(v));
const pad = n => String(n).padStart(2, '0');
const isoOf = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const utc = iso => { const p = iso.split('-').map(Number); return Date.UTC(p[0], p[1] - 1, p[2]); };
const addDays = (iso, n) => new Date(utc(iso) + n * DAY).toISOString().slice(0, 10);
const diffDays = (a, b) => Math.round((utc(b) - utc(a)) / DAY);
const addMonths = (ym, n) => { const p = ym.split('-').map(Number); const t = p[0] * 12 + p[1] - 1 + n; return Math.floor(t / 12) + '-' + pad(t % 12 + 1); };
const dim = ym => { const p = ym.split('-').map(Number); return new Date(Date.UTC(p[0], p[1], 0)).getUTCDate(); };
const dateIn = (ym, day) => ym + '-' + pad(Math.min(Math.max(1, Number(day) || 1), dim(ym)));
const validIso = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && +s.slice(5, 7) >= 1 && +s.slice(5, 7) <= 12 && +s.slice(8) >= 1 && +s.slice(8) <= dim(s.slice(0, 7));
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
const stamp = () => new Date().toISOString();

function baseOccurrenceDays(ym, freq, payDay, payMonth){
  const m = Number(ym.slice(5)), n = dim(ym), set = has(payDay);
  if (freq === 'yearly') return (has(payMonth) ? Number(payMonth) : 1) === m ? [set ? Math.min(Number(payDay), n) : 1] : [];
  if (freq === 'monthly') return [set ? Math.min(Number(payDay), n) : 1];
  const wd = set ? Number(payDay) : 5, out = [];
  for (let d = 1; d <= n; d++) if (new Date(utc(ym + '-' + pad(d))).getUTCDay() === wd) out.push(d);
  return freq === 'weekly' ? out : out.filter((_, i) => i % 2 === 0);
}
const activeIn = (it, ym) => !(it.activeFrom && ym < it.activeFrom) && !(it.activeUntil && ym > it.activeUntil);
const needsAnchor = it => it.frequency === 'biweekly' && !validIso(it.anchorDate);

// Fechas reales de un recurrente entre dos días (inclusive). Quincenal con anchorDate = cada 14 días exactos.
function occurrences(item, from, to){
  const freq = item.frequency || 'monthly', out = [];
  if (from > to) return out;
  if (freq === 'biweekly' && validIso(item.anchorDate)){
    const k = Math.ceil(diffDays(item.anchorDate, from) / 14);
    for (let d = addDays(item.anchorDate, k * 14); d <= to; d = addDays(d, 14)) if (activeIn(item, d.slice(0, 7))) out.push(d);
    return out;
  }
  const fn = (root.PF && root.PF.getOccurrenceDays) || baseOccurrenceDays;
  for (let ym = from.slice(0, 7); ym <= to.slice(0, 7); ym = addMonths(ym, 1)){
    if (!activeIn(item, ym)) continue;
    fn(ym, freq, item.payDay, item.payMonth).forEach(d => { const x = dateIn(ym, d); if (x >= from && x <= to) out.push(x); });
  }
  return out;
}
const byConfirm = it => ['monthly', 'yearly'].includes(it.frequency || 'monthly');
const who = v => v === 'Yo' || v === 'Esposa' ? v : 'Compartido';
const receiver = i => who(i.receivedBy || (i.person === 'Esposa' || i.person === 'Compartido' ? i.person : 'Yo')); // igual que el app

function linkedSub(debt, subs){ return debt.linkedSubId ? (subs || []).find(s => s.id === debt.linkedSubId) || null : null; }

function balanceInfo(settings, today){
  const b = (settings && settings.balances) || {}, acc = {};
  ['Yo', 'Esposa', 'Compartido'].forEach(p => { if (has(b[p])) acc[p] = cents(b[p]); });
  const date = validIso(b.date) && b.date <= today ? b.date : today;
  return { any: Object.keys(acc).length > 0, acc, date, total: sum(Object.values(acc), x => x), at: b.at || null };
}

// Eventos desde el día del saldo. Lo que vence después del saldo y se confirmó después de escribirlo sí mueve dinero;
// lo vencido antes que se confirma tarde se toma como ya incluido en ese saldo.
function cashEvents(data, bal, to, opt){
  opt = opt || {};
  const from = bal.date, ev = [], uncertain = [];
  const sameDayAt = bal.at && isoOf(new Date(bal.at)) === from;
  const cutoff = sameDayAt ? +new Date(bal.at) : +new Date(from + 'T23:59:59');
  const confEvent = iso => { const t = +new Date(iso); return t > cutoff ? (isoOf(new Date(t)) > from ? isoOf(new Date(t)) : from) : null; };
  const month0 = from.slice(0, 7) + '-01';
  (data.recurringIncomes || []).forEach(i => {
    const amt = cents(i.amount); if (amt <= 0) return;
    const conf = i.requiresConfirmation && byConfirm(i);
    occurrences(i, conf ? month0 : from, to).forEach(d => {
      const e = { type: 'in', id: i.id, name: i.name, amount: amt, date: d, who: receiver(i), approx: needsAnchor(i) };
      const c = conf && (i.confirmations || {})[d.slice(0, 7)];
      if (c){ const cd = d < from ? null : confEvent(c); if (cd && cd <= to) ev.push(Object.assign(e, { date: cd })); return; }
      if (d < from || (d === from && !opt.incomeTodayPending)) return;
      if (i.requiresConfirmation && !opt.includeUncertain){ uncertain.push(e); return; }
      ev.push(e);
    });
  });
  const payable = (it, base, confs, afterIso) => {
    const manual = byConfirm(it);
    occurrences(it, manual ? month0 : from, to).forEach(d => {
      const e = Object.assign({}, base, { date: d }), c = manual && (confs || {})[d.slice(0, 7)];
      if (c){ const cd = d < from ? null : confEvent(c); if (cd && cd <= to) ev.push(Object.assign(e, { date: cd, paid: true })); return; }
      if (d < from){
        if (afterIso && d < afterIso) return;
        if (opt.countOverdue === false) return;
        e.overdue = true; e.due = d; e.date = from;
      }
      ev.push(e);
    });
  };
  const debts = data.debts || [];
  (data.subscriptions || []).forEach(s => {
    const amt = cents(s.amount); if (amt <= 0) return;
    const debt = debts.find(x => x.linkedSubId === s.id);
    payable(s, { type: 'out', id: s.id, name: s.name, amount: amt, who: who(s.paidBy || (debt && debt.owner)), debt: debt ? debt.id : null, approx: needsAnchor(s) }, s.confirmations);
  });
  debts.forEach(d => {
    if (linkedSub(d, data.subscriptions) || !has(d.minimum) || !has(d.dueDay) || cents(d.balance) <= 0) return;
    const before = ev.length;
    payable({ frequency: 'monthly', payDay: d.dueDay }, { type: 'out', id: d.id, name: d.name + ' (mínimo)', amount: cents(d.minimum), who: who(d.owner), debt: d.id }, d.confirmations, d.asOf);
    let left = cents(d.balance);
    ev.splice(before).forEach(e => {
      left += Math.round(left * rateAt(d, e.date) / 1200) || 0;
      e.amount = Math.min(e.amount, left); left -= e.amount;
      if (e.amount > 0) ev.push(e);
    });
  });
  (data.incomes || []).forEach(i => { if (validIso(i.date) && i.date > from && i.date <= to && cents(i.amount) > 0) ev.push({ type: 'in', id: i.id, name: i.name, amount: cents(i.amount), date: i.date, who: receiver(i), once: true }); });
  (data.expenses || []).forEach(i => { if (validIso(i.date) && i.date > from && i.date <= to && cents(i.amount) > 0) ev.push({ type: 'out', id: i.id, name: i.name, amount: cents(i.amount), date: i.date, who: who(i.paidBy), once: true }); });
  ev.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.type === b.type ? 0 : a.type === 'in' ? -1 : 1);
  return { events: ev, uncertain };
}

// Reparte los pagos entre cobros, del último al primero: cada pago sale del cobro más cercano antes de su fecha.
function allocate(startFree, events){
  const pays = []; const now = { set: [], total: 0 }; let cur = now;
  const segs = [{ inc: null, bills: [] }];
  events.forEach(e => { if (e.type === 'in') segs.push({ inc: e, bills: [] }); else segs[segs.length - 1].bills.push(e); });
  let carry = [];
  for (let i = segs.length - 1; i >= 1; i--){
    const s = segs[i], need = carry.concat(s.bills.map(b => ({ bill: b, left: b.amount }))).sort((a, b) => a.bill.date < b.bill.date ? 1 : -1);
    let money = s.inc.amount; const set = []; carry = [];
    need.forEach(n => {
      const take = Math.min(money, n.left);
      if (take > 0){ set.push({ name: n.bill.name, who: n.bill.who, date: n.bill.date, amount: take, partial: take < n.bill.amount }); money -= take; n.left -= take; }
      if (n.left > 0) carry.push(n);
    });
    set.reverse();
    pays.unshift({ date: s.inc.date, name: s.inc.name, who: s.inc.who, amount: s.inc.amount, approx: s.inc.approx, set, setTotal: s.inc.amount - money, free: money });
  }
  cur.set = carry.concat(segs[0].bills.map(b => ({ bill: b, left: b.amount }))).sort((a, b) => a.bill.date < b.bill.date ? -1 : 1)
    .map(n => ({ name: n.bill.name, who: n.bill.who, date: n.bill.date, amount: n.left, partial: n.left < n.bill.amount, overdue: n.bill.overdue }));
  cur.total = sum(cur.set, x => x.amount);
  return { now, paychecks: pays, safe: startFree - now.total };
}

function cashPlan(data, settings, today, opt){
  const HORIZON = 45, LOOK = 75;
  settings = settings || {};
  const bal = balanceInfo(settings, today), cushion = Math.max(0, cents(settings.cushion));
  const end = addDays(today, HORIZON - 1), far = addDays(today, LOOK - 1);
  const o = Object.assign({ includeUncertain: !!settings.includeUncertain, countOverdue: settings.countOverdue !== false, incomeTodayPending: settings.incomeTodayPending === bal.date }, opt);
  const { events, uncertain } = cashEvents(data, bal, far, o);
  // Lo que ocurrió entre el día del saldo y hoy se aplica antes de repartir desde hoy.
  const past = events.filter(e => e.date < today), next = events.filter(e => e.date >= today);
  const net = l => sum(l, e => e.type === 'in' ? e.amount : -e.amount);
  const start = bal.total + net(past), days = [];
  let run = start, k = 0;
  for (let d = today; d <= far; d = addDays(d, 1)){
    const es = []; while (k < next.length && next[k].date === d) es.push(next[k++]);
    run += net(es); days.push({ date: d, bal: run, events: es });
  }
  const low = l => l.reduce((m, d) => d.bal < m.bal ? d : m, l[0]);
  const shown = days.filter(d => d.date <= end), al = allocate(start - cushion, next);
  const lowest = low(shown), lowFar = low(days);
  // Saldos por cuenta: solo si se escribieron los dos.
  let people = null;
  if (bal.acc.Yo != null && bal.acc.Esposa != null){
    const run2 = Object.assign({}, bal.acc), lows = {};
    Object.keys(run2).forEach(p => { lows[p] = { date: today, bal: run2[p] }; });
    const post = (p, v) => { run2[p] += v; };
    const apply = e => { const v = e.type === 'in' ? e.amount : -e.amount;
      if (run2[e.who] != null) post(e.who, v); else { const h = Math.trunc(v / 2); post('Yo', h); post('Esposa', v - h); } };
    past.forEach(apply); Object.keys(run2).forEach(p => { lows[p] = { date: today, bal: run2[p] }; });
    shown.forEach((d, i) => { d.events.forEach(apply); Object.keys(run2).forEach(p => { const neg = lows[p].neg || (run2[p] < 0 ? d.date : null); if ((i === 0) || run2[p] < lows[p].bal) lows[p] = { date: d.date, bal: run2[p] }; lows[p].neg = neg; }); });
    people = lows;
  }
  const negDay = days.find(d => d.bal < 0);
  return { bal, start, cushion, end, firstNeg: negDay ? negDay.date : null, days: shown, lowest, lowFar, safe: Math.min(lowFar.bal, start) - cushion, now: al.now,
    paychecks: al.paychecks.filter(p => p.date <= end), next: al.paychecks[0] || null, uncertain: uncertain.filter(u => u.date <= end), people,
    overdue: next.filter(e => e.overdue).concat(past.filter(e => e.overdue)),
    incomeToday: (data.recurringIncomes || []).filter(i => occurrences(i, bal.date, bal.date).length).length > 0 };
}

/* ---- Deudas ---- */
function rateAt(d, date){
  if (has(d.promoApr) && validIso(d.promoUntil) && date <= d.promoUntil) return Number(d.promoApr);
  return has(d.apr) ? Number(d.apr) : NaN;
}
const debtReady = d => cents(d.balance) > 0 && has(d.apr) && Number(d.apr) >= 0 && has(d.minimum) && cents(d.minimum) >= 0;
function nextDue(d, today, sub){
  const it = sub || (has(d.dueDay) ? { frequency: 'monthly', payDay: d.dueDay } : null);
  if (!it) return null;
  const conf = (sub ? sub.confirmations : d.confirmations) || {};
  return occurrences(it, today, addDays(today, 400)).find(x => !(byConfirm(it) && conf[x.slice(0, 7)])) || null;
}
const MAX_MONTHS = 600;
function runPlan(debts, extra, startYm, order, rollover){
  const L = debts.map(d => ({ d, bal: cents(d.balance), min: cents(d.minimum), interest: 0, paidYm: null, months: 0 }));
  const budget = sum(L, x => x.min) + extra, first = {}, rows = []; let interest = 0, paid = 0, k = 0;
  while (L.some(x => x.bal > 0) && k < MAX_MONTHS){
    const ym = addMonths(startYm, k), pay = new Map(); let used = 0;
    L.forEach(x => { if (x.bal <= 0) return;
      x.rate = rateAt(x.d, dateIn(ym, x.d.dueDay || 28));
      const i = Math.round(x.bal * x.rate / 1200); x.bal += i; x.interest += i; interest += i; });
    L.forEach(x => { if (x.bal <= 0) return; const p = Math.min(x.min, x.bal); x.bal -= p; used += p; pay.set(x, p); });
    let pool = rollover ? budget - used : 0;
    if (pool > 0) L.filter(x => x.bal > 0).sort(order).forEach(x => { const p = Math.min(pool, x.bal); if (p > 0){ x.bal -= p; pool -= p; used += p; pay.set(x, pay.get(x) + p); } });
    paid += used;
    L.forEach(x => { if (x.bal === 0 && !x.paidYm && pay.has(x)){ x.paidYm = ym; x.months = k + 1; } });
    if (k === 0) pay.forEach((p, x) => { first[x.d.id] = { total: p, min: Math.min(x.min, p), extra: Math.max(0, p - x.min) }; });
    rows.push({ ym, paid: used, left: sum(L, x => x.bal) });
    k++;
  }
  const never = L.some(x => x.bal > 0);
  return { never, months: never ? null : k, endYm: never ? null : addMonths(startYm, k - 1), interest: never ? null : interest, paid: never ? null : paid, first, rows,
    order: L.filter(x => x.paidYm).sort((a, b) => a.months - b.months || a.bal - b.bal).map(x => ({ id: x.d.id, name: x.d.name, ym: x.paidYm, interest: x.interest })),
    stuck: L.filter(x => x.bal > 0).map(x => x.d.id) };
}
const ORD = {
  now: (a, b) => b.rate - a.rate || a.bal - b.bal,
  later: (a, b) => Number(b.d.apr) - Number(a.d.apr) || a.bal - b.bal,
  small: (a, b) => a.bal - b.bal || b.rate - a.rate
};
function simulate(debts, strategy, extra, startYm){
  const L = debts.filter(debtReady); extra = Math.max(0, extra || 0);
  if (strategy === 'min') return runPlan(L, 0, startYm, null, false);
  if (strategy === 'snowball') return runPlan(L, extra, startYm, ORD.small, true);
  const a = runPlan(L, extra, startYm, ORD.now, true);
  if (!L.some(d => has(d.promoApr))) return a;
  const b = runPlan(L, extra, startYm, ORD.later, true); // con promos que vencen, a veces conviene atacar la tasa futura
  return a.never ? b : b.never ? a : b.interest < a.interest ? b : a;
}
function nonAmortising(d, today){
  if (!debtReady(d)) return null;
  const bal = cents(d.balance), min = cents(d.minimum), now = Math.round(bal * rateAt(d, today) / 1200), later = Math.round(bal * Number(d.apr) / 1200);
  if (now > 0 && min <= now) return { when: 'now', interest: now };
  if (later > 0 && min <= later) return { when: 'promo', interest: later };
  return null;
}
function planStart(debts, data, today){
  const ds = debts.map(d => nextDue(d, today, linkedSub(d, data.subscriptions))).filter(Boolean).sort();
  return (ds[0] || today).slice(0, 7);
}

/* ---- Ingresos ---- */
const FACTOR = { weekly: 52 / 12, biweekly: 26 / 12, monthly: 1, yearly: 1 / 12 };
const monthly = it => Math.round(cents(it.amount) * (FACTOR[it.frequency || 'monthly'] || 1));
const recMonth = r => r.month || (r.date || '').slice(0, 7);
function variableIncome(data, today, person){
  const cur = today.slice(0, 7), rows = (data.incomes || []).filter(i => recMonth(i) && recMonth(i) < cur);
  const first = rows.map(recMonth).sort()[0], months = [];
  if (first) for (let k = 6; k >= 1; k--){ const ym = addMonths(cur, -k); if (ym >= first) months.push({ ym, total: sum(rows.filter(i => recMonth(i) === ym && (!person || receiver(i) === person)), i => cents(i.amount)) }); }
  const enough = months.length >= 3;
  return { months, enough, safe: enough ? Math.min.apply(null, months.map(m => m.total)) : null, avg: months.length ? Math.round(sum(months, m => m.total) / months.length) : null };
}
function incomeMonths(data, today, n){
  const cur = today.slice(0, 7), out = [];
  for (let k = (n || 6) - 1; k >= 0; k--){
    const ym = addMonths(cur, -k), P = {};
    const get = p => P[p] || (P[p] = { expected: 0, real: 0, assumed: 0 });
    (data.recurringIncomes || []).forEach(i => {
      const occ = occurrences(i, ym + '-01', dateIn(ym, 31)), a = cents(i.amount); if (!occ.length || a <= 0) return;
      const p = get(receiver(i)); p.expected += a * occ.length;
      if (i.requiresConfirmation && byConfirm(i)){ if ((i.confirmations || {})[ym]) p.real += a * occ.length; }
      else p.assumed += a * occ.filter(d => d <= today).length;
    });
    (data.incomes || []).filter(i => recMonth(i) === ym && !(i.date > today)).forEach(i => { get(receiver(i)).real += cents(i.amount); });
    const v = Object.values(P);
    out.push({ ym, people: P, expected: sum(v, x => x.expected), real: sum(v, x => x.real), assumed: sum(v, x => x.assumed) });
  }
  return out;
}
function suggestExtra(data, settings, today, plan){
  const cur = today.slice(0, 7), missing = [], act = l => (l || []).filter(i => activeIn(i, cur));
  const inc = sum(act(data.recurringIncomes).filter(i => !i.requiresConfirmation), monthly), v = variableIncome(data, today);
  const income = inc + (v.enough ? v.safe : 0), saving = Math.max(0, cents(data.savingGoal));
  if (!income) missing.push('tus cobros');
  const ex = (data.expenses || []).filter(e => !(saving && /^ahorros?$/i.test((e.category || '').trim())));
  const ms = [1, 2, 3].map(k => addMonths(cur, -k)), tot = ms.map(ym => ex.filter(e => recMonth(e) === ym));
  if (tot.some(t => !t.length)) missing.push('3 meses completos de gastos anotados');
  const spend = Math.round(sum(tot, t => sum(t, e => cents(e.amount))) / 3), commit = sum(act(data.subscriptions), monthly);
  const live = (data.debts || []).filter(d => cents(d.balance) > 0), un = live.filter(d => !linkedSub(d, data.subscriptions));
  if (un.some(d => !has(d.minimum))) missing.push('el pago mínimo de cada deuda');
  const mins = sum(un, d => cents(d.minimum));
  const gap = plan && plan.bal.any ? Math.max(0, plan.cushion - plan.lowest.bal) : 0;
  if (plan && !plan.bal.any) missing.push('tu saldo de hoy');
  const raw = income - commit - mins - spend - saving - gap;
  return { enough: !missing.length, missing, income, commit, mins, spend, saving, gap, raw, extra: Math.max(0, Math.floor(raw / 100) * 100) };
}
function split(data, settings, today){
  const mode = settings.splitMode || 'income', cur = today.slice(0, 7);
  if (mode === 'half') return { mode, yo: 0.5 };
  if (mode === 'fixed'){ const a = Math.max(0, cents(settings.fixedYo)), b = Math.max(0, cents(settings.fixedEsposa)); return { mode, yo: a + b ? a / (a + b) : 0.5, extra: a + b }; }
  const by = p => { const v = variableIncome(data, today, p);
    return sum((data.recurringIncomes || []).filter(i => activeIn(i, cur) && !i.requiresConfirmation && receiver(i) === p), monthly) + (v.enough ? v.safe : 0); };
  const a = by('Yo'), b = by('Esposa');
  return a + b ? { mode, yo: a / (a + b), one: !a || !b } : { mode, yo: 0.5, noData: true };
}
// Quién pone cuánto: el mínimo lo paga el dueño; lo compartido y el extra se reparten. Suma exacta al centavo.
function whoPays(debts, first, ratio){
  let cum = 0, cumYo = 0;
  const cut = v => { cum += v; const t = Math.round(cum * ratio), y = t - cumYo; cumYo = t; return y; };
  return debts.filter(d => first[d.id]).map(d => { const f = first[d.id], o = who(d.owner);
    const yo = (o === 'Yo' ? f.min : o === 'Esposa' ? 0 : cut(f.min)) + cut(f.extra);
    return { id: d.id, name: d.name, total: f.total, min: f.min, extra: f.extra, yo, esposa: f.total - yo }; });
}

/* ---- CSV ---- */
function decodeBytes(buf){
  const u = new Uint8Array(buf);
  if (u[0] === 0xFF && u[1] === 0xFE) return new TextDecoder('utf-16le').decode(u);
  if (u[0] === 0xFE && u[1] === 0xFF) return new TextDecoder('utf-16be').decode(u);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(u); } catch (e) { return new TextDecoder('windows-1252').decode(u); }
}
function parseDelimited(text, delim){
  const rows = []; let row = [], cell = '', q = false;
  text = text.replace(/^\uFEFF/, '');
  const push = () => { row.push(cell.trim()); cell = ''; };
  const end = () => { push(); if (row.some(c => c !== '')) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++){ const c = text[i];
    if (q){ if (c === '"'){ if (text[i + 1] === '"'){ cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && cell.trim() === '') { q = true; cell = ''; }
    else if (c === delim) push();
    else if (c === '\n' || c === '\r'){ if (c === '\r' && text[i + 1] === '\n') i++; end(); }
    else cell += c; }
  if (cell !== '' || row.length) end();
  return rows;
}
function detectDelimiter(text){
  let best = ',', score = -1;
  [',', ';', '\t', '|'].forEach(d => { const r = parseDelimited(text.slice(0, 20000), d).slice(0, 40), f = {};
    r.forEach(x => { if (x.length > 1) f[x.length] = (f[x.length] || 0) + 1; });
    Object.keys(f).forEach(n => { const s = f[n] * 100 + Math.min(Number(n), 20); if (s > score){ score = s; best = d; } }); });
  return best;
}
const plain = s => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const MON = { jan: 1, ene: 1, feb: 2, mar: 3, apr: 4, abr: 4, may: 5, jun: 6, jul: 7, aug: 8, ago: 8, sep: 9, set: 9, oct: 10, nov: 11, dec: 12, dic: 12 };
function parseDate(s, fmt){
  s = String(s || '').trim(); let m, y, mo, d;
  if ((m = s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?!\d)/)) || (m = s.match(/^(\d{4})(\d{2})(\d{2})(?!\d)/))){ y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4}|\d{2})(?!\d)/))){ y = +m[3]; if (fmt === 'DMY'){ d = +m[1]; mo = +m[2]; } else { mo = +m[1]; d = +m[2]; } }
  else { const p = plain(s).split(' ');
    if (p.length >= 3 && MON[p[0].slice(0, 3)] && /^\d{1,2}$/.test(p[1])){ mo = MON[p[0].slice(0, 3)]; d = +p[1]; y = +p[2]; }
    else if (p.length >= 3 && MON[p[1].slice(0, 3)] && /^\d{1,2}$/.test(p[0])){ d = +p[0]; mo = MON[p[1].slice(0, 3)]; y = +p[2]; }
    else return null; }
  if (y < 100) y += 2000;
  const iso = y + '-' + pad(mo) + '-' + pad(d);
  return y > 1990 && y < 2100 && validIso(iso) ? iso : null;
}
function parseAmount(s){ // centavos con signo, o null
  s = String(s == null ? '' : s).trim().replace(/[\u2212\u2013]/g, '-'); if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)){ neg = true; s = s.slice(1, -1); }
  if (/\b(dr|db)\.?$/i.test(s)) neg = true;
  s = s.replace(/\b(dr|db|cr)\.?$/i, '').replace(/\b(usd|us)\b/ig, '').replace(/[$\s\u00a0]/g, '');
  if (/^-|-$/.test(s)){ neg = true; s = s.replace(/^-|-$/g, ''); }
  s = s.replace(/^\+/, '');
  if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(s) || /^\d+,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(,\d{3})*(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const c = cents(s); return neg ? -c : c;
}
const HDR = {
  date: [/^(transaction|trans|purchase) date$|^fecha (de )?(la )?(transaccion|compra)$/, /^date$|^fecha$/, /\b(date|fecha)\b/],
  desc: [/^(description|descripcion)$/, /descri|merchant|comercio|payee|concepto|detalle|details/, /^(name|nombre|memo)$/],
  debit: [/\b(debit|debito|debitos|withdrawals?|retiros?|cargos?|charges?)\b/],
  credit: [/\b(credit|credito|creditos|deposits?|depositos?|abonos?)\b/],
  amount: [/^(amount|monto|importe|cantidad)$/, /\b(amount|monto|importe|cantidad)\b/],
  type: [/^(type|tipo|transaction type|tipo de transaccion|dr cr|credit debit indicator)$/]
};
function guessMap(header, body){
  const h = header.map(plain), find = (k, skip) => { for (const re of HDR[k]){ const i = h.findIndex((x, j) => re.test(x) && !(skip || []).includes(j)); if (i >= 0) return i; } return -1; };
  const col = f => { let b = -1, bs = 0; header.forEach((_, j) => { const n = body.filter(r => f(r[j] || '')).length; if (n > bs && n >= body.length * 0.6){ bs = n; b = j; } }); return b; };
  const m = { date: find('date'), desc: find('desc') };
  m.type = find('type'); m.debit = find('debit', [m.type, m.desc]); m.credit = find('credit', [m.type, m.debit, m.desc]);
  m.amount = find('amount', [m.debit, m.credit]);
  if (m.debit >= 0 && m.credit >= 0) m.amount = -1; else { if (m.amount < 0) m.amount = m.debit >= 0 ? m.debit : m.credit; m.debit = m.credit = -1; }
  if (m.date < 0) m.date = col(x => !!parseDate(x));
  if (m.amount < 0 && m.debit < 0) m.amount = col(x => /\d[.,]\d{2}\)?$/.test(x) && parseAmount(x) != null);
  if (m.desc < 0){ let b = -1, bl = 3; header.forEach((_, j) => { if ([m.date, m.amount, m.debit, m.credit, m.type].includes(j)) return; const l = sum(body, r => (String(r[j] || '').match(/[a-záéíóúñ]/ig) || []).length) / Math.max(1, body.length); if (l > bl){ bl = l; b = j; } }); m.desc = b; }
  // La columna Tipo solo decide el signo cuando los montos vienen todos sin signo.
  if (m.type >= 0){ const neg = m.amount >= 0 && body.some(r => (parseAmount(r[m.amount]) || 0) < 0), dirs = new Set(body.map(r => typeDir(r[m.type])).filter(Boolean)); if (m.debit >= 0 || neg || !dirs.size) m.type = -1; }
  return m;
}
const typeDir = s => { const t = plain(s); return /\b(credit|credito|cr|c|deposit|deposito|abono|payment|refund)\b/.test(t) ? 'in' : /\b(debit|debito|dr|d|withdrawal|retiro|cargo|sale|purchase|compra|fee)\b/.test(t) ? 'out' : null; };
function readCsv(text){
  const delim = detectDelimiter(text), rows = parseDelimited(text, delim); let hi = -1;
  for (let i = 0; i < Math.min(25, rows.length); i++){
    const p = rows[i].map(plain), hit = ['date', 'desc', 'debit', 'credit', 'amount'].filter(k => p.some(x => HDR[k].some(re => re.test(x)))).length;
    if (hit >= 2 && !rows[i].some(c => parseDate(c))){ hi = i; break; }
  }
  const noHeader = hi < 0, all = noHeader ? rows : rows.slice(hi + 1), w = Math.max(1, ...rows.slice(noHeader ? 0 : hi).map(r => r.length));
  const header = Array.from({ length: w }, (_, i) => (!noHeader && rows[hi][i]) || 'Columna ' + (i + 1));
  const map = guessMap(header, all.slice(0, 60));
  const dates = all.map(r => String(r[map.date] || '')), dmy = dates.some(d => { const m = d.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.]\d/); return m && +m[1] > 12 && +m[2] <= 12; });
  const mdy = dates.some(d => { const m = d.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.]\d/); return m && +m[2] > 12; });
  return { delim, header, rows: all, map, noHeader, dateFmt: dmy && !mdy ? 'DMY' : 'MDY', sig: (noHeader ? 'sin' + w : 'h') + hash(header.map(plain).join('|')) };
}
function hash(s){ let h = 2166136261; for (let i = 0; i < s.length; i++){ h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
const RE_CARDPAY = /payment thank you|pago recibido|gracias por su pago|(credit c(ar|r)d|crd|card) (auto ?pay|e ?pay(ment)?|pmt|payment)|e ?payment|crcardpmt|pago (de )?(la )?tarjeta|autopay payment|(amex|american express|chase|citi|capital one|discover|synchrony|barclays|visa|mastercard) .*(pay|pmt|pago)/;
const RE_XFER = /\b(online |internal |mobile |web )?(transfer|xfer|trnsfr|transferencia|trf)\b|\b(to|from) (savings|checking)\b|entre cuentas/;
const RE_P2P = /\b(ath movil|athm|athmovil|zelle|venmo|cash app|paypal)\b/;
function detectSign(csv, map, fmt, accType){
  if (map.amount < 0) return 'neg';
  const v = csv.rows.map(r => ({ a: parseAmount(r[map.amount]), t: plain(r[map.desc]) })).filter(x => x.a);
  const pay = v.find(x => /payment thank you|pago recibido|gracias por su pago|autopay payment/.test(x.t));
  if (pay) return pay.a < 0 ? 'pos' : 'neg';
  return accType === 'card' && v.filter(x => x.a > 0).length > v.length / 2 ? 'pos' : 'neg';
}
const NOISE = /\b(pos|purchase|debit card|checkcard|check card|visa|compra|card purchase|recurring|sq|tst|pp|authorized on|ending in|con tarjeta|x+)\b/g;
const cleanDesc = s => { const p = plain(s), c = p.replace(/\b[a-z]*\d[a-z0-9]*\b/g, ' ').replace(NOISE, ' ').replace(/\s+/g, ' ').trim(); return c || p; };
const merchantKey = s => cleanDesc(s).split(' ').slice(0, 3).join(' ');
const HINTS = [
  ['Compras de Comida Supermercado', 'econo|supermercados?|pueblo|selectos|supermax|super max|ralphs|walmart|wal mart|wm supercenter|sams|sam s club|costco|aldi|publix|kroger|heb|grocery|colmado|amigo'],
  ['Compra de Comida Fastfoods', 'mcdonald s|mcdonalds|burger king|wendy s|wendys|church s|popeyes|kfc|taco bell|subway|domino s|dominos|pizza hut|little caesars|chick fil|panda express|starbucks|dunkin|krispy kreme|el meson|sonic'],
  ['Compra de Comida Restaurante', 'restaurant|restaurante|grill|chili s|chilis|applebee s|olive garden|longhorn|ihop|denny s|bistro|cafe|panaderia|bakery|uber eats|doordash'],
  ['Gasolina', 'puma|shell|texaco|gulf|total|esso|exxon|chevron|bp|ecomaxx|gas station|gasolina|gasolinera|garage'],
  ['Utilidades', 'luma|luma energy|acueductos|aaa|prasa|liberty|claro|t mobile|at t|verizon|internet'],
  ['Entretenimiento', 'netflix|spotify|hulu|disney|disney plus|hbo|max com|youtube|youtubepremium|apple com bill|prime video|caribbean cinemas|cinema|steam|playstation|xbox|nintendo'],
  ['Transporte', 'autoexpreso|auto expreso|uber|lyft|parking|estacionamiento|peaje|autozone|o reilly|advance auto|pep boys'],
  ['Compras Misc Casa', 'home depot|lowe s|lowes|national lumber|ikea|ace hardware|ferreteria|dollar tree|dollar general|family dollar|big lots'],
  ['Compras Misc Personal', 'amazon|amzn|ebay|temu|shein|target|best buy|walgreens|cvs|farmacia|pharmacy'],
  ['Ropa', 'marshalls|t j maxx|tj maxx|ross|old navy|gap|burlington|jcpenney|foot locker|nike|adidas|payless'],
  ['Deudas', 'student loan|auto loan|loan pmt|loan payment|prestamo|hipoteca|mortgage'],
  ['Educación', 'tuition|colegio|escuela|universidad|udemy|coursera']
].map(x => [x[0], new RegExp(' (' + x[1] + ') ')]);
function classifyTx(desc, dir, account, rules, names){
  const raw = ' ' + plain(desc) + ' ', cl = ' ' + cleanDesc(desc) + ' ';
  const rule = (rules || []).filter(r => r && r.match && (cl.includes(' ' + r.match + ' ') || raw.includes(' ' + r.match + ' '))).sort((a, b) => b.match.length - a.match.length)[0];
  const def = dir === 'out' ? 'expense' : account.type === 'card' ? 'skip' : 'income';
  const o = { kind: def, category: dir === 'out' ? 'Otro' : '', source: 'none', flag: '' };
  if (RE_CARDPAY.test(raw) || (account.type === 'card' && dir === 'in' && /\b(payment|pago|autopay)\b/.test(raw))){ o.kind = 'transfer'; o.to = 'card'; o.source = 'auto'; }
  else if (RE_P2P.test(raw)){ const n = plain((names || {})[account.owner === 'Esposa' ? 'yo' : 'esposa']); if (n.length > 2 && raw.includes(' ' + n.split(' ')[0] + ' ')){ o.kind = 'transfer'; o.source = 'auto'; } else o.flag = 'Revisa: ¿pago a otra persona o entre ustedes?'; }
  else if (RE_XFER.test(raw)){ o.kind = 'transfer'; o.source = 'auto'; o.flag = 'Revisa: ¿es entre tus cuentas?'; }
  else if (dir === 'in' && account.type === 'card') o.flag = 'Parece reembolso: no se importa como ingreso';
  if (o.kind === 'expense'){ const h = HINTS.find(x => x[1].test(cl) || x[1].test(raw)); if (h){ o.category = h[0]; o.source = 'auto'; } }
  if (rule){ const ok = { out: ['expense', 'transfer', 'skip'], in: ['income', 'transfer', 'skip'] }[dir];
    if (rule.kind && ok.includes(rule.kind)){ o.kind = rule.kind; o.flag = ''; if (rule.kind !== 'transfer') delete o.to; o.source = 'rule'; }
    if (o.kind === 'expense' && rule.category){ o.category = rule.category; o.source = 'rule'; } }
  return o;
}
function buildTx(csv, map, cfg, account, rules, names){
  const seen = {}, tx = [], bad = [];
  csv.rows.forEach((r, i) => {
    const date = parseDate(r[map.date], cfg.dateFmt), desc = String(r[map.desc] || '').replace(/\s+/g, ' ').trim(); let c = null;
    if (map.amount >= 0){ c = parseAmount(r[map.amount]);
      if (c != null){ const td = map.type >= 0 ? typeDir(r[map.type]) : null; if (td) c = td === 'in' ? Math.abs(c) : -Math.abs(c); else if (cfg.sign === 'pos') c = -c; } }
    else { const d = Math.abs(parseAmount(r[map.debit]) || 0), k = Math.abs(parseAmount(r[map.credit]) || 0); c = d || k ? k - d : null; }
    if (!date || !c){ bad.push({ row: i, text: r.join(' · ').slice(0, 90) }); return; }
    const dir = c < 0 ? 'out' : 'in', base = [account.id, date, dir, Math.abs(c), hash(plain(desc))].join(':');
    seen[base] = (seen[base] || 0) + 1;
    tx.push(Object.assign({ ref: 'csv:' + base + ':' + seen[base], date, dir, cents: Math.abs(c), desc: desc || 'Sin descripción', key: merchantKey(desc) || 'sin descripcion' }, classifyTx(desc, dir, account, rules, names)));
  });
  return { tx, bad };
}
// El pago de una deuda que ya es un pago fijo debe confirmarlo, no quedar como transferencia suelta.
function toItems(tx, account, data){
  const subs = data.subscriptions || [], linked = (data.debts || []).map(d => linkedSub(d, subs)).filter(Boolean);
  return tx.filter(t => t.kind !== 'skip').map(t => {
    const it = { ref: t.ref, kind: t.kind, date: t.date, name: t.desc.slice(0, 80), amount: t.cents / 100, category: t.category || '', paidBy: account.owner, account: account.label, from: '', to: '' };
    if (t.kind === 'transfer'){
      const s = t.dir === 'out' && linked.find(s => activeIn(s, t.date.slice(0, 7)) && Math.abs(cents(s.amount) - t.cents) <= Math.max(100, t.cents * 0.02));
      if (s && !((s.confirmations || {})[t.date.slice(0, 7)])){ it.kind = 'expense'; it.category = s.category || 'Deudas'; it.note = 'Pago de deuda enlazado a tu pago fijo'; return it; }
      const other = t.to === 'card' ? (account.type === 'card' ? 'Cuenta de banco' : 'Tarjeta') : 'Otra cuenta';
      it.from = t.dir === 'out' ? account.label : other; it.to = t.dir === 'out' ? other : account.label;
    }
    return it;
  });
}
const slug = s => plain(s).replace(/ /g, '-') || 'cuenta';

const calc = { cents, isoOf, addDays, addMonths, diffDays, dateIn, validIso, occurrences, baseOccurrenceDays, balanceInfo, cashEvents, allocate, cashPlan, simulate, nonAmortising, nextDue, planStart,
  variableIncome, incomeMonths, suggestExtra, split, whoPays, decodeBytes, parseDelimited, detectDelimiter, parseDate, parseAmount, readCsv, guessMap, detectSign, classifyTx, buildTx, toItems, merchantKey, cleanDesc, slug, monthly };
if (typeof module !== 'undefined' && module.exports) module.exports = calc;
if (typeof document === 'undefined') return;

/* ===================== PANTALLA ===================== */
const ui = { tab: 'cobros', dirty: false, edit: null, open: {}, csv: null, sent: {}, msg: '' };
const D = () => root.PF.data;
const S = () => D().planSettings || {};
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = c => (c < 0 ? '-' : '') + '$' + (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const WD = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'], MO = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MOL = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const dl = iso => WD[new Date(utc(iso)).getUTCDay()] + ' ' + Number(iso.slice(8)) + ' ' + MO[Number(iso.slice(5, 7)) - 1];
const ml = ym => MOL[Number(ym.slice(5)) - 1] + ' ' + ym.slice(0, 4);
const today = () => isoOf(new Date());
const nameOf = p => { const n = S().names || {}; return p === 'Yo' ? n.yo || 'Yo' : p === 'Esposa' ? n.esposa || 'Esposa' : 'Compartido'; };
const uid = p => p + Date.now() + Math.random().toString(36).slice(2, 6);
const opts = (l, v) => l.map(o => `<option value="${esc(o[0])}"${String(o[0]) === String(v == null ? '' : v) ? ' selected' : ''}>${esc(o[1])}</option>`).join('');
const people = () => [['Yo', nameOf('Yo')], ['Esposa', nameOf('Esposa')], ['Compartido', 'Compartido']];
const setS = patch => { D().planSettings = Object.assign({}, S(), patch); };
// catRules es un mapa { comercio: {category, kind} }; null = regla borrada (así se sincroniza por clave).
const rulesOf = () => Object.entries(D().catRules || {}).filter(x => x[1]).map(x => Object.assign({ match: x[0] }, x[1]));
const val = v => has(v) ? esc(v) : '';
const chip = p => `<span class="fp-chip">${esc(nameOf(p))}</span>`;
const det = (key, title, body) => `<details class="fp-det" data-det="${esc(key)}"${ui.open[key] ? ' open' : ''}><summary>${title}</summary><div>${body}</div></details>`;
const hero = (label, big, sub, cls) => `<div class="fp-hero"><p class="fp-lab">${label}</p><p class="fp-big ${cls || ''}">${big}</p><p class="fp-sub">${sub}</p></div>`;
const warn = (t, cls) => `<p class="fp-note ${cls || 'bad'}">${t}</p>`;
const field = (label, html, cls) => `<label class="fp-f ${cls || ''}"><span>${label}</span>${html}</label>`;
const num = (n, v, ph, req) => `<input type="number" inputmode="decimal" step="0.01" min="0" name="${n}" value="${val(v)}" placeholder="${ph || '0.00'}"${req ? ' required' : ''}>`;

const CSS = `
#finanzasPlus{--fp-r:16px;font-family:var(--body);color:var(--ink);max-width:900px;margin:0 auto}
#finanzasPlus *{box-sizing:border-box}
.fp-tabs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;background:var(--surface);border:1px solid var(--line);border-radius:999px;padding:4px;margin:0 0 14px}
.fp-tabs button{border:0;background:none;color:var(--muted);font:600 14px var(--body);border-radius:999px;min-height:44px;padding:0 4px;cursor:pointer}
.fp-tabs button[aria-selected=true]{background:var(--gold);color:var(--on-accent)}
.fp-card{background:var(--surface);border:1px solid var(--line);border-radius:var(--fp-r);padding:16px;margin:0 0 14px}
.fp-card h3{font:650 18px var(--display);margin:0 0 10px;color:var(--ink)}
.fp-lab{margin:0;color:var(--muted);font-size:14px}.fp-big{font:800 clamp(34px,10vw,46px)/1.08 var(--display);letter-spacing:-.02em;margin:4px 0 6px;overflow-wrap:anywhere}
.fp-big.bad,.fp-bad{color:var(--rust)}.fp-big.date{text-transform:capitalize}.fp-sub{margin:0;font-size:14px;color:var(--muted)}.fp-sub b{color:var(--ink)}#finanzasPlus .fp-bad{color:var(--rust)}
.fp-note{font-size:14px;margin:10px 0 0;padding:10px 12px;border-radius:12px;background:var(--surface-2);border:1px solid var(--line);color:var(--ink)}
.fp-note.bad{border-color:var(--rust)}
.fp-btn{border:0;border-radius:12px;min-height:46px;padding:0 16px;font:700 14.5px var(--body);background:var(--gold);color:var(--on-accent);cursor:pointer}
.fp-btn.sec{background:var(--btn2);color:var(--ink)}.fp-btn.lite{background:none;color:var(--muted);border:1px solid var(--line)}.fp-btn:disabled{opacity:.5}
.fp-btns{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}.fp-btns .fp-btn{flex:1 1 auto}
.fp-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.fp-f{display:flex;flex-direction:column;justify-content:flex-end;gap:4px;font-size:13px;color:var(--muted);min-width:0}
.fp-f.w{grid-column:1/-1}.fp-f input,.fp-f select,.fp-g select,.fp-g input{width:100%;min-width:0;padding:0 10px;min-height:46px}
.fp-check{display:flex;gap:10px;align-items:center;font-size:14px;min-height:44px;margin-top:6px}.fp-check input{width:22px;height:22px;flex:none;accent-color:var(--gold)}
.fp-row{display:flex;gap:10px;justify-content:space-between;align-items:baseline;padding:9px 0;border-top:1px solid var(--line);font-size:14.5px}.fp-row:first-child{border-top:0}
.fp-row>div:first-child{min-width:0;overflow-wrap:anywhere}.fp-row small{display:block;color:var(--muted);font-size:12.5px}.fp-row b{white-space:nowrap;font-weight:700}.fp-r{text-align:right;white-space:nowrap}
.fp-chip{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:1px 8px;font-size:12px;color:var(--muted);white-space:nowrap}
.fp-det{margin-top:10px;border-top:1px solid var(--line)}.fp-det>summary{cursor:pointer;min-height:44px;display:flex;align-items:center;font-weight:600;font-size:14.5px;color:var(--gold);list-style:none}
.fp-det>summary::-webkit-details-marker{display:none}.fp-det>summary::after{content:'+';margin-left:auto;font-size:20px}.fp-det[open]>summary::after{content:'−'}
.fp-chart{position:relative;margin:12px 0 0;touch-action:pan-y}.fp-chart svg{display:block;width:100%;height:150px}.fp-tip{position:absolute;top:0;pointer-events:none;background:var(--ink);color:var(--paper);font-size:12.5px;border-radius:8px;padding:4px 8px;white-space:nowrap}
.fp-axis{display:flex;justify-content:space-between;font-size:12px;color:var(--muted)}
.fp-pay{border:1px solid var(--line);border-radius:14px;padding:12px;margin-top:10px}.fp-pay .top{display:flex;justify-content:space-between;gap:8px;font-weight:650;font-size:15px}
.fp-pay ul{margin:6px 0 0;padding:0;list-style:none;font-size:13.5px;color:var(--muted)}.fp-pay li{display:flex;justify-content:space-between;gap:8px;padding:3px 0}
.fp-strat{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}.fp-strat button{border:1px solid var(--line);background:var(--surface);color:var(--ink);border-radius:12px;padding:8px 4px;font:600 13px var(--body);cursor:pointer;min-height:64px}
.fp-strat button[aria-pressed=true]{border-color:var(--gold);box-shadow:inset 0 0 0 1px var(--gold)}.fp-strat small{display:block;color:var(--muted);font-weight:500;font-size:12px;margin-top:2px}
.fp-steps{list-style:none;margin:0;padding:0}.fp-steps li{display:flex;gap:10px;padding:10px 0;border-top:1px solid var(--line);font-size:14.5px}.fp-steps li:first-child{border-top:0}.fp-steps i{font-style:normal;flex:none;width:26px;height:26px;border-radius:50%;background:var(--surface-2);display:grid;place-items:center;font-weight:700;font-size:13px}.fp-steps li.ok i{background:var(--gold-dk);color:var(--on-accent)}
.fp-steps small{display:block;color:var(--muted);font-size:13px}
.fp-bar{position:relative;height:12px;border-radius:4px;background:var(--surface-2);display:flex;gap:2px;margin-top:6px}.fp-bar i{display:block;height:100%;background:var(--gold);border-radius:0 4px 4px 0}
.fp-bar i.as,.fp-key i.as{background:repeating-linear-gradient(45deg,var(--gold) 0 2px,transparent 2px 5px)}.fp-bar u{position:absolute;top:-3px;bottom:-3px;width:2px;background:var(--ink)}
.fp-key{display:flex;gap:12px;flex-wrap:wrap;font-size:12.5px;color:var(--muted);margin:0 0 8px}.fp-key i{display:inline-block;width:14px;height:10px;background:var(--gold);border-radius:2px;margin-right:5px}.fp-key u{display:inline-block;width:2px;height:12px;background:var(--ink);margin-right:5px;vertical-align:-2px}
.fp-g{padding:12px 0;border-top:1px solid var(--line)}.fp-g .top{display:flex;justify-content:space-between;gap:8px;font-size:14.5px;font-weight:600}.fp-g .top>span:first-child{overflow-wrap:anywhere;min-width:0}.fp-g .sel{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px;margin-top:8px}.fp-g small{color:var(--muted);font-size:12.5px;font-weight:500}
.fp-card>.fp-det:first-child{border-top:0;margin-top:0}.fp-note+.fp-row,.fp-sub+.fp-row,.fp-sub+.fp-g{margin-top:8px;border-top:0}.fp-pay .fp-btn{padding:0 10px;font-size:14px}
.fp-legal{font-size:12px;color:var(--muted);text-align:center;margin:4px 0 14px}
@media(min-width:800px){.fp-grid.four{grid-template-columns:repeat(4,minmax(0,1fr))}.fp-grid.three{grid-template-columns:repeat(3,minmax(0,1fr))}}`;

/* ---- Cobros ---- */
function stepsCard(plan){
  const d = D(), s1 = plan.bal.any, s2 = (d.recurringIncomes || []).length > 0, s3 = (d.debts || []).length > 0;
  if (s1 && s2 && (s3 || ui.tab === 'cobros')) return '';
  const li = (ok, n, t, s, act) => `<li class="${ok ? 'ok' : ''}"><i>${ok ? '✓' : n}</i><div><b>${t}</b><small>${s}</small>${ok || !act ? '' : `<button type="button" class="fp-btn sec" style="margin-top:8px" data-act="${act[0]}">${act[1]}</button>`}</div></li>`;
  return `<div class="fp-card"><h3>Para empezar, escribe 3 cosas</h3><ol class="fp-steps">
    ${li(s1, 1, 'El saldo de hoy', 'Lo que hay ahora mismo en tu cuenta. Si quieres, también la de ella.', ui.tab === 'cobros' ? null : ['tab-cobros', 'Escribir saldo'])}
    ${li(s2, 2, 'Los cobros fijos de los dos', 'Cuánto llega, cada cuánto y qué día.', ['go-ingresos', 'Añadir cobros'])}
    ${li(s3, 3, 'Las deudas', 'Balance, interés (APR) y pago mínimo de cada una. Están en tu estado de cuenta.', ui.tab === 'deudas' ? null : ['tab-deudas', 'Añadir deudas'])}</ol></div>`;
}
function balanceForm(plan){
  const b = S().balances || {}, n = S().names || {};
  return `<form data-form="balance"><div class="fp-grid">
    ${field('Tu cuenta', `<input type="number" inputmode="decimal" step="0.01" name="Yo" value="${val(b.Yo)}" placeholder="0.00">`)}
    ${field('Cuenta de ' + esc(n.esposa || 'tu esposa') + ' (opcional)', `<input type="number" inputmode="decimal" step="0.01" name="Esposa" value="${val(b.Esposa)}" placeholder="0.00">`)}
    ${field('Cuenta compartida (opcional)', `<input type="number" inputmode="decimal" step="0.01" name="Compartido" value="${val(b.Compartido)}" placeholder="0.00">`)}
    ${field('Saldo del día', `<input type="date" name="date" max="${today()}" value="${today()}" required>`)}
    ${field('Cojín: no bajar de', num('cushion', S().cushion), 'w')}
    ${field('Tu nombre (opcional)', `<input type="text" name="nyo" maxlength="20" value="${esc(n.yo || '')}" placeholder="Yo">`)}
    ${field('Nombre de tu esposa (opcional)', `<input type="text" name="nesposa" maxlength="20" value="${esc(n.esposa || '')}" placeholder="Esposa">`)}</div>
    <div class="fp-btns"><button class="fp-btn">Guardar saldo</button></div></form>`;
}
function chart(plan){
  const W = 600, H = 150, d = plan.days, v = d.map(x => x.bal).concat(0, plan.cushion), lo = Math.min.apply(null, v), hi = Math.max.apply(null, v), sp = (hi - lo) || 1;
  const x = i => 6 + i * (W - 12) / (d.length - 1), y = c => 10 + (hi - c) * (H - 20) / sp;
  let p = 'M' + x(0) + ' ' + y(d[0].bal); for (let i = 1; i < d.length; i++) p += 'H' + x(i).toFixed(1) + 'V' + y(d[i].bal).toFixed(1);
  const li = d.indexOf(plan.lowest), c = y(plan.cushion);
  return `<div class="fp-chart" data-chart role="img" aria-label="Saldo proyectado por 45 días. El más bajo: ${money(plan.lowest.bal)} el ${dl(plan.lowest.date)}"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <line x1="0" x2="${W}" y1="${c}" y2="${c}" stroke="var(--muted)" stroke-dasharray="5 5" vector-effect="non-scaling-stroke"/>
    ${lo < 0 ? `<line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="var(--rust)" vector-effect="non-scaling-stroke"/>` : ''}
    <path d="${p}" fill="none" stroke="var(--gold)" stroke-width="2" vector-effect="non-scaling-stroke"/>
    <line data-cur x1="0" x2="0" y1="0" y2="${H}" stroke="var(--ink)" vector-effect="non-scaling-stroke" opacity="0"/></svg>
    <span style="position:absolute;width:10px;height:10px;border-radius:50%;background:var(--rust);border:2px solid var(--surface);box-sizing:content-box;left:calc(${x(li) / W * 100}% - 7px);top:${y(plan.lowest.bal) - 7}px"></span><span class="fp-tip" data-tip hidden></span></div>
    <div class="fp-axis"><span>${dl(d[0].date)}</span><span>${plan.cushion ? '- - cojín ' + money(plan.cushion) + ' · ' : ''}● día más bajo</span><span>${dl(d[d.length - 1].date)}</span></div>`;
}
function fixList(){
  const d = D(), inc = d.recurringIncomes || [], subs = d.subscriptions || [];
  if (!inc.length && !subs.length) return '';
  const row = (it, k) => `<div class="fp-g"><div class="top"><span>${esc(it.name)}</span><span>${money(cents(it.amount))}</span></div><div class="sel">
    <select data-assign="${k}" data-id="${esc(it.id)}" aria-label="Quién: ${esc(it.name)}">${opts(people(), k === 'inc' ? receiver(it) : who(it.paidBy || ((d.debts || []).find(x => x.linkedSubId === it.id) || {}).owner))}</select>
    ${it.frequency === 'biweekly' ? `<input type="date" data-anchor="${k}" data-id="${esc(it.id)}" value="${esc(it.anchorDate || '')}" aria-label="Fecha de un ${k === 'inc' ? 'cobro' : 'pago'} real de ${esc(it.name)}">` : '<span></span>'}</div>
    ${needsAnchor(it) ? `<small>Quincenal: pon la fecha de un ${k === 'inc' ? 'cobro' : 'pago'} real para que las próximas salgan exactas.</small>` : ''}</div>`;
  return det('fix', 'Quién cobra y quién paga', inc.map(i => row(i, 'inc')).join('') + subs.map(s => row(s, 'sub')).join(''));
}
function vCobros(plan){
  const s = S(), head = stepsCard(plan);
  if (!plan.bal.any) return head + `<div class="fp-card"><h3>Saldo de hoy</h3>${balanceForm(plan)}</div>` + (fixList() ? `<div class="fp-card">${fixList()}</div>` : '');
  const age = diffDays(plan.bal.date, today()), nx = plan.next, noInc = !nx;
  const short = plan.lowFar.bal < 0, under = !short && plan.safe < 0;
  const h = short || under
    ? hero(short ? 'Te van a faltar' : 'Bajas del cojín por', money(short ? -plan.lowFar.bal : -plan.safe), `El punto más bajo es el <b>${dl(plan.lowFar.date)}</b>: ${money(plan.lowFar.bal)}. ${short ? 'El dinero deja de alcanzar el <b>' + dl(plan.firstNeg) + '</b>. Mueve un pago, adelanta dinero o baja gastos antes de ese día.' : 'Todo se paga, pero con menos cojín del que pediste.'}`, 'bad')
    : hero('Libre para gastar', money(plan.safe), nx ? `Hasta el próximo cobro: <b>${dl(nx.date)}</b>, ${esc(nx.name)} (${esc(nameOf(nx.who))}, ${money(nx.amount)}).` : 'No veo cobros en los próximos días.');
  let o = head + `<div class="fp-card">${h}
    <p class="fp-sub" style="margin-top:8px">${short || under ? 'Esto todavía no cuenta comida ni gasolina.' : 'Ya descontados los pagos fijos, mínimos y cojín. De aquí salen comida, gasolina y lo demás.'}</p>
    ${age > 3 ? warn(`Este saldo es de hace ${age} días. Escríbelo de nuevo para que el número sirva.`) : ''}
    ${noInc ? warn('Faltan tus cobros fijos. Sin ellos solo se ven los pagos.') : ''}
    ${plan.overdue.length ? warn(`${plan.overdue.length} pago(s) ya vencieron este mes sin confirmar (${money(sum(plan.overdue, e => e.amount))}): ${esc(plan.overdue.map(e => e.name).join(', '))}. Cuento con que faltan por pagar. Si ya los pagaste, confírmalos en Pagos o en Deudas. Si los pagas ahora, escribe también el saldo nuevo.`) : ''}
    ${chart(plan)}
    <p class="fp-sub" style="margin-top:8px">Día más bajo en 45 días: <b>${dl(plan.lowest.date)}</b>, con <b class="${plan.lowest.bal < plan.cushion ? 'fp-bad' : ''}">${money(plan.lowest.bal)}</b>.</p>
    ${plan.people ? Object.keys(plan.people).map(p => plan.people[p].bal < 0 ? warn(`${p === 'Yo' ? 'Tu cuenta' : p === 'Compartido' ? 'La cuenta compartida' : 'La cuenta de ' + esc(nameOf(p) === 'Esposa' ? 'tu esposa' : nameOf(p))} quedaría en negativo desde el ${dl(plan.people[p].neg)} (lo peor: ${money(plan.people[p].bal)} el ${dl(plan.people[p].date)}). Pasen dinero a esa cuenta antes.`) : '').join('') : ''}
    ${det('saldo', 'Actualizar saldo (' + money(plan.bal.total) + ' al ' + dl(plan.bal.date) + ')', balanceForm(plan) +
      (plan.incomeToday ? `<label class="fp-check"><input type="checkbox" data-set="incomeTodayPending" ${s.incomeTodayPending === plan.bal.date ? 'checked' : ''}>El cobro del ${dl(plan.bal.date)} todavía no está en ese saldo</label>` : '') +
      `<label class="fp-check"><input type="checkbox" data-set="countOverdue" ${s.countOverdue !== false ? 'checked' : ''}>Contar los pagos vencidos sin confirmar</label>
       <label class="fp-check"><input type="checkbox" data-set="includeUncertain" ${s.includeUncertain ? 'checked' : ''}>Contar ingresos que no son seguros</label>`)}</div>`;
  const list = (l) => `<ul>${l.map(x => `<li><span>${esc(x.name)}${x.partial ? ' (parte)' : ''} · ${x.overdue ? 'vencido' : dl(x.date)} · ${esc(nameOf(x.who))}</span><span>${money(x.amount)}</span></li>`).join('')}</ul>`;
  o += `<div class="fp-card"><h3>De cada cobro, aparta</h3>
    ${plan.now.set.length ? `<div class="fp-pay"><div class="top"><span>Del saldo que ya tienes</span><span>${money(plan.now.total)}</span></div>${list(plan.now.set)}</div>` : ''}
    ${plan.paychecks.map(p => `<div class="fp-pay"><div class="top"><span>${dl(p.date)} · ${esc(p.name)}${p.approx ? ' (fecha aprox.)' : ''}</span><span>${money(p.amount)}</span></div>
      <p class="fp-sub">Lo recibe ${esc(nameOf(p.who))}. ${p.set.length ? `Aparta <b>${money(p.setTotal)}</b> y quedan <b>${money(p.free)}</b> libres.` : `Quedan <b>${money(p.free)}</b> libres.`}</p>${p.set.length ? list(p.set) : ''}</div>`).join('') || '<p class="fp-sub">Añade tus cobros fijos en Ingresos para ver el plan de cada uno.</p>'}
    ${plan.uncertain.length ? `<p class="fp-note">Sin contar, porque no son seguros: ${esc(plan.uncertain.map(u => u.name + ' ' + dl(u.date)).join(', '))}.</p>` : ''}</div>`;
  o += `<div class="fp-card"><h3>Calendario de 45 días</h3>${plan.days.filter(d => d.events.length).slice(0, ui.open.cal ? 99 : 6).map(d => d.events.map((e, i) => `<div class="fp-row"><div>${esc(e.name)}<small>${dl(d.date)} · ${e.type === 'in' ? 'recibe' : 'paga'} ${esc(nameOf(e.who))}${e.overdue ? ' · vencido' : ''}${e.paid ? ' · pagado' : ''}</small></div><div class="fp-r"><b>${e.type === 'in' ? '+' : '-'}${money(e.amount)}</b>${i === d.events.length - 1 ? `<small class="${d.bal < plan.cushion ? 'fp-bad' : ''}">quedan ${money(d.bal)}</small>` : ''}</div></div>`).join('')).join('') || '<p class="fp-sub">No hay cobros ni pagos en estos días.</p>'}
    ${plan.days.filter(d => d.events.length).length > 6 ? `<div class="fp-btns"><button type="button" class="fp-btn sec" data-act="cal">${ui.open.cal ? 'Ver menos' : 'Ver los 45 días'}</button></div>` : ''}${fixList()}</div>`;
  return o;
}

/* ---- Deudas ---- */
function debtForm(d){
  const subs = D().subscriptions || [], used = (D().debts || []).filter(x => x.id !== d.id).map(x => x.linkedSubId);
  return `<form data-form="debt" data-id="${esc(d.id || '')}"><div class="fp-grid">
    ${field('Nombre', `<input type="text" name="name" maxlength="60" required value="${esc(d.name || '')}" placeholder="Ej. Tarjeta 1">`, 'w')}
    ${field('De quién es', `<select name="owner">${opts(people(), d.owner || 'Yo')}</select>`)}
    ${field('Balance', num('balance', d.balance, '', true))}
    ${field('APR % (en tu estado)', `<input type="number" inputmode="decimal" step="0.001" min="0" max="999" name="apr" value="${val(d.apr)}" placeholder="Si no sabes, vacío">`)}
    ${field('Pago mínimo al mes', num('minimum', d.minimum))}
    ${field('Día de pago', `<input type="number" inputmode="numeric" min="1" max="31" name="dueDay" value="${val(d.dueDay)}" placeholder="1 a 31">`)}
    ${field('Balance al día', `<input type="date" name="asOf" max="${today()}" value="${esc(d.asOf || today())}">`)}
    ${field('¿Ya es un pago fijo del app?', `<select name="linkedSubId"><option value="">No, cuéntalo aparte</option>${opts(subs.filter(s => !used.includes(s.id)).map(s => [s.id, s.name + ' · ' + money(cents(s.amount))]), d.linkedSubId)}</select>`, 'w')}
    ${field('APR de promoción % (opcional)', `<input type="number" inputmode="decimal" step="0.001" min="0" name="promoApr" value="${val(d.promoApr)}" placeholder="Ej. 0">`)}
    ${field('La promoción termina', `<input type="date" name="promoUntil" value="${esc(d.promoUntil || '')}">`)}</div>
    <p class="fp-note bad" data-err hidden></p>
    <div class="fp-btns"><button class="fp-btn">Guardar deuda</button><button type="button" class="fp-btn lite" data-act="cancel">Cancelar</button></div></form>`;
}
function vDeudas(plan){
  const d = D(), s = S(), t = today(), all = d.debts || [], live = all.filter(x => cents(x.balance) > 0), ready = live.filter(debtReady), subs = d.subscriptions || [];
  let o = '';
  if (ui.edit) return `<div class="fp-card"><h3>${ui.edit === 'new' ? 'Añadir deuda' : 'Editar deuda'}</h3>${debtForm(all.find(x => x.id === ui.edit) || {})}</div>`;
  if (!all.length) return stepsCard(plan) + `<div class="fp-card"><h3>Añadir deuda</h3>${debtForm({})}</div>`;
  const strat = ['avalanche', 'snowball', 'min'].includes(s.strategy) ? s.strategy : 'avalanche', sp = split(d, s, t);
  const extra = sp.mode === 'fixed' ? sp.extra : Math.max(0, cents(s.extra)), start = planStart(ready, d, t);
  const R = { avalanche: simulate(ready, 'avalanche', extra, start), snowball: simulate(ready, 'snowball', extra, start), min: simulate(ready, 'min', 0, start) }, r = R[strat], total = sum(live, x => cents(x.balance));
  if (ready.length){
    const cmp = strat === 'min' ? '' : r.never ? '' : R.min.never ? ' Pagando solo mínimos no terminarían nunca.' : ` Ahorras <b>${money(R.min.interest - r.interest)}</b> en intereses y <b>${R.min.months - r.months} meses</b> contra pagar solo mínimos.`;
    o += `<div class="fp-card">${r.never ? hero('Libres de deuda', 'Así, nunca', 'Con estos pagos el balance no llega a cero ni en 50 años. Hay que poner más dinero al mes o conseguir un interés más bajo.', 'bad')
      : hero('Libres de deuda', ml(r.endYm), `Deben <b>${money(total)}</b> hoy. Intereses desde ahora: <b>${money(r.interest)}</b>.${cmp}`, 'date')}
      ${live.length > ready.length ? warn(`No incluye ${esc(live.filter(x => !debtReady(x)).map(x => x.name).join(', '))}: falta el APR o el pago mínimo.`) : ''}
      <div class="fp-strat" style="margin-top:14px" role="group" aria-label="Estrategia">${[['avalanche', 'Avalancha', 'interés más alto'], ['snowball', 'Bola de nieve', 'balance menor'], ['min', 'Solo mínimos', 'sin extra']].map(x => `<button type="button" data-strat="${x[0]}" aria-pressed="${strat === x[0]}">${x[1]}<small>${x[2]}</small><small>${R[x[0]].never ? 'nunca' : money(R[x[0]].interest) + ' int.'}</small></button>`).join('')}</div>${!R.snowball.never && !R.avalanche.never && R.snowball.interest < R.avalanche.interest ? `<p class="fp-note">Por las promociones que vencen, en tu caso la bola de nieve sale más barata.</p>` : ''}</div>`;
    const wp = whoPays(ready, r.first, sp.yo), rows = wp.sort((a, b) => b.extra - a.extra);
    o += `<div class="fp-card"><h3>El próximo pago de cada deuda</h3>${rows.map(x => { const db = ready.find(z => z.id === x.id), ls = linkedSub(db, subs), nd = nextDue(db, t, ls);
      return `<div class="fp-row"><div>${esc(x.name)}<small>${nd ? 'vence ' + dl(nd) + ' · ' : ''}${x.extra ? 'mínimo ' + money(x.min) + ' + extra ' + money(x.extra) : 'solo el mínimo'}</small><small>${x.yo ? esc(nameOf('Yo')) + ' ' + money(x.yo) : ''}${x.yo && x.esposa ? ' · ' : ''}${x.esposa ? esc(nameOf('Esposa')) + ' ' + money(x.esposa) : ''}</small></div><b>${money(x.total)}</b></div>`; }).join('')}
      <div class="fp-row"><div><b>Total</b><small>${esc(nameOf('Yo'))} ${money(sum(wp, x => x.yo))} · ${esc(nameOf('Esposa'))} ${money(sum(wp, x => x.esposa))}</small></div><b>${money(sum(wp, x => x.total))}</b></div>
      ${r.order.length > 1 ? `<p class="fp-lab" style="margin-top:12px">Orden en que se saldan</p>${r.order.map((x, i) => `<div class="fp-row"><div>${i + 1}. ${esc(x.name)}</div><span class="fp-r">${ml(x.ym)}</span></div>`).join('')}` : ''}
      ${det('meses', 'Ver mes por mes', r.rows.slice(0, 60).map(x => `<div class="fp-row"><div>${ml(x.ym)}<small>pagan ${money(x.paid)}</small></div><span class="fp-r">deben ${money(x.left)}</span></div>`).join('') + (r.rows.length > 60 ? '<p class="fp-sub">Se muestran los primeros 60 meses.</p>' : ''))}</div>`;
    const g = suggestExtra(d, s, t, plan);
    o += `<div class="fp-card"><h3>Dinero extra al mes</h3><form data-form="extra"><div class="fp-grid">
      ${field('Cómo lo reparten', `<select name="splitMode" data-split>${opts([['income', 'Según lo que gana cada uno'], ['half', 'Mitad y mitad'], ['fixed', 'Cantidad fija cada uno']], sp.mode)}</select>`, 'w')}
      ${sp.mode === 'fixed' ? field('Pone ' + esc(nameOf('Yo')), num('fixedYo', s.fixedYo)) + field('Pone ' + esc(nameOf('Esposa')), num('fixedEsposa', s.fixedEsposa)) : field('Extra entre los dos', num('extra', s.extra), 'w')}</div>
      ${sp.mode === 'income' ? `<p class="fp-sub" style="margin-top:8px">${sp.noData ? 'Sin cobros anotados: por ahora va a la mitad.' : `Reparto: ${esc(nameOf('Yo'))} ${Math.round(sp.yo * 100)}% · ${esc(nameOf('Esposa'))} ${100 - Math.round(sp.yo * 100)}%.${sp.one ? ' Solo veo cobros de uno; revisa "Quién cobra" en Cobros.' : ''}`}</p>` : ''}
      <div class="fp-btns"><button class="fp-btn">Calcular</button></div></form>
      ${g.enough ? (g.extra > 0 ? `<p class="fp-note">Estimado: podrían poner cerca de <b>${money(g.extra)}</b> extra al mes.</p>` : warn('Estimado: hoy no sobra dinero para un extra. Primero hay que cubrir lo fijo y el cojín.')) +
        det('sug', 'Cómo sale ese estimado', [['Cobros seguros al mes', g.income], ['Pagos fijos', -g.commit], ['Mínimos aparte', -g.mins], ['Gasto variable promedio, 3 meses', -g.spend], ['Meta de ahorro', -g.saving], ['Para completar el cojín', -g.gap], ['Sobra', g.raw]].map(x => `<div class="fp-row"><div>${x[0]}</div><b>${money(x[1])}</b></div>`).join(''))
        + (g.extra > 0 && sp.mode !== 'fixed' ? `<div class="fp-btns"><button type="button" class="fp-btn sec" data-act="use-extra" data-v="${g.extra / 100}">Usar ${money(g.extra)}</button></div>` : '')
        : `<p class="fp-note">Para sugerirte un extra me falta: ${esc(g.missing.join(', '))}.</p>`}</div>`;
  } else if (live.length) o += `<div class="fp-card">${hero('Deben hoy', money(total), 'Falta el APR o el pago mínimo para calcular cuándo terminan. Está en el estado de cuenta.')}</div>`;
  const ym = t.slice(0, 7);
  o += `<div class="fp-card"><h3>Sus deudas</h3>${all.map(x => { const ls = linkedSub(x, subs), na = nonAmortising(x, t), dup = !ls && cents(x.balance) > 0 && subs.find(q => !all.some(z => z.linkedSubId === q.id) && activeIn(q, ym) && (plain(q.name) === plain(x.name) || (has(x.minimum) && cents(q.amount) === cents(x.minimum) && (q.frequency || 'monthly') === 'monthly' && Number(q.payDay) === Number(x.dueDay)))), ok = (x.confirmations || {})[ym];
    return `<div class="fp-pay"><div class="top"><span>${esc(x.name)} ${chip(who(x.owner))}</span><span>${money(cents(x.balance))}</span></div>
      <p class="fp-sub">${has(x.apr) ? Number(x.apr) + '% APR' : '<b class="fp-bad">Falta el APR</b>'}${has(x.promoApr) && x.promoUntil >= t ? ` · promo ${Number(x.promoApr)}% hasta ${dl(x.promoUntil)} ${x.promoUntil.slice(0, 4)}` : ''} · ${has(x.minimum) ? 'mínimo ' + money(cents(x.minimum)) : '<b class="fp-bad">falta el mínimo</b>'}${has(x.dueDay) ? ' · día ' + Number(x.dueDay) : ls ? '' : ' · <b class="fp-bad">falta el día</b>'}${x.asOf ? ' · balance al ' + dl(x.asOf) : ''}</p>
      ${ls ? `<p class="fp-sub">Enlazada a tu pago fijo "${esc(ls.name)}": se cuenta una sola vez y se confirma en Pagos.${has(x.minimum) && Math.abs(monthly(ls) - cents(x.minimum)) > 100 ? ` Ojo: el pago fijo es de ${money(monthly(ls))} al mes y el mínimo de ${money(cents(x.minimum))}.` : ''}</p>` : x.linkedSubId ? warn('El pago fijo enlazado ya no existe. Edita la deuda.') : ''}
      ${na ? warn(na.when === 'now' ? `El mínimo no cubre el interés (unos ${money(na.interest)} al mes). Pagando solo eso, la deuda no baja.` : `Cuando termine la promoción, el interés será de unos ${money(na.interest)} al mes y el mínimo no lo cubre.`) : ''}
      ${dup ? `<p class="fp-note">¿Es el mismo pago que "${esc(dup.name)}"? Enlázalo para no contarlo dos veces. <button type="button" class="fp-btn sec" style="margin-top:8px" data-act="link" data-id="${esc(x.id)}" data-sub="${esc(dup.id)}">Sí, enlazar</button></p>` : ''}
      ${x.asOf && cents(x.balance) > 0 && diffDays(x.asOf, t) > 35 ? '<p class="fp-note">Este balance tiene más de un mes. Actualízalo.</p>' : ''}
      <div class="fp-btns">${!ls && cents(x.balance) > 0 && has(x.dueDay) ? `<button type="button" class="fp-btn ${ok ? 'lite' : 'sec'}" data-act="paid" data-id="${esc(x.id)}">${ok ? '✓ Pagado en ' : 'Ya pagué '}${MOL[Number(ym.slice(5)) - 1]}</button>` : ''}<button type="button" class="fp-btn lite" data-act="edit" data-id="${esc(x.id)}">Editar</button><button type="button" class="fp-btn lite" data-act="del" data-id="${esc(x.id)}">Eliminar</button></div></div>`; }).join('')}
    <div class="fp-btns"><button type="button" class="fp-btn" data-act="new">+ Añadir deuda</button></div></div>
    <p class="fp-legal">Información, no consejo financiero. El banco calcula interés diario; el total real varía un poco.</p>`;
  return o;
}

/* ---- Entradas ---- */
function vEntradas(){
  const t = today(), M = incomeMonths(D(), t, 6), c = M[M.length - 1], v = variableIncome(D(), t), got = c.real + c.assumed;
  const any = M.some(m => m.expected || m.real);
  if (!any) return `<div class="fp-card">${hero('Entró este mes', money(0), 'Añade los cobros fijos de los dos y anota lo de DoorDash u otros trabajos cuando llegue.')}<div class="fp-btns"><button type="button" class="fp-btn" data-act="go-ingresos">Añadir ingresos</button></div></div>`;
  const mx = Math.max.apply(null, M.map(m => Math.max(m.expected, m.real + m.assumed))) || 1, pc = x => (x / mx * 100).toFixed(1) + '%';
  return `<div class="fp-card">${hero('Entró en ' + ml(c.ym).split(' ')[0], money(got), c.expected ? `Esperaban <b>${money(c.expected)}</b> fijo en todo el mes.` : 'No hay cobros fijos anotados.')}
    ${c.assumed ? `<p class="fp-note">${money(c.assumed)} se da por recibido porque ya pasó la fecha, no porque lo hayas confirmado. Compáralo con el banco.</p>` : ''}
    ${['Yo', 'Esposa', 'Compartido'].filter(p => c.people[p]).map(p => { const x = c.people[p]; return `<div class="fp-row"><div>${esc(nameOf(p))}<small>esperado ${money(x.expected)}</small></div><b>${money(x.real + x.assumed)}</b></div>`; }).join('')}</div>
    <div class="fp-card"><h3>Últimos 6 meses</h3><p class="fp-key"><span><i></i>anotado o confirmado</span><span><i class="as"></i>por fecha</span><span><u></u>esperado</span></p>
    ${M.slice().reverse().map(m => `<div class="fp-g"><div class="top"><span>${ml(m.ym)}</span><span>${money(m.real + m.assumed)}</span></div><div class="fp-bar">${m.real ? `<i style="width:${pc(m.real)}"></i>` : ''}${m.assumed ? `<i class="as" style="width:${pc(m.assumed)}"></i>` : ''}${m.expected ? `<u style="left:calc(${pc(m.expected)} - 2px)"></u>` : ''}</div>
      <small>${['Yo', 'Esposa', 'Compartido'].filter(p => m.people[p]).map(p => `${esc(nameOf(p))} ${money(m.people[p].real + m.people[p].assumed)} de ${money(m.people[p].expected)}`).join(' · ') || 'Nada anotado'}</small></div>`).join('')}</div>
    <div class="fp-card"><h3>Ingreso variable</h3>${v.enough ? `<p class="fp-sub">Para planificar, cuenta solo con <b>${money(v.safe)}</b> al mes: fue el mes más bajo de los últimos ${v.months.length}. El promedio es ${money(v.avg)}.</p>${v.months.slice().reverse().map(m => `<div class="fp-row"><div>${ml(m.ym)}</div><b>${money(m.total)}</b></div>`).join('')}`
      : `<p class="fp-sub">Hacen falta 3 meses completos de ingresos sueltos (DoorDash y otros) para darte un número seguro. Van ${v.months.length}.</p>`}</div>`;
}

/* ---- Importar ---- */
const KINDS = { out: [['expense', 'Gasto'], ['transfer', 'Transferencia'], ['skip', 'No importar']], in: [['income', 'Ingreso'], ['transfer', 'Transferencia'], ['skip', 'No importar']] };
function csvAccount(){ const c = ui.csv; return (S().accounts || []).find(a => a.id === c.accId) || null; }
function rebuild(){
  const c = ui.csv, a = csvAccount(); c.groups = []; c.res = null;
  if (!a || c.map.date < 0 || c.map.desc < 0 || (c.map.amount < 0 && (c.map.debit < 0 || c.map.credit < 0))) return;
  c.res = buildTx(c.csv, c.map, c, a, rulesOf(), S().names);
  const G = {}; c.res.tx.forEach(t => { const k = t.dir + '|' + t.key; (G[k] || (G[k] = { k, key: t.key, dir: t.dir, tx: [] })).tx.push(t); });
  c.groups = Object.values(G).sort((x, y) => rank(x) - rank(y) || sum(y.tx, t => t.cents) - sum(x.tx, t => t.cents));
}
const rank = g => { const t = g.tx[0]; return t.source === 'none' && t.kind === 'expense' ? 0 : t.flag ? 1 : 2; };
function vImportar(){
  const c = ui.csv, rules = rulesOf();
  const rl = det('reglas', `Reglas de categorías (${rules.length})`, rules.length ? rules.map(r => `<div class="fp-g"><div class="top"><span>${esc(r.match)}</span><button type="button" class="fp-btn lite" data-act="rule-del" data-id="${esc(r.match)}" aria-label="Borrar regla ${esc(r.match)}">✕</button></div><input type="text" list="categoryList" data-rule="${esc(r.match)}" value="${esc(r.category || '')}" placeholder="${r.kind && r.kind !== 'expense' ? esc((KINDS.out.concat(KINDS.in).find(k => k[0] === r.kind) || [])[1]) : 'Categoría'}" aria-label="Categoría"></div>`).join('') : '<p class="fp-sub">Se crean solas cuando corriges una categoría.</p>');
  const pick = `<label class="fp-btn" style="display:flex;align-items:center;justify-content:center;margin-top:14px">${c ? 'Elegir otro archivo' : 'Elegir archivo CSV'}<input type="file" data-csv accept=".csv,.txt,.tsv,text/csv,text/plain" style="position:absolute;opacity:0;width:1px;height:1px"></label>`;
  if (!c) return `<div class="fp-card">${hero('Importar del banco', 'Sube el CSV', 'Baja los movimientos en la página del banco o tarjeta y elige el archivo aquí. Se lee en tu teléfono; no se envía a ningún sitio.')}${ui.msg ? warn(esc(ui.msg)) : ''}${pick}${rl}</div>`;
  const cols = c.csv.header.map((h, i) => [i, h]), none = [[-1, 'No hay']], m = c.map, a = csvAccount(), accs = S().accounts || [], two = m.amount < 0;
  const sel = (k, l, extra) => field(l, `<select data-map="${k}">${opts((extra || []).concat(cols), m[k])}</select>`);
  let o = `<div class="fp-card">${hero('Movimientos leídos', String(c.res ? c.res.tx.length : c.csv.rows.length), esc(c.file) + (c.res && c.res.bad.length ? `. <b class="fp-bad">${c.res.bad.length} fila(s) no se pudieron leer.</b>` : ''))}
    ${c.res && c.res.bad.length ? det('bad', 'Ver las filas sin leer', c.res.bad.slice(0, 20).map(b => `<p class="fp-sub">${esc(b.text)}</p>`).join('')) : ''}
    <h3 style="margin-top:14px">¿De quién es esta cuenta?</h3>
    ${accs.length ? field('Cuenta', `<select data-acc>${opts([['', 'Elige…']].concat(accs.map(x => [x.id, x.label + ' · ' + nameOf(x.owner)]), [['+', 'Otra cuenta nueva']]), c.newAcc ? '+' : c.accId)}</select>`) : ''}
    ${!accs.length || c.newAcc ? `<form data-form="acc" style="margin-top:10px"><div class="fp-grid">${field('Nombre corto (sin el número)', '<input type="text" name="label" maxlength="30" required placeholder="Ej. Banco cheques">', 'w')}${field('Dueño', `<select name="owner">${opts(people(), 'Yo')}</select>`)}${field('Tipo', `<select name="type">${opts([['bank', 'Cuenta de banco'], ['card', 'Tarjeta de crédito']], 'bank')}</select>`)}</div><div class="fp-btns"><button class="fp-btn sec">Usar esta cuenta</button></div></form>` : ''}
    ${det('map', 'Columnas y formato', `<div class="fp-grid">${sel('date', 'Fecha', none)}${sel('desc', 'Descripción', none)}
      ${field('Montos', `<select data-two>${opts([['1', 'Una columna'], ['2', 'Débito y crédito']], two ? '2' : '1')}</select>`)}${two ? sel('debit', 'Sale (débito)', none) + sel('credit', 'Entra (crédito)', none) : sel('amount', 'Monto', none) + sel('type', 'Tipo débito/crédito', none)}
      ${field('Fechas', `<select data-cfg="dateFmt">${opts([['MDY', 'mes/día/año'], ['DMY', 'día/mes/año']], c.dateFmt)}</select>`)}${two || m.type >= 0 ? '' : field('Los gastos salen', `<select data-cfg="sign">${opts([['neg', 'en negativo'], ['pos', 'en positivo']], c.sign)}</select>`)}</div>
      ${c.csv.rows.slice(0, 2).map(r => `<p class="fp-sub" style="margin-top:8px;overflow-wrap:anywhere">${esc(r.join(' | '))}</p>`).join('')}`)}${pick}</div>`;
  if (a && !c.res) o += warn('Falta escoger la columna de fecha, descripción o monto.');
  if (c.res){ const tx = c.res.tx, n = tx.filter(t => t.kind !== 'skip').length, tot = k => money(sum(tx.filter(t => t.kind === k), t => t.cents)), lim = ui.open.allg ? 9999 : 15;
    o += `<div class="fp-card"><h3>Revisa por comercio</h3><p class="fp-sub">Gastos <b>${tot('expense')}</b> · Ingresos <b>${tot('income')}</b> · Transferencias <b>${tot('transfer')}</b>. ¿Al revés? Cambia "Los gastos salen" en Columnas. Lo que corrijas se recuerda.</p>
      ${c.groups.slice(0, lim).map((g, i) => { const t = g.tx[0]; return `<div class="fp-g"><div class="top"><span>${esc(t.desc)}${g.tx.length > 1 ? ` <small>× ${g.tx.length}</small>` : ''}</span><span>${g.dir === 'in' ? '+' : ''}${money(sum(g.tx, x => x.cents))}</span></div><small>${dl(t.date)}${g.tx.length > 1 ? ' y más' : ''}${t.flag ? ' · ' + esc(t.flag) : t.source === 'none' && t.kind === 'expense' ? ' · sin categoría' : ''}</small>
        <div class="sel"><select data-gk="${i}" aria-label="Tipo de ${esc(t.desc)}">${opts(KINDS[g.dir], t.kind)}</select>${t.kind === 'expense' ? `<input type="text" list="categoryList" data-gc="${i}" value="${esc(t.category)}" aria-label="Categoría de ${esc(t.desc)}">` : '<span></span>'}</div></div>`; }).join('')}
      ${c.groups.length > lim ? `<div class="fp-btns"><button type="button" class="fp-btn lite" data-act="allg">Ver los ${c.groups.length} comercios</button></div>` : ''}
      <div class="fp-btns"><button type="button" class="fp-btn" data-act="send"${n ? '' : ' disabled'}>Comparar ${n} con el app</button></div><p class="fp-sub" style="margin-top:8px">Nada se guarda hasta que lo apruebes en la próxima pantalla.</p></div>`; }
  return o + (rl ? `<div class="fp-card">${rl}</div>` : '');
}
function learn(key, category, kind){
  if (!key || key === 'sin descripcion') return;
  D().catRules = Object.assign({}, D().catRules, { [key]: { category: kind === 'expense' ? category : '', kind } });
}
// Si cambió la categoría en la pantalla de conciliación, también se aprende.
function learnFromHost(){
  if (!Object.keys(ui.sent).length) return; let ch = false;
  (D().expenses || []).forEach(e => { const s = e.importRef && ui.sent[e.importRef]; if (!s) return; delete ui.sent[e.importRef];
    if (e.category && plain(e.category) !== plain(s.category)){ learn(s.key, e.category, 'expense'); ch = true; } });
  if (ch){ if (ui.csv) rebuild(); root.PF.save(); }
}

/* ---- Render y eventos ---- */
const TABS = [['cobros', 'Cobros'], ['deudas', 'Deudas'], ['entradas', 'Entradas'], ['importar', 'Importar']];
let box = null, last = null;
function paint(){
  if (!root.PF || !root.PF.data) return;
  const el = document.getElementById('finanzasPlus'); if (!el) return;
  if (el !== box){ box = el; bind(el); }
  if (!document.getElementById('fpCss')){ const st = document.createElement('style'); st.id = 'fpCss'; st.textContent = CSS; document.head.appendChild(st); }
  learnFromHost();
  const plan = last = cashPlan(D(), S(), today());
  el.innerHTML = `<div class="fp-tabs" role="tablist">${TABS.map(t => `<button type="button" role="tab" data-tab="${t[0]}" aria-selected="${ui.tab === t[0]}">${t[1]}</button>`).join('')}</div><div role="tabpanel">${ui.tab === 'cobros' ? vCobros(plan) : ui.tab === 'deudas' ? vDeudas(plan) : ui.tab === 'entradas' ? vEntradas() : vImportar()}</div>`;
}
// El host llama render() al sincronizar: no se pisa lo que la persona está escribiendo.
function render(){
  const a = document.activeElement;
  if (box && box.isConnected && box.innerHTML && (ui.dirty || (a && box.contains(a) && /INPUT|SELECT/.test(a.tagName)))) { learnFromHost(); return; }
  paint();
}
function commit(hostToo){ ui.dirty = false; if (hostToo && root.PF.render) root.PF.render(); root.PF.save(); paint(); }
const nOrNull = v => v === '' || v == null || !isFinite(Number(v)) ? null : Number(v);
function bind(el){
  el.addEventListener('input', e => { if (e.target.closest('form')) ui.dirty = true; });
  el.addEventListener('toggle', e => { const k = e.target.dataset && e.target.dataset.det; if (k) ui.open[k] = e.target.open; }, true);
  el.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || !el.contains(b)) return; const ds = b.dataset;
    if (ds.tab){ ui.tab = ds.tab; ui.dirty = false; ui.edit = null; paint(); return; }
    if (ds.strat){ setS({ strategy: ds.strat }); commit(); return; }
    const a = ds.act; if (!a) return; const debts = D().debts || [], x = debts.find(z => z.id === ds.id);
    if (a === 'tab-cobros' || a === 'tab-deudas'){ ui.tab = a.slice(4); ui.dirty = false; paint(); }
    else if (a === 'go-ingresos'){ const n = document.querySelector('[data-nav="ingresosView"]') || document.getElementById('tabBtnIngresos'); if (n) n.click(); }
    else if (a === 'cal' || a === 'allg'){ ui.open[a] = !ui.open[a]; paint(); }
    else if (a === 'new' || a === 'edit'){ ui.edit = a === 'new' ? 'new' : ds.id; paint(); el.scrollIntoView({ block: 'start' }); }
    else if (a === 'cancel'){ ui.edit = null; ui.dirty = false; paint(); }
    else if (a === 'del' && x){ if (!root.confirm('¿Eliminar "' + x.name + '"? No se puede deshacer.')) return; D().debts = debts.filter(z => z !== x); commit(); }
    else if (a === 'link' && x){ x.linkedSubId = ds.sub; commit(); }
    else if (a === 'paid' && x){ const ym = today().slice(0, 7), c = Object.assign({}, x.confirmations); c[ym] = c[ym] ? null : stamp(); x.confirmations = c; commit(); }
    else if (a === 'use-extra'){ setS({ extra: Number(ds.v) }); commit(); }
    else if (a === 'rule-del'){ D().catRules = Object.assign({}, D().catRules, { [ds.id]: null }); if (ui.csv) rebuild(); commit(); }
    else if (a === 'send') send();
  });
  el.addEventListener('submit', e => { e.preventDefault(); const f = e.target, F = f.dataset.form, v = n => (f.elements[n] ? f.elements[n].value.trim() : '');
    if (F === 'balance'){
      if (!v('Yo') && !v('Esposa') && !v('Compartido')){ f.elements.Yo.focus(); return; }
      setS({ balances: { Yo: nOrNull(v('Yo')), Esposa: nOrNull(v('Esposa')), Compartido: nOrNull(v('Compartido')), date: v('date') || today(), at: stamp() }, cushion: nOrNull(v('cushion')), names: { yo: v('nyo'), esposa: v('nesposa') } });
      ui.open.saldo = false; commit();
    } else if (F === 'debt'){
      const err = m => { const p = f.querySelector('[data-err]'); p.textContent = m; p.hidden = false; };
      if (!v('name')) return err('Escribe un nombre.');
      if ((v('promoApr') === '') !== (v('promoUntil') === '')) return err('Para la promoción hacen falta las dos cosas: el APR y la fecha en que termina.');
      const list = D().debts || (D().debts = []), rec = { name: v('name'), owner: v('owner'), balance: nOrNull(v('balance')), apr: nOrNull(v('apr')), minimum: nOrNull(v('minimum')), dueDay: nOrNull(v('dueDay')), asOf: v('asOf') || today(), linkedSubId: v('linkedSubId') || null, promoApr: nOrNull(v('promoApr')), promoUntil: v('promoUntil') || null };
      const old = list.find(z => z.id === f.dataset.id); if (old) Object.assign(old, rec); else list.push(Object.assign({ id: uid('d') }, rec));
      ui.edit = null; commit();
    } else if (F === 'extra'){ setS(f.elements.fixedYo ? { fixedYo: nOrNull(v('fixedYo')), fixedEsposa: nOrNull(v('fixedEsposa')) } : { extra: nOrNull(v('extra')) }); commit(); }
    else if (F === 'acc'){ const id = slug(v('label')), accs = (S().accounts || []).filter(z => z.id !== id); accs.push({ id, label: v('label'), owner: v('owner'), type: v('type') });
      setS({ accounts: accs }); useAccount(id); commit(); }
  });
  el.addEventListener('change', e => { const t = e.target, ds = t.dataset, c = ui.csv;
    if ('csv' in ds){ if (t.files[0]) load(t.files[0]); return; }
    if (ds.set){ setS({ [ds.set]: ds.set === 'incomeTodayPending' ? (t.checked ? last.bal.date : null) : t.checked }); commit(); }
    else if (ds.assign || ds.anchor){ const k = ds.assign || ds.anchor, it = (D()[k === 'inc' ? 'recurringIncomes' : 'subscriptions'] || []).find(z => z.id === ds.id); if (!it) return;
      if (ds.anchor){ if (validIso(t.value)){ it.anchorDate = t.value; it.payDay = String(new Date(utc(t.value)).getUTCDay()); } else it.anchorDate = null; } else if (k === 'inc'){ it.receivedBy = t.value; } else it.paidBy = t.value;
      t.blur(); commit(true); }
    else if ('split' in ds){ setS({ splitMode: t.value }); commit(); }
    else if (ds.rule){ const r = (D().catRules || {})[ds.rule], cat = t.value.trim(); if (r && cat){ learn(ds.rule, cat, 'expense'); if (c) rebuild(); commit(); } }
    else if (!c) return;
    else if ('acc' in ds){ if (t.value === '+'){ c.newAcc = true; c.accId = ''; rebuild(); } else useAccount(t.value); paint(); }
    else if (ds.map){ c.map[ds.map] = Number(t.value); redo(); }
    else if ('two' in ds){ if (t.value === '2') c.map.amount = c.map.type = -1; else { c.map.amount = Math.max(c.map.debit, 0); c.map.debit = c.map.credit = -1; } redo(); }
    else if (ds.cfg){ c[ds.cfg] = t.value; redo(); }
    else if (ds.gk || ds.gc){ const g = c.groups[Number(ds.gk || ds.gc)], x = g.tx[0], kind = ds.gk ? t.value : 'expense', cat = ds.gc ? t.value.trim() || 'Otro' : x.category || 'Otro';
      learn(g.key, cat, kind); const order = c.groups.map(z => z.k); rebuild(); c.groups.sort((p, q) => order.indexOf(p.k) - order.indexOf(q.k)); commit(); }
  });
  const move = e => { const ch = e.target.closest && e.target.closest('[data-chart]'); if (!ch || !last) return;
    const r = ch.getBoundingClientRect(), d = last.days, i = Math.max(0, Math.min(d.length - 1, Math.round((e.clientX - r.left) / r.width * (d.length - 1)))), tip = ch.querySelector('[data-tip]'), cur = ch.querySelector('[data-cur]'), px = 6 + i * 588 / (d.length - 1);
    tip.hidden = false; tip.textContent = dl(d[i].date) + ': ' + money(d[i].bal); const left = px / 600 * r.width; tip.style.left = Math.max(0, Math.min(r.width - tip.offsetWidth, left - tip.offsetWidth / 2)) + 'px';
    cur.setAttribute('x1', px); cur.setAttribute('x2', px); cur.setAttribute('opacity', '.5'); };
  el.addEventListener('pointermove', move); el.addEventListener('pointerdown', move);
  el.addEventListener('pointerout', e => { const ch = e.target.closest && e.target.closest('[data-chart]'); if (ch && e.pointerType === 'mouse' && !ch.contains(e.relatedTarget)){ ch.querySelector('[data-tip]').hidden = true; ch.querySelector('[data-cur]').setAttribute('opacity', '0'); } });
}
function useAccount(id){ const c = ui.csv; c.accId = id; c.newAcc = false; const a = csvAccount(); if (a && !c.signSet) c.sign = detectSign(c.csv, c.map, c.dateFmt, a.type); rebuild(); }
function redo(){ const c = ui.csv; if (c.map.amount >= 0) c.signSet = c.signSet || true; rebuild(); paint(); }
async function load(file){
  ui.msg = ''; ui.dirty = false;
  try {
    if (file.size > 15e6) throw new Error('Ese archivo es muy grande.');
    const buf = await file.arrayBuffer(), h = new Uint8Array(buf.slice(0, 4));
    if ((h[0] === 0x50 && h[1] === 0x4B) || (h[0] === 0xD0 && h[1] === 0xCF) || (h[0] === 0x25 && h[1] === 0x50)) throw new Error('Eso es Excel o PDF. En el banco, escoge el formato CSV.');
    const csv = readCsv(decodeBytes(buf)); if (!csv.rows.length || csv.header.length < 2) throw new Error('No encontré movimientos en ese archivo.');
    const p = (S().csvProfiles || {})[csv.sig];
    ui.csv = { csv, file: file.name, map: p ? Object.assign({}, p.map) : csv.map, dateFmt: p ? p.dateFmt : csv.dateFmt, sign: p ? p.sign : 'neg', signSet: !!p, accId: '', newAcc: false, groups: [], res: null };
    ui.open.allg = false;
    if (p && (S().accounts || []).some(a => a.id === p.accountId)) useAccount(p.accountId);
  } catch (err){ ui.csv = null; ui.msg = err.message || 'No se pudo leer el archivo.'; }
  paint();
}
function send(){
  const c = ui.csv, a = csvAccount(); if (!c || !c.res || !a) return;
  const prof = Object.assign({}, S().csvProfiles); prof[c.csv.sig] = { map: Object.assign({}, c.map), dateFmt: c.dateFmt, sign: c.sign, accountId: a.id };
  setS({ csvProfiles: prof }); root.PF.save();
  const items = toItems(c.res.tx, a, D()), k = {}; c.res.tx.forEach(t => { k[t.ref] = t.key; });
  // Los ya importados van primero para que el app no los confunda con otra compra igual de días cercanos.
  const d = D(), known = new Set([].concat(d.expenses || [], d.incomes || [], d.transfers || []).map(x => x.importRef).filter(Boolean));
  items.sort((x, y) => known.has(y.ref) - known.has(x.ref) || (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  ui.sent = {}; items.forEach(i => { if (i.kind === 'expense' && !i.note) ui.sent[i.ref] = { category: i.category, key: k[i.ref] }; });
  root.PF.openConciliation(items);
}
root.FinanzasPlus = { render, _calc: calc };
if (root.PF && document.getElementById('finanzasPlus')) paint();
})(typeof window !== 'undefined' ? window : globalThis);
