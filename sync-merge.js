// Sincronización de Presupuesto Familiar, compartida por index.html y esposa.html.
//
// Idea: nadie reemplaza el documento del otro; siempre se JUNTAN los dos.
//  - Al guardar, stamp() compara con lo último guardado y anota la hora de cada cosa que cambió:
//      item.updatedAt, item._t["campo"] o item._t["confirmations.AAAA-MM"], doc.meta["budget"],
//      doc.meta["categoryBudgets.Comida"], y doc.deleted[id] para lo que se borró.
//  - merge() se queda con lo más reciente de cada campo. Si empatan (documentos viejos sin horas),
//    decide con la última copia sincronizada: gana el lado que cambió desde entonces.
//  - Que algo falte NO significa que se borró; solo cuenta como borrado si está en doc.deleted.
//  - Si la lectura falla, no se escribe nada.
(function(root){
  'use strict';
  const LISTS = ['incomes','expenses','subscriptions','recurringIncomes','transfers','debts','cards'];
  const RESERVED = { meta:1, deleted:1, ['__proto__']:1 };
  const has = (o,k) => o != null && Object.prototype.hasOwnProperty.call(o,k);
  const get = (o,k) => has(o,k) ? o[k] : undefined;
  const num = (o,k) => Number(get(o,k)) || 0;
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const clone = (v) => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  function canon(v){
    if(Array.isArray(v)) return '[' + v.map(x => x === undefined ? 'null' : canon(x)).join(',') + ']';
    if(isObj(v)) return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
    const s = JSON.stringify(v); return s === undefined ? 'undefined' : s;
  }
  const equal = (a,b) => canon(a) === canon(b);
  const keysOf = (...os) => { const s = new Set(); os.forEach(o => { if(isObj(o)) Object.keys(o).forEach(k => s.add(k)); }); s.delete('__proto__'); return [...s]; };
  const maxMap = (a,b) => { const o = {}; keysOf(a,b).forEach(k => { o[k] = Math.max(num(a,k), num(b,k)); }); return o; };

  function emptyDoc(){
    return { incomes:[], expenses:[], subscriptions:[], recurringIncomes:[], budget:null, categoryBudgets:{}, savingGoal:0,
             transfers:[], debts:[], cards:[], planSettings:{}, catRules:{} };
  }
  function hash(s){ let h = 5381; for(let i=0;i<s.length;i++) h = ((h*33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); }

  // Completa lo que falte sin quitar nada: campos desconocidos se conservan.
  function normalize(doc){
    const d = isObj(doc) ? doc : {};
    const e = emptyDoc();
    Object.keys(e).forEach(k => { if(d[k] == null) d[k] = e[k]; });
    LISTS.forEach(k => {
      if(!Array.isArray(d[k])) return;
      d[k] = d[k].filter(isObj);
      const seen = new Set();
      d[k].forEach(it => {
        // Los datos viejos sin id (o con id repetido) reciben uno que sale igual en los dos teléfonos.
        let id = it.id == null || it.id === '' ? 'old-' + hash(canon(it)) : String(it.id);
        if(seen.has(id)){ let n = 2; while(seen.has(id + '-' + n)) n++; id = id + '-' + n; }
        seen.add(id);
        if(it.id !== id) it.id = id;
      });
    });
    return d;
  }

  const allIds = (a) => a.every(x => isObj(x) && x.id != null);
  function kind(a,b){
    const vals = [a,b].filter(v => v !== undefined);
    if(vals.length && vals.every(Array.isArray)) return vals.every(allIds) ? 'items' : 'value';
    if(vals.length && vals.every(isObj)) return 'map';
    return 'value';
  }
  const index = (arr) => { const m = new Map(); (arr||[]).forEach(x => m.set(String(x.id), x)); return m; };

  // Rutas de un item: los objetos internos (confirmations) se tratan mes por mes.
  function itemPaths(...items){
    const out = [];
    keysOf(...items).forEach(f => {
      if(f === '_t' || f === 'updatedAt' || f === 'id') return;
      const vals = items.map(i => get(i,f)).filter(v => v !== undefined);
      if(vals.every(isObj)) keysOf(...vals).forEach(k => out.push([f + '.' + k, f, k]));
      else out.push([f, f, null]);
    });
    return out;
  }
  const read = (it, p) => p[2] === null ? get(it,p[1]) : get(get(it,p[1]), p[2]);

  // Anota horas y borrados comparando lo último guardado (prev) con lo de ahora (cur). Modifica cur.
  function stamp(prev, cur, now){
    now = now || Date.now();
    let changed = false;
    const meta = maxMap(prev.meta, cur.meta), deleted = maxMap(prev.deleted, cur.deleted);
    const touch = (map, path) => { map[path] = Math.max(now, num(map,path) + 1); changed = true; };
    keysOf(prev, cur).forEach(key => {
      if(has(RESERVED,key)) return;
      if(cur[key] === undefined){ cur[key] = clone(prev[key]); return; }
      const p = prev[key], c = cur[key], kd = kind(p,c);
      if(kd === 'items'){
        const pm = index(p), cm = index(c);
        cm.forEach((it,id) => {
          const o = pm.get(id);
          if(!o){
            it.updatedAt = now; changed = true;
            if(num(deleted,id)){ it._t = it._t || {}; it.restoredAt = Math.max(now, num(deleted,id) + 1); touch(it._t,'restoredAt'); }
            return;
          }
          const t = maxMap(o._t, it._t); let mine = false;
          itemPaths(o,it).forEach(path => { if(!equal(read(o,path), read(it,path))){ touch(t, path[0]); mine = true; } });
          if(Object.keys(t).length) it._t = t;
          if(mine) it.updatedAt = Math.max(now, num(o,'updatedAt') + 1);
          else if(num(o,'updatedAt') > num(it,'updatedAt')) it.updatedAt = o.updatedAt;
        });
        pm.forEach((o,id) => { if(!cm.has(id)){ deleted[id] = Math.max(now, num(deleted,id) + 1, num(o,'restoredAt') + 1); changed = true; } });
      } else if(kd === 'map'){
        keysOf(p,c).forEach(k => { if(!equal(get(p,k), get(c,k))) touch(meta, key + '.' + k); });
      } else if(!equal(p,c)) touch(meta, key);
    });
    cur.meta = meta; cur.deleted = deleted;
    return changed;
  }

  function pick(b, l, r, tl, tr){
    if(equal(l,r)) return l;
    if(tl !== tr) return tl > tr ? l : r;
    if(equal(l,b)) return r;
    if(equal(r,b)) return l;
    return canon(l) > canon(r) ? l : r;   // empate total: los dos teléfonos escogen lo mismo
  }
  function mergeItem(b, l, r){
    const out = {};
    if(l.id !== undefined) out.id = l.id;
    keysOf(l,r).forEach(f => { if(isObj(get(l,f)) || isObj(get(r,f))){ if(f !== '_t') out[f] = {}; } });
    itemPaths(l,r).forEach(p => {
      const v = pick(read(b,p), read(l,p), read(r,p), num(l._t,p[0]), num(r._t,p[0]));
      if(v === undefined){ if(p[2] === null) delete out[p[1]]; return; }
      if(p[2] === null) out[p[1]] = clone(v); else { if(!isObj(out[p[1]])) out[p[1]] = {}; out[p[1]][p[2]] = clone(v); }
    });
    const t = maxMap(l._t, r._t); if(Object.keys(t).length) out._t = t;
    const u = Math.max(num(l,'updatedAt'), num(r,'updatedAt')); if(u) out.updatedAt = u;
    return out;
  }

  // base = última copia sincronizada (puede ser null), local = este teléfono, remote = servidor.
  function merge(base, local, remote){
    base = base || {};
    const out = {}, deleted = maxMap(local.deleted, remote.deleted);
    keysOf(remote, local).forEach(key => {
      if(has(RESERVED,key)) return;
      const l = local[key], r = remote[key], b = base[key];
      if(l === undefined || r === undefined){
        const only = l === undefined ? r : l;
        out[key] = kind(only,only) === 'items' ? clone(only).filter(i => alive(i,null,deleted)) : clone(only);
        return;
      }
      const kd = kind(l,r);
      if(kd === 'items'){
        const lm = index(l), rm = index(r), bm = Array.isArray(b) ? index(b.filter(isObj)) : new Map();
        out[key] = [];
        new Set([...rm.keys(), ...lm.keys()]).forEach(id => {
          const li = lm.get(id), ri = rm.get(id);
          if(!alive(li,ri,deleted)) return;
          out[key].push(li && ri ? mergeItem(bm.get(id), li, ri) : clone(li || ri));
        });
      } else if(kd === 'map'){
        out[key] = {};
        keysOf(l,r).forEach(k => {
          const p = key + '.' + k, v = pick(get(b,k), get(l,k), get(r,k), num(local.meta,p), num(remote.meta,p));
          if(v !== undefined) out[key][k] = clone(v);
        });
      } else out[key] = clone(pick(b, l, r, num(local.meta,key), num(remote.meta,key)));
    });
    out.meta = maxMap(local.meta, remote.meta);
    out.deleted = deleted;
    return out;
  }
  function alive(a, b, deleted){
    const it = a || b, d = num(deleted, String(it.id));
    return !d || Math.max(num(a,'restoredAt'), num(b,'restoredAt')) > d;
  }

  // Mete src en target sin cambiar la identidad de los items (un formulario abierto sigue editando el item vivo).
  function applyInto(target, src){
    Object.keys(target).forEach(k => { if(!has(src,k)) delete target[k]; });
    Object.keys(src).forEach(k => {
      const s = src[k], t = target[k];
      if(Array.isArray(s) && Array.isArray(t) && allIds(s) && allIds(t)){
        const tm = index(t);
        target[k] = s.map(x => {
          const o = tm.get(String(x.id)); if(!o) return clone(x);
          Object.keys(o).forEach(f => { if(!has(x,f)) delete o[f]; });
          return Object.assign(o, clone(x));
        });
      } else target[k] = clone(s);
    });
  }

  // Primera vez con esta versión en un teléfono que ya sincronizaba sin horas: antes el servidor
  // siempre mandaba. Se conserva solo lo creado o marcado aquí después de la última sincronización.
  function legacyPrepare(local, remote, since){
    const base = clone(local);
    if(!since) return { base, local };
    const l = clone(local);
    LISTS.forEach(k => {
      if(!Array.isArray(l[k]) || !Array.isArray(remote[k])) return;
      const rm = index(remote[k]);
      l[k] = l[k].filter(it => {
        const m = /^[a-z]+(\d{13})/.exec(String(it.id));
        return rm.has(String(it.id)) || it.updatedAt || !m || Number(m[1]) > since;
      });
      (base[k]||[]).forEach(it => { if(isObj(it.confirmations)) Object.keys(it.confirmations).forEach(ym => {
        if(Date.parse(it.confirmations[ym]) > since) delete it.confirmations[ym]; }); });
    });
    return { base, local:l };
  }

  function cleanCode(code){
    const s = String(code||'').trim().split(/[?#]/)[0].split('/').filter(Boolean).pop() || '';
    return s.replace(/[^A-Za-z0-9_-]/g,'');
  }
  const p2 = (n) => String(n).padStart(2,'0');
  const ymd = (d) => { d = d || new Date(); return d.getFullYear() + '-' + p2(d.getMonth()+1) + '-' + p2(d.getDate()); };
  const ym = (d) => ymd(d).slice(0,7);

  const API = 'https://jsonblob.com/api/jsonBlob/';
  // o: { key, getId, getData, save(), onApply(changed), lastSync() }
  function createClient(o){
    const BASE = o.key + '-base', PEND = o.key + '-pendiente', BACK = o.key + '-copia-previa';
    const ls = { get(k){ try{ return localStorage.getItem(k); }catch(e){ return null; } }, set(k,v){ try{ localStorage.setItem(k,v); }catch(e){} }, del(k){ try{ localStorage.removeItem(k); }catch(e){} } };
    let shadow = null, running = null, again = false;
    const readBase = () => { try{ return JSON.parse(ls.get(BASE)); }catch(e){ return null; } };
    const writeBase = (id, doc) => ls.set(BASE, JSON.stringify({ id, doc }));
    const loaded = () => { normalize(o.getData()); shadow = clone(o.getData()); };
    function commit(){
      const d = normalize(o.getData());
      const changed = stamp(shadow || emptyDoc(), d);
      shadow = clone(d);
      if(changed) ls.set(PEND,'1');
      return changed;
    }
    async function http(url, opt){
      const c = new AbortController(), t = setTimeout(() => c.abort(), 20000);
      try{ const res = await fetch(url, Object.assign({ signal:c.signal }, opt)); return { res, text: await res.text() }; }
      finally{ clearTimeout(t); }
    }
    const H = { 'Content-Type':'application/json', 'Accept':'application/json' };
    async function put(id, doc){
      try{
        const { res } = await http(API + id, { method:'PUT', headers:H, body:JSON.stringify(doc) });
        if(!res.ok) return { ok:false, state: res.status === 404 ? 'missing' : 'error', status:res.status };
      }catch(e){ return { ok:false, state:'offline' }; }
      writeBase(id, doc);
      commit();
      if(equal(o.getData(), doc)) ls.del(PEND); else again = true;
      return { ok:true, state:'ok' };
    }
    async function once(opt){
      const id = o.getId();
      if(!id) return { ok:false, state:'off' };
      let remote;
      try{
        const { res, text } = await http(API + id, { headers:{ 'Accept':'application/json' }, cache:'no-store' });
        if(res.status === 404) return { ok:false, state:'missing' };
        if(!res.ok) return { ok:false, state:'error', status:res.status };
        try{ remote = JSON.parse(text); }catch(e){ return { ok:false, state:'invalid' }; }
      }catch(e){ return { ok:false, state:'offline' }; }
      if(!isObj(remote) || !LISTS.some(k => Array.isArray(remote[k]))) return { ok:false, state:'invalid' };
      if(o.getId() !== id) return { ok:false, state:'off' };

      const raw = clone(remote);
      normalize(remote);
      commit();
      const rec = readBase();
      let local = o.getData(), base = rec && rec.id === id ? rec.doc : null;
      if(opt.replaceLocal){ ls.set(BACK, JSON.stringify(local)); local = emptyDoc(); base = clone(local); }
      else if(!base){
        ls.set(BACK, JSON.stringify(local));
        const p = legacyPrepare(local, remote, rec ? 0 : (o.lastSync ? o.lastSync() : 0));
        base = p.base; local = p.local;
      }
      const merged = merge(base, local, remote);
      const changed = !equal(merged, o.getData());
      if(changed) applyInto(o.getData(), merged);
      shadow = clone(o.getData());
      writeBase(id, remote);
      await o.save();
      if(o.onApply) o.onApply(changed);
      if(equal(merged, raw)){ if(equal(o.getData(), merged)) ls.del(PEND); return { ok:true, state:'ok', changed }; }
      const r = await put(id, merged);
      return Object.assign({ changed }, r);
    }
    // Una sola sincronización a la vez; si algo cambia mientras corre, se repite.
    function sync(opt){
      if(running){ again = true; return running; }
      running = (async () => {
        let r, n = 0;
        try{ do { again = false; r = await once(opt || {}); opt = {}; } while(again && r.ok && ++n < 5); }
        finally{ running = null; }
        return r;
      })();
      return running;
    }
    // Solo tras confirmación de la persona: subir lo de aquí a un código que el servidor dice que no existe.
    async function seed(){ commit(); await o.save(); return put(o.getId(), clone(o.getData())); }
    async function createBlob(){
      commit(); await o.save();
      const doc = clone(o.getData());
      const { res } = await http(API.slice(0,-1), { method:'POST', headers:H, body:JSON.stringify(doc) });
      if(!res.ok) return { ok:false, status:res.status };
      const id = cleanCode(res.headers.get('Location'));
      if(!id) return { ok:false, status:0 };
      writeBase(id, doc); ls.del(PEND);
      return { ok:true, id };
    }
    return { loaded, commit, sync, seed, createBlob,
      pending: () => ls.get(PEND) === '1',
      // Conexión nueva a un código: juntar todo, sin suponer que algo se borró.
      freshConnect: (id) => { const r = readBase(); if(!r || r.id !== id) writeBase(id, null); },
      forget: () => { ls.del(BASE); ls.del(PEND); } };
  }

  root.SyncMerge = { emptyDoc, normalize, stamp, merge, applyInto, legacyPrepare, equal, clone, cleanCode, ymd, ym, createClient, LISTS };
  if(typeof module !== 'undefined' && module.exports) module.exports = root.SyncMerge;
})(typeof window !== 'undefined' ? window : globalThis);
