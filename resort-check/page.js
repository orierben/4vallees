// Runs inside the real app (a private copy). Uses the app's own data and its own route planner, so what is checked is what people get.
async sampleSeed => {
  const C = __chk, DB = __DB, out = {}, D = C.dist, nm = f => f.tags['piste:name'] || f.tags.name || '';
  __fv4.map.painter.render = () => {};                       // no drawing during the route checks (much faster)
  const all = [...DB.byId], runs = all.filter(([, f]) => f.kind === 'piste' && !f.area && f.tags['piste:type'] === 'downhill');
  const lifts = all.filter(([, f]) => f.kind === 'lift' && C.NAV_LIFTS.has(f.ltype) && f.tags.access !== 'private' && f.tags.usage !== 'goods'), restos = all.filter(([, f]) => f.kind === 'resto' && f.ski && f.tags.name);
  out.counts = { runs: runs.length, lifts: lifts.length, restos: restos.length };

  // --- heights: does the elevation model answer here?
  out.at = C.PLACES[0].slice(2, 4);
  const pr = await Promise.all(C.PLACES.map(p => C.elevAt([p[2], p[3]]))); out.elev = pr.every(e => e != null);
  // --- official status: which entries of the resort's list have no match on the map
  out.status = null;
  if (C.ST) { const got = new Set([...stByFid.values()]), left = L => L.filter(x => !got.has(x)).map(x => x.name + (x.diff ? ' (' + x.diff + ')' : ''));
    const sl = C.ST.slopes.filter(x => !C.isLink(x) && /blue|red|black|yellow/i.test(x.diff || '') && !/zipline|tapis roulant|navette|baby-lift/i.test(x.name)); out.status = { lifts: C.ST.lifts.length, liftsLeft: left(C.ST.lifts), runs: sl.length, runsLeft: left(sl) }; }
  stByFid.clear();                                           // from here on everything counts as open

  // --- index of all lines, to see that a route really follows the map
  const cell = 0.002, grid = new Map(), K = (x, y) => Math.floor(x / cell) + ':' + Math.floor(y / cell);
  for (const [fid, f] of [...runs, ...lifts, ...all.filter(([, f]) => f.kind === 'piste' && f.tags['piste:type'] === 'connection')]) for (let i = 1; i < f.coords.length; i++) {
    const a = f.coords[i - 1], b = f.coords[i], n = Math.max(1, Math.ceil(D(a, b) / 20));
    for (let j = 0; j <= n; j++) { const p = [a[0] + (b[0] - a[0]) * j / n, a[1] + (b[1] - a[1]) * j / n], k = K(...p); (grid.get(k) || grid.set(k, []).get(k)).push(p); } }
  const offLine = p => { let m = 1e9; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const q of grid.get(K(p[0] + i * cell, p[1] + j * cell)) || []) m = Math.min(m, D(p, q)); return m; };

  const plan = async (target, label, from) => { const before = __nav.route; await __plan(target, label, from); const r = __nav.route; return r === before ? null : r; };
  const bad = { gap: [], off: [], uphill: [], level: [], closed: [], end: [], number: [] };
  const inspect = async (r, name, lvl) => {
    let prev = null;
    for (const s of r.steps) {
      if (prev && D(prev, s.coords[0]) > 65) bad.gap.push(`${name}: ${Math.round(D(prev, s.coords[0]))} m jump before “${s.name || s.kind}”`);
      prev = s.coords[s.coords.length - 1];
      for (let i = 1; i < s.coords.length; i++) { const a = s.coords[i - 1], b = s.coords[i], m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; if (D(a, b) > 65 && offLine(m) > 40) { bad.off.push(`${name}: “${s.name || s.kind}” leaves the mapped line`); break; } }
      if (s.kind === 'run' && s.diff && !r.harder && !C.NAV_LEVELS[lvl].includes(s.diff)) bad.level.push(`${name}: “${s.name}” is ${s.diff}`);
      if (s.kind === 'run' && out.elev && s.len > 150) { const [a, b] = await Promise.all([C.elevAt(s.coords[0]), C.elevAt(prev)]); if (b - a > 20) bad.uphill.push(`${name}: “${s.name || 'unnamed'}” climbs ${Math.round(b - a)} m`); }
      if (!(s.len > 0) || !isFinite(s.len)) bad.number.push(`${name}: “${s.name || s.kind}” has length ${s.len}`);
    }
    if (r.steps.length && !r.target.runFid) { const e = D(prev, r.to); if (e > 210 && Math.abs(e - r.partial) > 60) bad.end.push(`${name}: ends ${Math.round(e)} m away, the app says ${r.partial}`); }
  };

  // --- every place to every place
  out.level = 'intermediate'; out.pairs = 0; out.noPair = []; out.harder = 0; const used = new Map();
  for (const a of C.PLACES) for (const b of C.PLACES) if (a !== b) { out.pairs++; const n = a[0] + ' → ' + b[0], r = await plan({ ll: [b[2], b[3]] }, b[0], [a[2], a[3]]);
    if (!r || r.partial > 400) out.noPair.push(n + (r ? ` (stops ${r.partial} m before)` : '')); if (r) { out.harder += r.harder ? 1 : 0; await inspect(r, n, 'intermediate'); for (const s of r.steps) if (s.kind === 'lift') used.set(s.fid, { a, b }); } }
  // --- every lift, run and mountain restaurant can be reached from somewhere, and the last village from every lift
  const G = await C.buildGraph(), reach = new Set(), home = C.PLACES.filter(p => /^Village|Resort|^Base/.test(p[1]));
  C.setLevel('all'); for (const p of C.PLACES) { const rings = await C.startsNear([p[2], p[3]]); if (rings.length) for (const n of C.dijkstraAll(rings[rings.length - 1], null).distTo.keys()) reach.add(n); }
  const can = (p, r) => G.near(p, r).some(([id]) => reach.has(id)), tag = f => nm(f) || '(no name)';
  out.homeless = home.length === 0;
  out.liftNo = lifts.filter(([, f]) => !can(f.coords[0], 60)).map(([id, f]) => `${tag(f)} [${f.ltype}, ${id}]`);
  out.runNo = runs.filter(([, f]) => !f.coords.some(p => can(p, 25))).map(([id, f]) => `${tag(f)} [${f.tags['piste:difficulty'] || '?'}, ${id}]`);
  out.restoNo = restos.filter(([, f]) => !C.inVillage(f.coords[0]) && !can(f.coords[0], 400)).map(([id, f]) => `${tag(f)} [${id}]`);
  out.stuck = [];
  for (const [id, f] of lifts) { const top = f.coords[f.coords.length - 1], st = G.near(top, 10).map(([n, d]) => [n, d]); if (!st.length || !can(f.coords[0], 60)) continue; const R = C.dijkstraAll(st, null).distTo; let ok = false;
    for (const h of home) if (G.near([h[2], h[3]], 250).some(([n]) => R.has(n))) { ok = true; break; } if (!ok) out.stuck.push(`${tag(f)} [${f.ltype}, ${id}]`); }
  C.setLevel('intermediate');
  // --- a closed lift is never part of a route
  let tried = 0; const closedInfo = { status: 'closed', name: 'x', hours: '' };
  for (const [fid, { a, b }] of [...used].slice(0, 25)) { stByFid.set(fid, closedInfo); const r = await plan({ ll: [b[2], b[3]] }, b[0], [a[2], a[3]]); tried++; if (r && r.steps.some(s => s.fid === fid)) bad.closed.push(`${nm(DB.byId.get(fid))}: still used ${a[0]} → ${b[0]}`); stByFid.clear(); }
  out.closedTried = tried;
  // --- the planner takes every lift from the lower to the upper station, whichever way it is drawn on the map
  out.dir = null; if (out.elev) { const L = new Set(); let n = 0; for (let k = 0; k < G.adj.length; k++) for (const e of G.adj[k]) if (e.kind === 'lift' && !e.down) { n++; const [a, b] = await Promise.all([C.elevAt(G.nodes[k]), C.elevAt(G.nodes[e.to])]); if (b < a - 10) L.add(`${tag(DB.byId.get(e.fid))} [${e.fid}] goes down ${Math.round(a - b)} m`); } out.dir = { n, L: [...L] }; }
  out.bad = bad;
  return out;
}
