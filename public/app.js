/* NY TUBE : métro de New York, LIRR et Metro-North en temps réel.
 * Métro : la MTA publie les heures d'arrivée prévues (pas de GPS). Pour chaque rame on reconstruit
 * une frise horaire (station précédente -> arrêts suivants) et on interpole la position le long du
 * tracé réel, image par image.
 * LIRR / Metro-North : positions GPS du flux, lissées entre deux relevés. */
'use strict';

const POLL_MS = 10000;        // les flux MTA changent toutes les 15 à 30 s : on regarde toutes les 10 s
const CORR_S = 6;             // durée du rattrapage en douceur d'un train GPS
const ALERTS_MS = 60000;
const MANHATTAN = { center: [-73.975, 40.758], zoom: 12.1, bearing: -29 };
const STYLE = 'https://tiles.openfreemap.org/styles/dark';
const FONT = ['Noto Sans Bold'];

const GROUP = { '6X': '6', '7X': '7', FX: 'F', GS: 'S', FS: 'S', H: 'S', SS: 'SI' };
const LABEL = { GS: 'S', FS: 'S', H: 'S', SI: 'SIR', SS: 'SIR' };
const ORDER = ['1', '2', '3', '4', '5', '6', '7', 'A', 'C', 'E', 'B', 'D', 'F', 'M', 'G', 'J', 'Z', 'L', 'N', 'Q', 'R', 'W', 'S', 'SI'];
const RAIL_FEEDS = { LIRR: 'lirr%2Fgtfs-lirr', MNR: 'mnr%2Fgtfs-mnr' };
// flux GTFS-rt de chaque ligne : seuls les flux des lignes allumées sont téléchargés
const SUB_FEED = { '1': 'gtfs', '2': 'gtfs', '3': 'gtfs', '4': 'gtfs', '5': 'gtfs', '6': 'gtfs', '7': 'gtfs', S: ['gtfs', 'gtfs-ace'],
  A: 'gtfs-ace', C: 'gtfs-ace', E: 'gtfs-ace', B: 'gtfs-bdfm', D: 'gtfs-bdfm', F: 'gtfs-bdfm', M: 'gtfs-bdfm', G: 'gtfs-g',
  J: 'gtfs-jz', Z: 'gtfs-jz', L: 'gtfs-l', N: 'gtfs-nqrw', Q: 'gtfs-nqrw', R: 'gtfs-nqrw', W: 'gtfs-nqrw', SI: 'gtfs-si' };
const LEGEND_ROWS = [['1', '2', '3'], ['4', '5', '6'], ['7'], ['A', 'C', 'E'], ['B', 'D', 'F', 'M'], ['G'], ['J', 'Z'], ['L'], ['N', 'Q', 'R', 'W'], ['S', 'SI']];

let S = null, R = null;      // données statiques métro / trains régionaux
let stationById = {};
let pred = {};
let trains = new Map();      // métro
let rail = new Map();        // LIRR / MNR
let alerts = [];
let clockOffset = 0;
const active = new Set();     // lignes de métro allumées (groupes) : tout est éteint au départ
const railActive = new Set(); // branches régionales allumées : "LIRR:1", "MNR:2"…
let focus = null;             // ligne détaillée dans le panneau de droite
let mode = 'plan';
let popupTrain = null, cardKind = null;
let cabTrain = null, cabBearing = null;
const feedState = new Map();  // flux -> { ts, at, err, loading }
let railGeo = [];             // tracés régionaux préparés pour le calage des positions GPS
const railTrips = new Map();  // horaires temps réel LIRR / MNR (calculateur de trajet)

const nowS = () => Date.now() / 1000 + clockOffset;
const routeOf = (r) => S.routes[r] || S.routes[GROUP[r]] || { color: '#808183', text: '#ffffff', name: r, long: '' };
const routeColor = (r) => routeOf(r).color;
const routeText = (r) => routeOf(r).text;
const label = (r) => LABEL[r] || (r || '?').replace(/X$/, '');
const group = (r) => GROUP[r] || r;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- géométrie
const KX = Math.cos(40.75 * Math.PI / 180);
const M_LAT = 110540, M_LON = 111320 * KX;
function seglen(a, b) { const dx = (a[0] - b[0]) * KX, dy = a[1] - b[1]; return Math.sqrt(dx * dx + dy * dy); }
function bearingOf(dir) { return (Math.atan2(dir[0] * KX, dir[1]) * 180) / Math.PI; }
function unit(dir) { const x = dir[0] * KX, y = dir[1]; const n = Math.hypot(x, y) || 1; return [x / n, y / n]; }

const segCache = new Map();
function segment(a, b) {
  const k = a + '>' + b;
  let s = segCache.get(k);
  if (s) return s;
  let pts, t;
  if (S.segments[k]) { pts = S.segments[k].p; t = S.segments[k].t; }
  else if (S.segments[b + '>' + a]) { pts = S.segments[b + '>' + a].p.slice().reverse(); t = S.segments[b + '>' + a].t; }
  else {
    const A = stationById[a], B = stationById[b];
    if (!A || !B) return null;
    pts = [[A.lon, A.lat], [B.lon, B.lat]];
    t = Math.max(60, seglen(pts[0], pts[1]) / 0.0001 * 9);
  }
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + seglen(pts[i - 1], pts[i]));
  s = { pts, cum, len: cum[cum.length - 1], t };
  segCache.set(k, s);
  return s;
}

function along(seg, f) {
  const d = f * seg.len;
  let i = 1;
  while (i < seg.cum.length - 1 && seg.cum[i] < d) i++;
  const a = seg.pts[i - 1], b = seg.pts[i];
  const span = seg.cum[i] - seg.cum[i - 1] || 1;
  const u = Math.min(1, Math.max(0, (d - seg.cum[i - 1]) / span));
  return { p: [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u], dir: [b[0] - a[0], b[1] - a[1]] };
}

// décalage latéral vers la droite du sens de marche (sépare les deux voies), appliqué aussi à quai
function offsetRight(p, dir, m = 30) {
  const [ux, uy] = unit(dir);
  return [p[0] + (uy * m) / M_LON, p[1] - (ux * m) / M_LAT];
}

// rectangle orienté pour la 3D (longueur et largeur en mètres)
function box(p, dir, len, wid) {
  const [ux, uy] = unit(dir);
  const pt = (a, b) => [p[0] + (ux * a + uy * b) / M_LON, p[1] + (uy * a - ux * b) / M_LAT];
  const L = len / 2, W = wid / 2;
  return [[pt(L, -W), pt(L, W), pt(-L, W), pt(-L, -W), pt(L, -W)]];
}

// ---------- composition des rames
// Les flux MTA ne publient pas la composition réelle (champ GTFS-rt multi_carriage_details absent,
// vérifié le 26/11/2026). On utilise la composition standard de chaque ligne : [nombre de voitures, longueur d'une voiture en m].
const CARS = { '1': [10, 15.5], '2': [10, 15.5], '3': [10, 15.5], '4': [10, 15.5], '5': [10, 15.5], '6': [10, 15.5], '6X': [10, 15.5],
  '7': [11, 15.5], '7X': [11, 15.5], B: [8, 22.9], D: [8, 22.9], N: [8, 22.9], Q: [8, 22.9], A: [8, 22.9],
  C: [10, 18.3], E: [10, 18.3], F: [10, 18.3], FX: [10, 18.3], R: [10, 18.3], W: [10, 18.3],
  M: [8, 18.3], J: [8, 18.3], Z: [8, 18.3], L: [8, 18.3], G: [5, 18.3], GS: [6, 15.5], FS: [2, 22.9], H: [4, 22.9], SI: [4, 22.9] };
const RAIL_CARS = { LIRR: [10, 25.9], MNR: [8, 25.9] };

// une voiture = caisse en inox (comme les vraies rames new-yorkaises) ceinturée d'un bandeau à la
// couleur de la ligne : la rame reste lisible même posée sur un tracé de la même couleur
function pushCars(out, p, dir, n, len, color, id, k) {
  const [ux, uy] = unit(dir);
  const gap = 1.2, total = n * len + (n - 1) * gap;
  for (let i = 0; i < n; i++) {
    const off = -total / 2 + len / 2 + i * (len + gap);
    const c = [p[0] + (ux * off) / M_LON, p[1] + (uy * off) / M_LAT];
    const g = { type: 'Polygon', coordinates: box(c, dir, len, 3.0) };
    out.push({ type: 'Feature', properties: { k, id, c: '#c3c8d0', h: 2.2, b: 0.5 }, geometry: g });
    out.push({ type: 'Feature', properties: { k, id, c: color, h: 2.8, b: 2.2 }, geometry: g });
    out.push({ type: 'Feature', properties: { k, id, c: '#dfe3e8', h: 3.9, b: 2.8 }, geometry: g });
  }
}

// ---------- frises horaires du métro
function patternKey(tripId) { return tripId.split('_').pop(); }
function routeDirOf(key) { const m = /^([^.]+)\.+([NS])/.exec(key); return m ? m[1] + '|' + m[2] : null; }

function prevStation(t, first) {
  const pat = S.patterns[patternKey(t.id)];
  if (pat) {
    const i = pat.indexOf(first);
    if (i > 0) return pat[i - 1];
    if (i === 0) return null;
  }
  const p = pred[t.r + '|' + t.d] || pred[group(t.r) + '|' + t.d];
  return p ? p[first] || null : null;
}

function validPrev(t, a, b) {
  const pat = S.patterns[patternKey(t.id)];
  if (pat) { const i = pat.indexOf(b); return i > 0 && pat[i - 1] === a; }
  return !!S.segments[a + '>' + b];
}

function destination(t) {
  const pat = S.patterns[patternKey(t.id)];
  const last = t.s.length ? t.s[t.s.length - 1][0] : pat && pat[pat.length - 1];
  return (stationById[last] || {}).name || last || '';
}

function buildTimeline(t, now) {
  // La MTA laisse parfois en tête de liste un arrêt déjà franchi alors que la rame est annoncée à la
  // station suivante (vs). Tout ce qui précède vs est du passé : on le retire, et l'arrêt juste avant vs
  // devient la station précédente. Sans cela, la rame repartait à l'envers.
  let list = t.s, prevFromList = null;
  const k = t.vs ? t.s.findIndex((x) => x[0] === t.vs) : -1;
  if (k > 0) { prevFromList = t.s[k - 1][0]; list = t.s.slice(k); }
  const stops = list.filter((x) => stationById[x[0]] && (x[1] || x[2]));
  if (!stops.length) return null;
  const pts = stops.map(([id, arr, dep]) => ({ id, arr: arr || dep, dep: Math.max(dep || arr, arr || dep) }));
  const first = pts[0];
  const stopped = t.st === 1 && t.vs === first.id;
  if (stopped) {
    first.arr = Math.min(first.arr, now);
  } else {
    if (first.arr < now - 600) return null;
    let prev = prevFromList && stationById[prevFromList] ? prevFromList : null;
    // rame annoncée à quai à une station absente de ses prochains arrêts : c'est la précédente, si le gabarit le confirme
    if (!prev && t.st === 1 && t.vs && t.vs !== first.id && stationById[t.vs] && k < 0 && validPrev(t, t.vs, first.id)) prev = t.vs;
    if (!prev) prev = prevStation(t, first.id);
    if (prev && stationById[prev]) {
      const seg = segment(prev, first.id);
      const run = seg ? seg.t : 90;
      pts.unshift({ id: prev, arr: first.arr - run - 30, dep: first.arr - run });
    } else if (t.st == null && first.dep - now > 60) {
      return null;
    }
  }
  return pts;
}

function position(tr, now) {
  const tl = tr.tl;
  if (!tl) return null;
  const at = (i) => {
    const A = stationById[tl[i].id];
    // à quai : orientation de la voie (segment suivant, sinon précédent), sans déplacement
    const sg = tl[i + 1] ? segment(tl[i].id, tl[i + 1].id) : (i > 0 ? segment(tl[i - 1].id, tl[i].id) : null);
    const dir = sg ? (tl[i + 1] ? along(sg, 0.02).dir : along(sg, 0.98).dir) : null;
    return { p: [A.lon, A.lat], dir, still: true, at: tl[i].id, from: tl[i].id, next: tl[i + 1] ? tl[i + 1].id : null, f: 0 };
  };
  if (now < tl[0].dep) return at(0);
  for (let i = 0; i < tl.length - 1; i++) {
    const a = tl[i], b = tl[i + 1];
    if (now <= a.dep) return at(i);
    if (now < b.arr) {
      const seg = segment(a.id, b.id);
      if (!seg) continue;
      let f = (now - a.dep) / Math.max(1, b.arr - a.dep);
      f = 0.55 * f + 0.45 * (0.5 - 0.5 * Math.cos(Math.PI * f));
      const r = along(seg, f);
      return { p: r.p, dir: r.dir, from: a.id, next: b.id, f };
    }
  }
  const L = tl[tl.length - 1];
  if (now - L.arr > 120) return null;
  return at(tl.length - 1);
}

const effTime = (tr, now) => now + tr.off * Math.max(0, 1 - (now - tr.offAt) / tr.offDur);

// ---------- chargement
async function loadStatic() {
  const [s, r] = await Promise.all([fetch('data/static.json').then((x) => x.json()), fetch('data/rail.json').then((x) => x.json())]);
  S = s; R = r;
  for (const st of S.stations) stationById[st.id] = st;
  const counts = {};
  for (const [key, list] of Object.entries(S.patterns)) {
    const rd = routeDirOf(key);
    if (!rd) continue;
    for (let i = 1; i < list.length; i++) {
      const k = rd + '|' + list[i];
      counts[k] = counts[k] || {};
      counts[k][list[i - 1]] = (counts[k][list[i - 1]] || 0) + list.length;
    }
  }
  for (const [k, c] of Object.entries(counts)) {
    const [rt, d, st] = k.split('|');
    const best = Object.entries(c).sort((a, b) => b[1] - a[1])[0][0];
    (pred[rt + '|' + d] = pred[rt + '|' + d] || {})[st] = best;
  }
}

// ---------- flux temps réel : uniquement ceux des lignes allumées
function neededFeeds() {
  const f = new Set();
  for (const g of active) for (const x of [].concat(SUB_FEED[g] || [])) f.add('nyct%2F' + x);
  // calculateur de trajet : tous les flux (métro et trains régionaux), pour trouver le meilleur itinéraire
  if (planning()) { for (const x of GTFSRT.FEEDS) f.add('nyct%2F' + x); for (const x of Object.values(RAIL_FEEDS)) f.add(x); }
  for (const k of railActive) f.add(RAIL_FEEDS[k.split(':')[0]]);
  return f;
}
const agOfFeed = (name) => Object.keys(RAIL_FEEDS).find((a) => RAIL_FEEDS[a] === name);

// le navigateur interroge la MTA directement ; en secours, le relais du serveur local (?src=api)
let viaRelay = new URLSearchParams(location.search).get('src') === 'api';
async function fetchFeedAny(name) {
  if (viaRelay) return GTFSRT.fetchFeed(name, 'api/feed/');
  try { return await GTFSRT.fetchFeed(name); }
  catch (e) {
    try { const f = await GTFSRT.fetchFeed(name, 'api/feed/'); viaRelay = true; return f; } catch { throw e; }
  }
}

let pollTimer = null;
function schedulePoll(delay = 0) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    if (!document.hidden) await poll();
    schedulePoll(POLL_MS);
  }, delay);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) schedulePoll(0); });

async function poll() {
  const need = neededFeeds();
  for (const [id, tr] of trains) if (!need.has(tr.feed)) trains.delete(id);
  for (const [id, t] of rail) if (!need.has(RAIL_FEEDS[t.ag])) rail.delete(id);
  for (const f of [...feedState.keys()]) if (!need.has(f)) feedState.delete(f);
  await Promise.all([...need].map(loadFeed));
}

async function loadFeed(name) {
  let st = feedState.get(name);
  if (!st) feedState.set(name, (st = { ts: 0, at: 0, err: null, loading: false }));
  if (st.loading) return;
  st.loading = true; renderLegendState();
  try {
    const feed = await fetchFeedAny(name);
    if (!neededFeeds().has(name)) return;     // ligne éteinte entre-temps
    st.err = null; st.at = nowS();
    if (st.ts && feed.timestamp === st.ts) return; // flux inchangé : on laisse les rames filer
    st.ts = feed.timestamp || Math.floor(st.at);
    const ag = agOfFeed(name);
    if (ag) ingestRail(ag, feed); else ingestSubway(name, feed);
    trip.dirty = true;
  } catch (e) {
    st.err = e.message || 'erreur';
    console.warn('flux', name, e);
  } finally {
    st.loading = false; renderLegendState();
  }
}

function ingestSubway(name, feed) {
  const now = nowS();
  const seen = new Set();
  for (const t of GTFSRT.trainsFromFeed(feed)) { seen.add(t.id); ingestTrain(t, now, name); }
  for (const [id, tr] of trains) if (tr.feed === name && !seen.has(id)) trains.delete(id);
}

function ingestTrain(t, now, feedName) {
  const old = trains.get(t.id);
  const tr = { ...t, feed: feedName, head: old && old.head, shown: old && old.shown, off: 0, offAt: now, offDur: 20 };
  tr.tl = buildTimeline(t, now);
  if (old && old.shown && tr.tl) {
    // instant de la nouvelle frise où la rame est là où on l'affiche déjà : aucune téléportation,
    // l'écart est rattrapé en accélérant ou ralentissant doucement (jamais de marche arrière)
    const dist = (dt) => {
      const q = position(tr, now + dt);
      if (!q) return Infinity;
      const h = q.dir || tr.head;
      return seglen(h ? offsetRight(q.p, h) : q.p, old.shown) + Math.abs(dt) * 2e-7;
    };
    let best = 0, bd = dist(0);
    if (bd > 0.00005) for (let dt = -150; dt <= 150; dt += 3) { const d = dist(dt); if (d < bd) { bd = d; best = dt; } }
    if (bd > 0.00005) for (let dt = best - 3; dt <= best + 3; dt += 0.2) { const d = dist(dt); if (d < bd) { bd = d; best = dt; } }
    if (bd < 0.006) { tr.off = best; tr.offDur = Math.max(20, Math.abs(best) * 1.5); }
    // garde-fou : une nouvelle frise qui ferait repartir la rame en sens inverse en pleine ligne est
    // ignorée (on garde l'ancienne frise, seules les prévisions affichées sont mises à jour)
    const q = position(tr, now + tr.off);
    if (q && q.dir && old.head && old.pos && old.pos.next && !old.pos.still) {
      const a = unit(q.dir), b = unit(old.head);
      if (a[0] * b[0] + a[1] * b[1] < -0.5) { tr.tl = old.tl; tr.off = old.off; tr.offAt = old.offAt; tr.offDur = old.offDur; }
    }
  }
  trains.set(t.id, tr);
}

// ---------- trains régionaux : GPS calé sur les voies, puis avance à la vitesse mesurée entre deux relevés
function prepRailGeo() {
  railGeo = R.lines.map((l) => {
    const cum = [0];
    for (let i = 1; i < l.p.length; i++) cum.push(cum[i - 1] + seglen(l.p[i - 1], l.p[i]));
    return { a: l.a, r: String(l.r), pts: l.p, cum, len: cum[cum.length - 1] };
  });
}

// prefer : tracé du relevé précédent, gardé tant que le train en reste proche (les branches ont
// plusieurs tracés superposés : sans cela, la vitesse ne peut pas être mesurée d'un relevé à l'autre)
function snapRail(p, ag, routeId, prefer) {
  let best = null;
  if (prefer != null) {
    best = snapRail1(p, (L, li) => li === prefer);
    if (best && Math.sqrt(best.d) * M_LAT < 60) return best;
    best = null;
  }
  for (let pass = 0; pass < 2 && !best; pass++) {
    best = snapRail1(p, (L) => L.a === ag && !(pass === 0 && routeId && L.r !== routeId));
    if (best && Math.sqrt(best.d) * M_LAT > 250) best = null; // trop loin d'un tracé connu : GPS brut
  }
  return best;
}

function snapRail1(p, keep) {
  let best = null;
  {
    railGeo.forEach((L, li) => {
      if (!keep(L, li)) return;
      for (let i = 1; i < L.pts.length; i++) {
        const A = L.pts[i - 1], B = L.pts[i];
        const ax = (B[0] - A[0]) * KX, ay = B[1] - A[1], px = (p[0] - A[0]) * KX, py = p[1] - A[1];
        const l2 = ax * ax + ay * ay;
        const u = l2 ? Math.max(0, Math.min(1, (px * ax + py * ay) / l2)) : 0;
        const dx = px - ax * u, dy = py - ay * u, d = dx * dx + dy * dy;
        if (!best || d < best.d) best = { d, li, s: L.cum[i - 1] + (L.cum[i] - L.cum[i - 1]) * u };
      }
    });
  }
  return best;
}

function alongLine(L, s) {
  let lo = 1, hi = L.cum.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (L.cum[m] < s) lo = m + 1; else hi = m; }
  const a = L.pts[lo - 1], b = L.pts[lo];
  const span = L.cum[lo] - L.cum[lo - 1] || 1;
  const u = Math.max(0, Math.min(1, (s - L.cum[lo - 1]) / span));
  return { p: [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u], dir: [b[0] - a[0], b[1] - a[1]] };
}

// position affichée d'un train GPS (sans le rattrapage)
function railModel(t, now) {
  const f = t.fix;
  if (f.li == null) return { p: f.p, dir: null };
  const L = railGeo[f.li];
  const dt = Math.max(0, Math.min(now - f.t, t.maxEx));
  const q = alongLine(L, Math.max(0, Math.min(L.len, f.s + t.v * dt)));
  // toujours orienté le long de la voie ; le sens vient de la vitesse mesurée, sinon du cap GPS
  const sg = t.v ? Math.sign(t.v) : t.sgn || 1;
  return { p: q.p, dir: sg < 0 ? [-q.dir[0], -q.dir[1]] : q.dir };
}

function railPos(t, now) {
  const m = railModel(t, now);
  const k = Math.max(0, 1 - (now - t.corrAt) / t.corrDur);
  const e = k * k * (3 - 2 * k);
  return { p: [m.p[0] + t.corr[0] * e, m.p[1] + t.corr[1] * e], dir: m.dir };
}

function ingestRail(ag, feed) {
  const now = nowS();
  const tus = new Map();
  for (const tu of feed.trips) if (tu.trip) { tus.set(tu.trip.trip_id, tu); if (tu.eid) tus.set('e' + tu.eid, tu); }
  const seen = new Set();
  for (const v of feed.vehicles) {
    if (!v.position || !v.position.lat) continue;
    const id = ag + ':' + (v.eid || (v.trip && v.trip.trip_id));
    seen.add(id);
    const tu = (v.trip && tus.get(v.trip.trip_id)) || tus.get('e' + v.eid) || null;
    const routeId = String((v.trip && v.trip.route_id) || (tu && tu.trip.route_id) || '');
    const stops = tu ? tu.stops : [];
    const lastStop = stops.length ? stops[stops.length - 1].stop_id : null;
    const nextStop = stops.find((u) => (u.arrival || u.departure || 0) >= now - 30);
    const meta = {
      id, ag, routeId,
      num: ag === 'MNR' ? (v.eid || (v.vehicle && v.vehicle.label)) : ((v.trip && v.trip.trip_id) || '').split('_').pop(),
      delay: nextStop ? (nextStop.arr_delay ?? nextStop.dep_delay ?? null) : (tu ? tu.delay ?? null : null),
      dest: lastStop, next: nextStop ? nextStop.stop_id : null, nextT: nextStop ? (nextStop.arrival || nextStop.departure) : null,
      bearing: v.position.bearing,
    };
    const cur = [v.position.lon, v.position.lat];
    const ft = Math.min(now, v.timestamp || feed.timestamp || now);
    const old = rail.get(id);
    if (old && old.raw[0] === cur[0] && old.raw[1] === cur[1]) { Object.assign(old, meta); continue; } // même relevé
    const sn = snapRail(cur, ag, routeId, old && old.fix ? old.fix.li : null);
    const t = { ...meta, raw: cur, fix: sn ? { p: alongLine(railGeo[sn.li], sn.s).p, t: ft, li: sn.li, s: sn.s } : { p: cur, t: ft, li: null },
      v: 0, maxEx: 0, corr: [0, 0], corrAt: now, corrDur: CORR_S, sgn: old ? old.sgn : 0, dir: old && old.dir, shownP: old && old.shownP };
    // sens de marche : vers le prochain arrêt annoncé, projeté sur le même tracé (le plus fiable)
    if (sn && meta.next && R.stations[ag] && R.stations[ag][meta.next]) {
      const ns = R.stations[ag][meta.next];
      const q = snapRail1([ns[1], ns[2]], (L, li) => li === sn.li);
      // (un train à quai, tout près de son prochain arrêt, garde son sens : pas de retournement sur du bruit)
      if (q && Math.sqrt(q.d) * M_LAT < 400 && Math.abs(q.s - sn.s) * M_LAT > (t.sgn ? 150 : 30)) t.sgn = Math.sign(q.s - sn.s);
      else if (old && old.fix && old.fix.li !== sn.li) t.sgn = 0; // autre tracé, orientation inconnue
    }
    if (!t.sgn && sn && old && old.dir) { // sinon : garder le cap affiché jusqu'ici
      const q = alongLine(railGeo[sn.li], sn.s);
      t.sgn = (q.dir[0] * KX * old.dir[0] * KX + q.dir[1] * old.dir[1]) < 0 ? -1 : 1;
    }
    if (!t.sgn && sn && meta.bearing != null) { // sens initial d'après le cap GPS
      const q = alongLine(railGeo[sn.li], sn.s), br = meta.bearing * Math.PI / 180;
      t.sgn = (q.dir[0] * KX * Math.sin(br) + q.dir[1] * Math.cos(br)) < 0 ? -1 : 1;
    }
    if (old && old.fix) {
      const dt = ft - old.fix.t;
      if (dt > 2 && dt < 300 && sn && old.fix.li === sn.li) {
        const v0 = (sn.s - old.fix.s) / dt, ms = Math.abs(v0) * M_LAT;
        // vitesse retenue seulement si elle est nette et va vers le prochain arrêt (le bruit GPS d'un train
        // à l'arrêt ne doit ni le faire avancer ni le retourner)
        if (ms > 2 && ms < 45 && (!t.sgn || Math.sign(v0) === t.sgn)) { t.v = v0; t.maxEx = Math.min(60, dt * 1.2); t.sgn = Math.sign(v0); }
      }
      if (old.shownP) {
        const m = railModel(t, now);
        const c = [old.shownP[0] - m.p[0], old.shownP[1] - m.p[1]];
        const em = Math.hypot(c[0] * KX, c[1]) * M_LAT;
        // écart rattrapé en douceur, d'autant plus lentement qu'il est grand (au plus 15 s)
        if (em < 3000) { t.corr = c; t.corrDur = Math.max(CORR_S, Math.min(15, em / 40)); }
      }
    }
    rail.set(id, t);
  }
  for (const id of [...rail.keys()]) if (id.startsWith(ag + ':') && !seen.has(id)) rail.delete(id);
  // horaires prévus de tous les trains de la compagnie (pour le calculateur de trajet)
  for (const k of [...railTrips.keys()]) if (k.startsWith(ag + ':')) railTrips.delete(k);
  for (const tu of feed.trips) {
    if (!tu.trip || !tu.stops.length) continue;
    const id = ag + ':T:' + tu.trip.trip_id;
    const st = tu.stops.map((u) => [ag + ':' + u.stop_id, u.arrival || u.departure || 0, u.departure || u.arrival || 0]).filter((x) => x[1]);
    if (st.length > 1) railTrips.set(id, { id, ag, routeId: String(tu.trip.route_id || ''), s: st });
  }
}

const railKey = (t) => t.ag + ':' + t.routeId;
function railVisible(t) {
  if (railActive.has(railKey(t))) return true;
  // branche inconnue des données statiques : visible dès qu'une branche de la compagnie est allumée
  return !(R.routes[t.ag] || {})[t.routeId] && [...railActive].some((k) => k.startsWith(t.ag + ':'));
}

async function refreshAlerts() {
  try { alerts = await GTFSRT.alerts(); if (focus) renderLinePanel(true); }
  catch (e) { console.warn('alertes', e); }
}

// ---------- carte
const map = new maplibregl.Map({ container: 'map', style: STYLE, ...MANHATTAN, maxPitch: 85, maxZoom: 23, attributionControl: { compact: true }, hash: true, antialias: true });
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
let baseLayers = [];

function addLayers() {
  baseLayers = map.getStyle().layers.map((l) => ({ id: l.id, type: l.type }));
  const vec = Object.entries(map.getStyle().sources).find(([, s]) => s.type === 'vector');
  if (vec) {
    map.addLayer({
      id: 'buildings-3d', type: 'fill-extrusion', source: vec[0], 'source-layer': 'building', minzoom: 12, layout: { visibility: 'none' },
      paint: {
        'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 10], 0, '#1b1d22', 120, '#262931', 300, '#33363f'],
        'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 10],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-opacity': 0.88,
      },
    });
  }

  // trains régionaux, sous le métro
  map.addSource('rail-lines', { type: 'geojson', data: { type: 'FeatureCollection', features: R.lines.map((l) => ({ type: 'Feature', properties: { a: l.a, k: l.a + ':' + l.r, c: l.c }, geometry: { type: 'LineString', coordinates: l.p } })) } });
  map.addLayer({ id: 'rail-lines-casing', type: 'line', source: 'rail-lines', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#000', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 2.4, 14, 6], 'line-opacity': 0.7 } });
  map.addLayer({ id: 'rail-lines', type: 'line', source: 'rail-lines', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': ['get', 'c'], 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1, 14, 2.6], 'line-opacity': 0.55, 'line-dasharray': [3, 1.5] } });
  const railSt = [];
  for (const [a, list] of Object.entries(R.stations)) for (const [id, [name, lon, lat]] of Object.entries(list)) railSt.push({ type: 'Feature', properties: { a, id, name }, geometry: { type: 'Point', coordinates: [lon, lat] } });
  map.addSource('rail-stations', { type: 'geojson', data: { type: 'FeatureCollection', features: railSt } });
  map.addLayer({ id: 'rail-stations', type: 'circle', source: 'rail-stations', minzoom: 10.5, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 10.5, 1.8, 15, 4], 'circle-color': '#111214', 'circle-stroke-color': '#d0d3d8', 'circle-stroke-width': 1.2 } });

  // métro
  map.addSource('lines', { type: 'geojson', data: { type: 'FeatureCollection', features: S.shapes.map((s) => ({ type: 'Feature', properties: { c: routeColor(s.route), g: group(s.route) }, geometry: { type: 'LineString', coordinates: s.p } })) } });
  map.addLayer({ id: 'lines-glow', type: 'line', source: 'lines', layout: { 'line-join': 'round', 'line-cap': 'round', visibility: 'none' }, paint: { 'line-color': ['get', 'c'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 6, 15, 22], 'line-opacity': 0.35, 'line-blur': 6 } });
  map.addLayer({ id: 'lines-casing', type: 'line', source: 'lines', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#000', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3, 14, 7, 17, 13, 21, 60] } });
  map.addLayer({ id: 'lines', type: 'line', source: 'lines', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': ['get', 'c'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.6, 14, 3.6, 17, 8, 21, 48] } });

  map.addSource('stations', { type: 'geojson', data: { type: 'FeatureCollection', features: S.stations.map((s) => ({ type: 'Feature', properties: { id: s.id, name: s.name, gs: ',' + [...new Set(s.routes.map(group))].join(',') + ',' }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } })) } });
  map.addLayer({ id: 'stations', type: 'circle', source: 'stations', minzoom: 11, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 1.6, 15, 5], 'circle-color': '#fff', 'circle-stroke-color': '#000', 'circle-stroke-width': 1.2 } });
  map.addLayer({ id: 'station-names', type: 'symbol', source: 'stations', minzoom: 13.5, layout: { 'text-field': ['get', 'name'], 'text-font': FONT, 'text-size': 11.5, 'text-offset': [0.9, 0], 'text-anchor': 'left', 'text-optional': true }, paint: { 'text-color': '#fff', 'text-halo-color': '#000', 'text-halo-width': 1.5 } });
  map.addLayer({ id: 'rail-names', type: 'symbol', source: 'rail-stations', minzoom: 12.5, layout: { 'text-field': ['get', 'name'], 'text-font': FONT, 'text-size': 11, 'text-offset': [0, 1], 'text-anchor': 'top', 'text-optional': true }, paint: { 'text-color': '#c9ccd2', 'text-halo-color': '#000', 'text-halo-width': 1.5 } });

  // rames
  map.addSource('trails', { type: 'geojson', lineMetrics: true, data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'trails', type: 'line', source: 'trails', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: {
    'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 4, 17, 8],
    'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, 'rgba(255,255,255,0)', 1, 'rgba(255,255,255,0.75)'] } });
  map.addSource('trains', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('trains3d', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'trains-3d', type: 'fill-extrusion', source: 'trains3d', layout: { visibility: 'none' }, paint: { 'fill-extrusion-color': ['get', 'c'], 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-base': ['get', 'b'], 'fill-extrusion-opacity': 0.95 } });
  makeTrainIcons();
  map.addLayer({ id: 'train-sel', type: 'circle', source: 'trains', filter: ['==', ['get', 'sel'], true], paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 9, 14, 20, 17, 40], 'circle-color': 'rgba(255,255,255,0.12)', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2, 'circle-pitch-alignment': 'map' } });
  map.addLayer({ id: 'trains', type: 'symbol', source: 'trains', layout: {
    'icon-image': ['get', 'i'], 'icon-rotate': ['-', ['get', 'b'], 90], 'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map',
    'icon-allow-overlap': true, 'icon-ignore-placement': true, 'symbol-sort-key': ['case', ['get', 'sel'], 2, ['==', ['get', 'k'], 'm'], 1, 0],
    'icon-size': ['interpolate', ['exponential', 1.7], ['zoom'], 10, 0.5, 13, 0.85, 15, 1.7, 17, 3.6],
  } });
  map.addLayer({ id: 'train-labels', type: 'symbol', source: 'trains', minzoom: 13, filter: ['==', ['get', 'k'], 'm'], layout: { 'text-field': ['get', 'l'], 'text-font': FONT, 'text-size': ['interpolate', ['linear'], ['zoom'], 13, 9, 15, 12, 17, 16], 'text-allow-overlap': true, 'text-ignore-placement': true, 'text-rotation-alignment': 'viewport', 'text-pitch-alignment': 'viewport' }, paint: { 'text-color': ['get', 't'], 'text-halo-color': ['get', 'c'], 'text-halo-width': 1 } });

  // trajet choisi : tracé en surbrillance, heures aux stations, point qui parcourt le trajet en accéléré
  const empty = { type: 'FeatureCollection', features: [] };
  for (const id of ['trip-path', 'trip-stops', 'trip-dot', 'me']) map.addSource(id, { type: 'geojson', data: empty });
  map.addLayer({ id: 'trip-casing', type: 'line', source: 'trip-path', filter: ['==', ['get', 'w'], 0], layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 8, 15, 16], 'line-opacity': 0.9 } });
  map.addLayer({ id: 'trip-line', type: 'line', source: 'trip-path', filter: ['==', ['get', 'w'], 0], layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': ['get', 'c'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4.5, 15, 10] } });
  map.addLayer({ id: 'trip-walk', type: 'line', source: 'trip-path', filter: ['==', ['get', 'w'], 1], layout: { 'line-cap': 'round' }, paint: { 'line-color': '#fff', 'line-width': 3, 'line-dasharray': [0.5, 1.6] } });
  map.addLayer({ id: 'trip-stop', type: 'circle', source: 'trip-stops', paint: { 'circle-radius': ['case', ['get', 'main'], 7, 3.5], 'circle-color': '#fff', 'circle-stroke-color': '#000', 'circle-stroke-width': ['case', ['get', 'main'], 3, 1.5] } });
  map.addLayer({ id: 'trip-label-minor', type: 'symbol', source: 'trip-stops', filter: ['!', ['get', 'main']], layout: { 'text-field': ['get', 't'], 'text-font': FONT, 'text-size': 10.5, 'text-offset': [0.8, 0], 'text-anchor': 'left' }, paint: { 'text-color': '#d7d9dc', 'text-halo-color': '#000', 'text-halo-width': 2 } });
  map.addLayer({ id: 'trip-label', type: 'symbol', source: 'trip-stops', filter: ['get', 'main'], layout: { 'text-field': ['get', 't'], 'text-font': FONT, 'text-size': 13, 'text-offset': [0.9, 0], 'text-anchor': 'left', 'text-justify': 'left', 'text-allow-overlap': true }, paint: { 'text-color': '#fff', 'text-halo-color': '#000', 'text-halo-width': 2.2 } });
  map.addLayer({ id: 'trip-dot-glow', type: 'circle', source: 'trip-dot', paint: { 'circle-radius': 18, 'circle-color': '#fccc0a', 'circle-opacity': 0.25, 'circle-blur': 0.6 } });
  map.addLayer({ id: 'trip-dot', type: 'circle', source: 'trip-dot', paint: { 'circle-radius': 8, 'circle-color': '#fccc0a', 'circle-stroke-color': '#000', 'circle-stroke-width': 3 } });
  map.addLayer({ id: 'trip-clock', type: 'symbol', source: 'trip-dot', layout: { 'text-field': ['get', 't'], 'text-font': FONT, 'text-size': 14, 'text-offset': [0, -1.6], 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': '#000', 'text-halo-color': '#fccc0a', 'text-halo-width': 4 } });
  map.addLayer({ id: 'me-halo', type: 'circle', source: 'me', paint: { 'circle-radius': 16, 'circle-color': '#4a90e2', 'circle-opacity': 0.2 } });
  map.addLayer({ id: 'me', type: 'circle', source: 'me', paint: { 'circle-radius': 7, 'circle-color': '#4a90e2', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2.5 } });

  map.on('click', (e) => handleClick(e.point));
  for (const l of ['trains', 'trains-3d', 'stations', 'lines']) {
    map.on('mouseenter', l, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', l, () => (map.getCanvas().style.cursor = ''));
  }
  map.on('dragstart', () => { if (mode === 'cab') setMode('3d'); });
  // l'écart entre les deux voies dépend du zoom : on efface les traînées quand il change
  let z0 = map.getZoom();
  map.on('zoomend', () => { if (Math.abs(map.getZoom() - z0) > 0.3) { trailHist.clear(); z0 = map.getZoom(); } });
}

function handleClick(pt) {
  const box = [[pt.x - 6, pt.y - 6], [pt.x + 6, pt.y + 6]];
  const hit = (layers) => map.queryRenderedFeatures(box, { layers: layers.filter((l) => map.getLayer(l)) });
  let f = hit(['trains', 'trains-3d']);
  if (f.length) { const p = f[0].properties; return p.k === 'r' ? openRail(p.id) : openTrain(p.id); }
  f = hit(['stations']);
  if (f.length) return openStation(f[0].properties.id);
  f = hit(['lines']);
  if (f.length) { const g = f[0].properties.g; return active.has(g) ? setFocus(g) : toggleLine(g); }
  hideCard();
}

// silhouettes de rames (vues de dessus, nez vers la droite), une par couleur
function makeTrainIcons() {
  const colors = new Set(Object.values(S.routes).map((r) => r.color));
  for (const ag of Object.keys(R.routes)) for (const r of Object.values(R.routes[ag])) colors.add(r.color);
  colors.add('#0039a6'); colors.add('#ee0034'); colors.add('#808183');
  for (const c of colors) {
    for (const rail of [false, true]) {
      const id = (rail ? 'rail-' : 'sub-') + c;
      if (map.hasImage(id)) continue;
      // vue de dessus, nez vers la droite : caisses inox, bandeau et nez à la couleur de la ligne,
      // contour noir épais pour se détacher de n'importe quel tracé
      const W = rail ? 104 : 84, H = rail ? 20 : 22, cars = rail ? 6 : 5;
      const cv = document.createElement('canvas'); cv.width = W + 8; cv.height = H + 8;
      const g = cv.getContext('2d');
      g.translate(4, 4);
      const body = g.createLinearGradient(0, 0, 0, H);
      body.addColorStop(0, '#f2f4f7'); body.addColorStop(0.5, '#c9ced6'); body.addColorStop(1, '#eef0f3');
      g.beginPath(); g.roundRect(0, 0, W, H, [3, H / 2, H / 2, 3]);
      g.lineWidth = 4; g.strokeStyle = '#000'; g.stroke();
      g.fillStyle = body; g.fill();
      g.save(); g.clip();
      g.fillStyle = c; g.fillRect(0, H * 0.36, W, H * 0.28);          // bandeau
      g.fillRect(W - H * 0.55, 0, H * 0.55, H);                        // nez
      g.strokeStyle = 'rgba(0,0,0,0.55)'; g.lineWidth = 1.6;
      for (let i = 1; i < cars; i++) { const x = (W * i) / cars; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
      g.restore();
      g.fillStyle = '#fff6c8'; g.fillRect(W - 3, H * 0.2, 2, H * 0.18); g.fillRect(W - 3, H * 0.62, 2, H * 0.18); // feux
      const img = g.getImageData(0, 0, cv.width, cv.height);
      map.addImage(id, { width: cv.width, height: cv.height, data: img.data }, { pixelRatio: 2 });
    }
  }
}

// ---------- modes de vue
const savedPaint = new Map();
function dimBase(on) {
  for (const l of baseLayers) {
    if (l.type === 'background') continue;
    const props = l.type === 'fill' ? ['fill-opacity'] : l.type === 'line' ? ['line-opacity'] : l.type === 'symbol' ? ['text-opacity', 'icon-opacity'] : [];
    for (const p of props) {
      const key = l.id + '|' + p;
      if (!savedPaint.has(key)) savedPaint.set(key, map.getPaintProperty(l.id, p) ?? 1);
      map.setPaintProperty(l.id, p, on ? 0.12 : savedPaint.get(key));
    }
  }
}

function setMode(m) {
  if (m === 'cab' && !cabTrain) {
    cabTrain = pickCabTrain();
    if (!cabTrain) return toast(active.size ? T('noCabTrain') : T('lightFirst'));
  }
  mode = m;
  document.querySelectorAll('.modes button').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
  if (document.body.classList.contains('cab') !== (m === 'cab')) setTimeout(() => map.resize(), 380);
  document.body.classList.toggle('cab', m === 'cab');
  document.getElementById('cab-hud').classList.toggle('closed', m !== 'cab');
  document.getElementById('hint').classList.toggle('closed', !(m === '3d' || m === 'under'));
  const three = m !== 'plan';
  if (map.getLayer('buildings-3d')) {
    map.setLayoutProperty('buildings-3d', 'visibility', three ? 'visible' : 'none');
    map.setPaintProperty('buildings-3d', 'fill-extrusion-opacity', m === 'under' ? 0.16 : 0.88);
  }
  map.setLayoutProperty('trains-3d', 'visibility', three ? 'visible' : 'none');
  map.setLayoutProperty('lines-glow', 'visibility', m === 'under' || focus ? 'visible' : 'none');
  const fade = three ? ['interpolate', ['linear'], ['zoom'], 15.3, 1, 16.3, 0] : 1;
  map.setPaintProperty('trains', 'icon-opacity', fade);
  map.setPaintProperty('train-labels', 'text-opacity', fade);
  map.setLayoutProperty('train-labels', 'visibility', m === 'cab' ? 'none' : 'visible');
  map.setLayoutProperty('train-sel', 'visibility', m === 'cab' ? 'none' : 'visible');
  dimBase(m === 'under');
  if (m === 'plan') { cabTrain = null; map.easeTo({ pitch: 0, duration: 1000 }); }
  else if (m === '3d' || m === 'under') { cabTrain = null; map.easeTo({ pitch: m === 'under' ? 55 : 62, zoom: Math.max(map.getZoom(), 13.5), duration: 1200 }); }
  else if (m === 'cab') { cabBearing = null; hideCard(); }
}

function pickCabTrain() {
  const c = map.getCenter();
  let best = null, bd = Infinity;
  for (const tr of trains.values()) {
    if (!tr.shown || !active.has(group(tr.r))) continue;
    const d = seglen(tr.shown, [c.lng, c.lat]);
    if (d < bd && tr.moving) { bd = d; best = tr.id; }
  }
  return best;
}

// ---------- popups
const fmtMin = (t, now) => { const m = Math.round((t - now) / 60); return m <= 0 ? T('atPlatform') : m + ' min'; };
const bulletHtml = (r, cls = '') => `<span class="bullet ${cls}${/X$/.test(r) ? ' diamond' : ''}" style="background:${routeColor(r)};color:${routeText(r)}"><span>${label(r)}</span></span>`;

function trainHtml(tr) {
  const now = nowS();
  const rows = tr.s.filter((x) => (x[1] || x[2]) >= now - 30 && stationById[x[0]]).slice(0, 6)
    .map((x) => `<tr><td>${esc(stationById[x[0]].name)}</td><td>${fmtMin(x[1] || x[2], now)}</td></tr>`).join('');
  const dir = tr.d === 'N' ? 'Uptown' : 'Downtown';
  return `<div class="pop"><h3>${bulletHtml(tr.r, 'lg')} ${esc(destination(tr))}</h3>
    <div class="meta">${dir}${tr.n ? ' · ' + T('trainNo') + ' ' + esc(tr.n.trim()) : ''} · ${tr.moving ? T('moving') : T('atPlatform')}</div>
    <div class="sec">${T('nextStops')}</div>
    <table>${rows || `<tr><td class="muted">${T('noPred')}</td><td></td></tr>`}</table>
    <div class="actions"><button onclick="enterCab('${esc(tr.id)}')">${T('cabView')}</button><button onclick="selectLine('${group(tr.r)}')">${T('line')} ${label(tr.r)}</button></div></div>`;
}

// panneau de droite : fiche (rame, station) par-dessus la ligne détaillée, « Retour » revient à la ligne
function renderDetail() {
  const info = !!cardKind, line = !!focus, open = info || line;
  document.getElementById('infoView').classList.toggle('hidden', !info);
  document.getElementById('lineView').classList.toggle('hidden', info || !line);
  document.getElementById('detailBack').classList.toggle('hidden', !(info && line));
  document.getElementById('detail').classList.toggle('closed', !open);
  document.body.classList.toggle('detail-open', open);
}
function showCard(html, kind) {
  const c = document.getElementById('infoView');
  if (c.innerHTML !== html) c.innerHTML = html;
  cardKind = kind;
  renderDetail();
}
function hideCard() {
  if (cardKind === 'trip') clearTrip();
  popupTrain = null; cardKind = null;
  renderDetail();
}
window.hideCard = hideCard;

function openTrain(id) {
  const tr = trains.get(id);
  if (!tr || !tr.shown) return;
  popupTrain = id;
  showCard(trainHtml(tr), 'train');
}

function railRoute(t) { return ((R.routes[t.ag] || {})[t.routeId]) || { name: t.ag === 'LIRR' ? 'Long Island Rail Road' : 'Metro-North', color: t.ag === 'LIRR' ? '#0039a6' : '#ee0034' }; }
function railStation(ag, id) { const s = (R.stations[ag] || {})[id]; return s ? s[0] : id || ''; }

function railHtml(t) {
  const r = railRoute(t);
  const now = nowS();
  const delay = t.delay == null ? '' : Math.abs(t.delay) < 90 ? T('onTime') : (t.delay > 0 ? T('late', Math.round(t.delay / 60)) : T('early', Math.round(-t.delay / 60)));
  return `<div class="pop"><h3><span class="rail-chip ${t.ag.toLowerCase()}">${t.ag}</span> ${esc(t.dest ? railStation(t.ag, t.dest) : r.name)}</h3>
    <div class="meta" style="color:${r.color}">${esc(r.name)}${t.num ? ' · ' + T('trainNo') + ' ' + esc(t.num) : ''}</div>
    <table>${t.next ? `<tr><td>${T('nextStop')} : ${esc(railStation(t.ag, t.next))}</td><td>${t.nextT ? fmtMin(t.nextT, now) : ''}</td></tr>` : ''}
    <tr><td>${delay || T('gpsPos')}</td><td>GPS</td></tr></table></div>`;
}

function openRail(id) {
  const t = rail.get(id);
  if (!t) return;
  popupTrain = id;
  showCard(railHtml(t), 'rail');
}

function openStation(id) {
  popupTrain = null;
  const s = stationById[id];
  const now = nowS();
  const arrivals = [];
  for (const tr of trains.values()) for (const x of tr.s) if (x[0] === id && (x[1] || x[2]) >= now - 20) arrivals.push([x[1] || x[2], tr]);
  arrivals.sort((a, b) => a[0] - b[0]);
  const rows = arrivals.slice(0, 10).map(([t, tr]) => `<tr><td><span class="bl">${bulletHtml(tr.r, 'sm')}</span>${esc(destination(tr))}</td><td>${fmtMin(t, now)}</td></tr>`).join('');
  const al = alerts.filter((a) => a.stops.some((x) => x.replace(/[NS]$/, '') === id)).slice(0, 2).map((a) => `<div class="meta">⚠ ${esc(a.header)}</div>`).join('');
  const lit = s.routes.map(group).filter((g) => active.has(g) || planning());
  showCard(`<div class="pop"><h3>${esc(s.name)}</h3><div style="display:flex;gap:4px;margin-bottom:8px">${s.routes.map((r) => bulletHtml(r, 'sm')).join('')}</div>${al}
    <div class="sec">${T('nextDepartures')}</div>
    <table>${rows || `<tr><td class="muted">${lit.length ? T('noDeparture') : T('lightStation')}</td><td></td></tr>`}</table>
    <div class="actions"><button onclick="tripSet('from','${esc(id)}')">${T('fromHere')}</button><button class="alt" onclick="tripSet('to','${esc(id)}')">${T('goThere')}</button></div></div>`, 'station:' + id);
}

window.enterCab = (id) => { cabTrain = id; setMode('cab'); };

// ---------- panneau de ligne : trajet complet et trafic
function linePattern(g) {
  // le plus long gabarit vers le sud (ordre nord -> sud), sinon le plus long vers le nord, inversé
  let best = null;
  for (const [k, list] of Object.entries(S.patterns)) {
    const rd = routeDirOf(k);
    if (!rd) continue;
    const [r, d] = rd.split('|');
    if (g === 'S' ? r !== 'GS' : r !== g) continue;
    const l = d === 'S' ? list : list.slice().reverse();
    if (!best || l.length > best.length) best = l;
  }
  return best || [];
}

function lineStatus(g) {
  const routes = Object.keys(S.routes).filter((r) => group(r) === g);
  return alerts.filter((a) => a.routes.some((r) => routes.includes(r))).sort((a, b) => b.rank - a.rank);
}

function statusColor(rank) {
  if (!rank) return 'var(--good)';
  if ([27, 28, 29, 30, 34, 35].includes(rank)) return 'var(--bad)';
  if (rank >= 24) return 'var(--warn)';
  return '#4a90e2';
}

// ---------- sélection des lignes : rien n'est allumé au départ, chaque ligne allumée passe en direct
const GREY = '#3a3d44';
function applyLineStyle() {
  const act = ['literal', [...active]];
  const on = ['in', ['get', 'g'], act];
  map.setPaintProperty('lines', 'line-color', ['case', on, ['get', 'c'], GREY]);
  map.setPaintProperty('lines', 'line-width', ['interpolate', ['linear'], ['zoom'],
    10, ['case', on, 2.6, 0.8], 14, ['case', on, 5, 1.6], 17, ['case', on, 10, 3], 21, ['case', on, 48, 10]]);
  map.setPaintProperty('lines-casing', 'line-opacity', ['case', on, 1, 0]);
  map.setPaintProperty('lines-casing', 'line-width', ['interpolate', ['linear'], ['zoom'], 10, 5, 14, 9, 17, 16, 21, 60]);
  map.setLayoutProperty('lines', 'line-sort-key', ['case', on, 1, 0]);
  map.setPaintProperty('lines-glow', 'line-opacity', focus ? ['case', ['==', ['get', 'g'], focus], 0.5, 0] : 0);
  map.setLayoutProperty('lines-glow', 'visibility', mode === 'under' || focus ? 'visible' : 'none');
  const stf = active.size ? ['any', ...[...active].map((g) => ['in', ',' + g + ',', ['get', 'gs']])] : ['in', ',-,', ['get', 'gs']];
  map.setFilter('stations', stf); map.setFilter('station-names', stf);
  // régional : branches allumées en couleur, les autres en gris
  const ron = ['in', ['get', 'k'], ['literal', [...railActive]]];
  map.setPaintProperty('rail-lines', 'line-color', ['case', ron, ['get', 'c'], GREY]);
  map.setPaintProperty('rail-lines', 'line-opacity', ['case', ron, 0.95, 0.6]);
  map.setPaintProperty('rail-lines', 'line-width', ['interpolate', ['linear'], ['zoom'], 9, ['case', ron, 1.6, 0.7], 14, ['case', ron, 3.6, 1.4]]);
  map.setPaintProperty('rail-lines-casing', 'line-opacity', ['case', ron, 0.8, 0]);
  const ags = [...new Set([...railActive].map((k) => k.split(':')[0]))];
  const rsf = ['in', ['get', 'a'], ['literal', ags]];
  map.setFilter('rail-stations', rsf); map.setFilter('rail-names', rsf);
}

function linesChanged() {
  applyLineStyle();
  renderLegendState();
  syncUrl();
  schedulePoll(100);
}

function toggleLine(g) {
  if (active.has(g)) {
    active.delete(g);
    if (focus === g) setFocus([...active].pop() || null, false);
  } else {
    active.add(g);
    setFocus(g, true);
  }
  linesChanged();
}

function setLines(list) {
  active.clear();
  for (const g of list) active.add(g);
  if (!active.has(focus)) setFocus(null);
  linesChanged();
}

function toggleBranch(k) {
  railActive.has(k) ? railActive.delete(k) : railActive.add(k);
  linesChanged();
}

function toggleAgency(ag) {
  const keys = Object.keys(R.routes[ag]).map((r) => ag + ':' + r);
  const any = keys.some((k) => railActive.has(k));
  for (const k of keys) any ? railActive.delete(k) : railActive.add(k);
  linesChanged();
}

// ligne détaillée dans le panneau (trajet complet + trafic) ; fit = recadrer la carte dessus
function setFocus(g, fit = false) {
  focus = g;
  applyLineStyle();
  renderLegendState();
  if (!focus) { renderDetail(); return; }
  hideCard();
  const pat = linePattern(focus);
  if (fit && pat.length && mode !== 'cab') {
    const b = new maplibregl.LngLatBounds();
    for (const id of pat) { const s = stationById[id]; if (s) b.extend([s.lon, s.lat]); }
    const wide = window.innerWidth > 700;
    map.fitBounds(b, { padding: wide ? { top: 40, bottom: 40, left: 40, right: 400 } : { top: 40, bottom: window.innerHeight * 0.55, left: 30, right: 30 }, bearing: map.getBearing(), pitch: map.getPitch(), duration: 1200, maxZoom: 14 });
  }
  stripPat = null;
  renderLinePanel(false);
}
window.selectLine = (g) => (active.has(g) ? setFocus(g, true) : toggleLine(g));

function syncUrl() {
  const q = new URLSearchParams(location.search);
  q.delete('line');
  active.size ? q.set('lines', [...active].join(',')) : q.delete('lines');
  railActive.size ? q.set('rail', [...railActive].join(',')) : q.delete('rail');
  const qs = q.toString().replace(/%2C/g, ',').replace(/%3A/g, ':');
  history.replaceState(history.state, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
}

let toastT = null;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('closed');
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.add('closed'), 3200);
}

let stripPat = null;
function renderLinePanel(soft) {
  if (!focus) return;
  const r = focus === 'S' ? 'GS' : focus;
  const info = routeOf(r);
  const pat = linePattern(focus);
  const tabs = document.getElementById('lineTabs');
  tabs.innerHTML = active.size > 1 ? [...active].sort((x, y) => ORDER.indexOf(x) - ORDER.indexOf(y)).map((g) => {
    const rr = g === 'S' ? 'GS' : g;
    return `<button class="bullet sm${g === focus ? ' cur' : ''}" data-g="${g}" style="background:${routeColor(rr)};color:${routeText(rr)}" title="${esc(routeOf(rr).long || '')}"><span>${label(rr)}</span></button>`;
  }).join('') : '';
  tabs.querySelectorAll('button').forEach((b) => (b.onclick = () => setFocus(b.dataset.g, true)));
  const head = document.getElementById('lineHead');
  head.innerHTML = `${bulletHtml(r, 'lg')}<div><div class="name">${esc(info.long || info.name)}</div><div class="sub">${pat.length} ${T('stationsWord')} · ${esc((stationById[pat[0]] || {}).name || '')} ↔ ${esc((stationById[pat[pat.length - 1]] || {}).name || '')}</div></div>`;
  const al = lineStatus(focus);
  const top = al[0];
  document.getElementById('lineStatus').innerHTML = `<span class="dot" style="background:${statusColor(top && top.rank)}"></span>${top ? esc(top.status || T('alert')) : 'Good Service'}<span style="margin-left:auto;font-weight:400;color:var(--muted);font-size:11px">${al.length ? T('alerts', al.length) : ''}</span>`;
  document.getElementById('lineAlerts').innerHTML = al.slice(0, 6).map((a) => `<details><summary><b>${esc(a.status)}</b>${esc(a.header)}</summary>${a.description ? `<p>${esc(a.description)}</p>` : ''}</details>`).join('');
  if (soft && stripPat) return;
  stripPat = pat;
  const strip = document.getElementById('strip');
  const H = 24;
  let html = `<div class="strip-inner" style="height:${pat.length * H + 8}px"><div class="st-line" style="top:${H / 2}px;height:${Math.max(0, (pat.length - 1) * H)}px;background:${info.color}"></div>`;
  pat.forEach((id, i) => {
    const s = stationById[id] || { name: id, routes: [] };
    html += `<div class="st-row" style="top:${i * H}px" data-id="${id}"><div class="st-dot" style="top:${(H - 10) / 2}px"></div><div class="st-name${s.routes.length > 3 ? ' major' : ''}">${esc(s.name)}</div></div>`;
  });
  html += '<div id="marks"></div></div>';
  strip.innerHTML = html;
  strip.querySelectorAll('.st-row').forEach((el) => (el.onclick = () => { const s = stationById[el.dataset.id]; if (s) { map.flyTo({ center: [s.lon, s.lat], zoom: Math.max(map.getZoom(), 15) }); openStation(el.dataset.id); } }));
  updateStrip();
}

function updateStrip() {
  if (!focus || !stripPat) return;
  const marks = document.getElementById('marks');
  if (!marks) return;
  const idx = new Map(stripPat.map((id, i) => [id, i]));
  const H = 24;
  let n = 0, s = 0, html = '';
  for (const tr of trains.values()) {
    if (group(tr.r) !== focus || !tr.pos) continue;
    const p = tr.pos;
    const a = idx.get(p.from), b = idx.get(p.next);
    let y;
    if (a != null && b != null) y = a + (b - a) * (p.f || 0);
    else if (a != null) y = a; else if (b != null) y = b; else continue;
    const north = tr.d === 'N';
    north ? n++ : s++;
    html += `<div class="tr-mark ${north ? 'n' : 's'}" title="${esc(label(tr.r) + ' → ' + destination(tr))}" data-id="${esc(tr.id)}" style="top:${y * H + 6}px;${north ? 'border-bottom-color' : 'border-top-color'}:${routeColor(tr.r)}"></div>`;
  }
  marks.innerHTML = html;
  marks.querySelectorAll('.tr-mark').forEach((el) => (el.onclick = () => { const tr = trains.get(el.dataset.id); if (tr && tr.shown) { map.flyTo({ center: tr.shown, zoom: Math.max(map.getZoom(), 14.5) }); openTrain(tr.id); } }));
  document.getElementById('lineCounts').textContent = `${n} ▲ · ${s} ▼ ${T('onLine')}`;
}

// ---------- légende et boutons
const shortBranch = (n) => n.replace(/ Branch$/, '').replace(/ Service$/, '');
function buildLegend() {
  const el = document.getElementById('legend');
  el.innerHTML = '';
  for (const row of LEGEND_ROWS) {
    const grp = document.createElement('div');
    grp.className = 'lg-grp';
    for (const g of row) {
      const r = g === 'S' ? 'GS' : g;
      if (!S.routes[r]) continue;
      const b = document.createElement('button');
      b.className = 'bullet tog';
      b.dataset.g = g;
      b.style.setProperty('--c', routeColor(r));
      b.style.setProperty('--t', routeText(r));
      b.innerHTML = `<span>${label(r)}</span><span class="n"></span>`;
      b.title = (S.routes[r].long || '') + ' : ' + T('toggle');
      b.setAttribute('aria-pressed', 'false');
      b.onclick = () => toggleLine(g);
      grp.appendChild(b);
    }
    el.appendChild(grp);
  }
  document.getElementById('allSub').onclick = () => setLines(ORDER.filter((g) => S.routes[g === 'S' ? 'GS' : g]));
  document.getElementById('noneSub').onclick = () => setLines([]);

  const rl = document.getElementById('rail-legend');
  rl.innerHTML = '';
  for (const ag of ['LIRR', 'MNR']) {
    const box = document.createElement('div');
    box.className = 'rail-ag';
    const full = ag === 'LIRR' ? 'Long Island Rail Road' : 'Metro-North';
    box.innerHTML = `<button class="rail-master" data-a="${ag}"><span class="rail-chip ${ag.toLowerCase()}">${ag}</span><span>${full}</span><span class="state"></span></button><div class="branches"></div>`;
    const br = box.querySelector('.branches');
    const routes = Object.entries(R.routes[ag]).sort((x, y) => x[1].name.localeCompare(y[1].name));
    for (const [rid, info] of routes) {
      const b = document.createElement('button');
      b.className = 'branch';
      b.dataset.k = ag + ':' + rid;
      b.style.setProperty('--c', info.color);
      b.innerHTML = `<i></i>${esc(shortBranch(info.name))}<span class="cnt"></span>`;
      b.onclick = () => toggleBranch(b.dataset.k);
      br.appendChild(b);
    }
    box.querySelector('.rail-master').onclick = () => toggleAgency(ag);
    rl.appendChild(box);
  }

  document.querySelectorAll('.modes button').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
  document.getElementById('detailClose').onclick = () => { if (cardKind === 'trip') clearTrip(); cardKind = null; popupTrain = null; setFocus(null); };
  document.getElementById('detailBack').onclick = () => hideCard();
  document.getElementById('collapse').onclick = () => { document.body.classList.toggle('collapsed'); setTimeout(() => map.resize(), 380); };
  document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
  setupTrip();
  document.getElementById('langBtn').onclick = () => setLang(LANG === 'fr' ? 'en' : 'fr');
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (cardKind) hideCard(); else if (mode === 'cab') setMode('3d'); else if (focus) setFocus(null);
  });
  setupOrbit();
  document.getElementById('cabExit').onclick = () => setMode('3d');
  document.getElementById('cabNext').onclick = () => {
    const ids = [...trains.values()].filter((t) => t.moving && t.id !== cabTrain && active.has(group(t.r))).map((t) => t.id);
    if (ids.length) { cabTrain = ids[Math.floor(Math.random() * ids.length)]; cabBearing = null; }
  };
}

// état visuel des pastilles et des branches (allumée, en chargement, ligne détaillée)
function renderLegendState() {
  const loadingFeeds = new Set([...feedState].filter(([, st]) => st.loading && !st.ts).map(([f]) => f));
  document.querySelectorAll('#legend .bullet').forEach((b) => {
    const g = b.dataset.g, on = active.has(g);
    b.classList.toggle('on', on);
    b.classList.toggle('focus', g === focus);
    b.setAttribute('aria-pressed', on);
    b.classList.toggle('loading', on && [].concat(SUB_FEED[g] || []).some((f) => loadingFeeds.has('nyct%2F' + f)));
  });
  document.querySelectorAll('.branch').forEach((b) => {
    const on = railActive.has(b.dataset.k);
    b.classList.toggle('on', on);
    b.classList.toggle('loading', on && loadingFeeds.has(RAIL_FEEDS[b.dataset.k.split(':')[0]]));
  });
  document.querySelectorAll('.rail-master').forEach((b) => {
    const ag = b.dataset.a, keys = Object.keys(R.routes[ag]).map((r) => ag + ':' + r);
    const n = keys.filter((k) => railActive.has(k)).length;
    b.classList.toggle('on', n > 0);
    b.querySelector('.state').textContent = n === 0 ? T('allOn') : n === keys.length ? T('allOff') : `${n}/${keys.length} · ${T('off')}`;
  });
  document.getElementById('emptyHint').classList.toggle('hidden', active.size + railActive.size > 0);
}

// En 3D : glisser = tourner autour du centre et incliner ; Maj + glisser = se déplacer
function setupOrbit() {
  const box = map.getContainer();
  let o = null;
  box.addEventListener('mousedown', (e) => {
    if (!(mode === '3d' || mode === 'under') || e.button !== 0 || e.shiftKey || !map.getCanvasContainer().contains(e.target)) return;
    o = { x: e.clientX, y: e.clientY, b: map.getBearing(), p: map.getPitch(), moved: false };
    e.stopPropagation(); e.preventDefault();
    map.getCanvas().style.cursor = 'grabbing';
  }, true);
  window.addEventListener('mousemove', (e) => {
    if (!o) return;
    const dx = e.clientX - o.x, dy = e.clientY - o.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) o.moved = true;
    map.jumpTo({ bearing: o.b - dx * 0.35, pitch: Math.max(0, Math.min(85, o.p - dy * 0.3)) });
  });
  window.addEventListener('mouseup', (e) => {
    if (!o) return;
    const moved = o.moved; o = null;
    map.getCanvas().style.cursor = '';
    if (!moved) { const r = map.getCanvas().getBoundingClientRect(); handleClick({ x: e.clientX - r.left, y: e.clientY - r.top }); }
  });
}

// ---------- langue de l'interface (FR / EN)
function setLang(l) {
  LANG = l;
  try { localStorage.setItem('nytube.lang', l); } catch (e) { /* stockage indisponible */ }
  applyI18n();
  document.querySelectorAll('#legend .bullet').forEach((b) => { const r = b.dataset.g === 'S' ? 'GS' : b.dataset.g; b.title = (S.routes[r].long || '') + ' : ' + T('toggle'); });
  renderLegendState();
  if (focus) renderLinePanel(false);
  trip.sig = '';
  if (!planning()) document.getElementById('tripOut').innerHTML = `<p class="muted">${T('tripIntro')}</p>`;
  updateTrip(nowS());
  if (cardKind === 'trip' && trip.shown) showCard(itineraryHtml(trip.shown), 'trip');
  else if (cardKind === 'train' && popupTrain) openTrain(popupTrain);
  else if (cardKind === 'rail' && popupTrain) openRail(popupTrain);
}

// ---------- onglets du panneau de gauche
function showTab(t) {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  document.getElementById('tab-lines').classList.toggle('hidden', t !== 'lines');
  document.getElementById('tab-trip').classList.toggle('hidden', t !== 'trip');
  if (document.body.classList.contains('collapsed')) { document.body.classList.remove('collapsed'); setTimeout(() => map.resize(), 380); }
}

// ---------- calculateur de trajet : métro + LIRR + Metro-North, direct ou avec une correspondance,
// d'après les prévisions MTA en direct ; compte à rebours et « faut-il courir ? » selon le temps de marche
let complexes = [], complexOf = {}, places = {};
const walkLink = new Map();          // "a|b" -> secondes de marche entre deux stations proches
const trip = { from: null, to: null, walk: 5, opts: [], sig: '', dirty: true, at: 0, sel: null, me: null };
const norm = (x) => x.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/\bstreet\b/g, 'st').replace(/\bavenue\b/g, 'av').replace(/\bave\b/g, 'av').replace(/[^a-z0-9]+/g, ' ').trim();
const planning = () => !!(trip.from && trip.to);
const isRail = (id) => /^(LIRR|MNR):/.test(id);
const placeName = (id) => (places[id] || {}).name || id;

// Grand Central Madison (LIRR) sous Grand Central (MNR, métro) ; Broadway Junction ; Yankee Stadium ; Far Rockaway
const LINKS = [['LIRR:349', 'MNR:1'], ['LIRR:349', '631'], ['LIRR:349', '723'], ['LIRR:349', '901'],
  ['LIRR:50', 'A51'], ['LIRR:50', 'L22'], ['LIRR:50', 'J27'], ['MNR:622', '414'], ['MNR:622', 'D11'], ['LIRR:65', 'H11']];
const footLinks = new Map();
const RENAME = { 'LIRR:349': 'Grand Central Madison' };
const COMPLEX_NAME = { 'MNR:1': 'Grand Central' }; // métro 42 St + Metro-North + LIRR (Madison) sous un seul nom
function buildComplexes() {
  // lieux : stations de métro + gares LIRR / MNR ("LIRR:237")
  for (const st of S.stations) places[st.id] = { id: st.id, name: st.name, lon: st.lon, lat: st.lat, lines: st.routes.map(group).filter((g) => ORDER.includes(g)) };
  for (const [ag, list] of Object.entries(R.stations)) for (const [id, [name, lon, lat]] of Object.entries(list)) places[ag + ':' + id] = { id: ag + ':' + id, name: RENAME[ag + ':' + id] || name, lon, lat, lines: [ag], ag };
  const parent = {};
  const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const join = (a, b) => { parent[find(a)] = find(b); };
  for (const id of Object.keys(places)) parent[id] = id;
  // correspondances officielles du métro
  for (const [a, list] of Object.entries(S.transfers || {})) for (const [b] of list) if (parent[a] && parent[b]) join(a, b);
  // gare régionale à moins de 260 m d'une station (métro ou autre compagnie) : correspondance à pied
  const rails = Object.values(places).filter((p) => p.ag);
  const all = Object.values(places);
  for (const r of rails) for (const p of all) {
    if (p === r || (p.ag && p.ag === r.ag)) continue;
    const d = seglen([r.lon, r.lat], [p.lon, p.lat]) * M_LAT;
    if (d < 260) { join(r.id, p.id); const w = Math.round(150 + d / 1.2); walkLink.set(r.id + '|' + p.id, w); walkLink.set(p.id + '|' + r.id, w); }
  }
  // grandes gares un peu plus éloignées de leur station de métro, mais reliées par des couloirs ou à quelques minutes à pied
  for (const [a, b] of LINKS) if (places[a] && places[b]) {
    join(a, b);
    const w = Math.round(150 + seglen([places[a].lon, places[a].lat], [places[b].lon, places[b].lat]) * M_LAT / 1.2);
    walkLink.set(a + '|' + b, w); walkLink.set(b + '|' + a, w);
  }
  // correspondances à pied entre stations proches mais non reliées (ex. 59 St (4/5/6) → Lexington Av/63 St (F)) :
  // jusqu'à 500 m, 2 min de battement + la marche
  const pl = Object.values(places);
  for (let i = 0; i < pl.length; i++) for (let j = i + 1; j < pl.length; j++) {
    const a = pl[i], b = pl[j];
    if (Math.abs(a.lat - b.lat) > 0.005 || find(a.id) === find(b.id)) continue;
    const d = seglen([a.lon, a.lat], [b.lon, b.lat]) * M_LAT;
    if (d > 500) continue;
    const w = 120 + walkSecs(d);
    (footLinks.get(a.id) || footLinks.set(a.id, []).get(a.id)).push([b.id, w]);
    (footLinks.get(b.id) || footLinks.set(b.id, []).get(b.id)).push([a.id, w]);
    if (!walkLink.has(a.id + '|' + b.id)) { walkLink.set(a.id + '|' + b.id, w); walkLink.set(b.id + '|' + a.id, w); }
  }
  const groups = {};
  for (const id of Object.keys(places)) (groups[find(id)] = groups[find(id)] || []).push(id);
  complexes = Object.values(groups).map((ids) => {
    const byLines = ids.slice().sort((a, b) => places[b].lines.length - places[a].lines.length);
    const names = [...new Set(byLines.map((id) => places[id].name))];
    const lines = [...new Set(ids.flatMap((id) => places[id].lines))].sort((a, b) => lineRank(a) - lineRank(b));
    const xs = ids.map((id) => places[id]);
    const fixed = ids.map((id) => COMPLEX_NAME[id]).find(Boolean);
    const c = { ids, name: fixed || names.slice(0, 2).join(' / '), lines, key: norm(names.join(' ')),
      lon: xs.reduce((a, p) => a + p.lon, 0) / xs.length, lat: xs.reduce((a, p) => a + p.lat, 0) / xs.length };
    for (const id of ids) complexOf[id] = c;
    return c;
  });
}
const lineRank = (g) => (ORDER.includes(g) ? ORDER.indexOf(g) : 100 + (g === 'LIRR' ? 0 : 1));
const lineBadge = (g, cls = 'xs') => (g === 'LIRR' || g === 'MNR') ? `<span class="rail-chip mini ${g.toLowerCase()}">${g}</span>` : bulletHtml(g === 'S' ? 'GS' : g, cls);

function searchStations(q) {
  const toks = norm(q).split(' ').filter(Boolean);
  if (!toks.length) return [];
  return complexes.map((c) => {
    const w = c.key.split(' ');
    if (!toks.every((tk) => w.some((x) => x.startsWith(tk)))) return null;
    const score = (norm(c.name).startsWith(toks.join(' ')) ? 0 : 1) * 100 + c.name.length - c.lines.length * 2;
    return [score, c];
  }).filter(Boolean).sort((a, b) => a[0] - b[0]).slice(0, 8).map((x) => x[1]);
}

function transferTime(a, b) {
  if (a === b) return isRail(a) ? 180 : 120;
  const l = (S.transfers[a] || []).find((x) => x[0] === b);
  if (l) return l[1];
  return walkLink.get(a + '|' + b) || 240;
}

const stopT = (x) => x[2] || x[1];
const arrT = (x) => x[1] || x[2];
const tripKey = (t) => (t.ag ? t.ag + ':' + t.routeId : group(t.r));
function legOf(t, i, j) {
  return { id: t.id, kind: t.ag ? 'r' : 'm', r: t.r, ag: t.ag, routeId: t.routeId, from: t.s[i][0], to: t.s[j][0], dep: stopT(t.s[i]), arr: arrT(t.s[j]), i, j };
}

// Calcul d'itinéraire, deux étages :
//  1. « Connection Scan » sur les horaires temps réel de tous les trains (métro, LIRR, MNR) : arrivée au
//     plus tôt, autant de correspondances que nécessaire ;
//  2. si les prévisions MTA ne vont pas assez loin dans le temps, recherche sur le réseau théorique
//     (gabarits de lignes, temps de parcours médians, attente moyenne), puis chaque tronçon est recalé
//     sur un vrai train annoncé quand il en existe un. On ne refuse jamais un trajet.
let conns = [], connsAt = -1;
function buildConns(now) {
  conns = [];
  for (const tr of [...trains.values(), ...railTrips.values()]) {
    for (let i = 0; i < tr.s.length - 1; i++) {
      const a = tr.s[i], b = tr.s[i + 1], d = stopT(a), r = arrT(b);
      if (!d || !r || r < d || d < now - 60 || !places[a[0]] || !places[b[0]]) continue;
      conns.push([d, r, a[0], b[0], tr, i]);
    }
  }
  conns.sort((x, y) => x[0] - y[0]);
}

function csa(start, A, B) {
  const ready = new Map(), arr = new Map(), boarded = new Map();
  for (const [s, w] of A) ready.set(s, { t: start + w, lab: null });
  let best = Infinity, bestLab = null;
  for (const [d, r, from, to, tr, i] of conns) {
    if (d < start) continue;
    if (d > best) break;
    let b = boarded.get(tr);
    if (!b) {
      const rd = ready.get(from);
      if (!rd || rd.t > d) continue;
      b = { i, prev: rd.lab };
      boarded.set(tr, b);
    }
    if (r >= (arr.get(to) ?? Infinity)) continue;
    arr.set(to, r);
    const L = { tr, b, j: i + 1 };
    if (B.has(to)) { const tot = r + B.get(to); if (tot < best) { best = tot; bestLab = L; } if (!B.get(to)) continue; }
    const c = complexOf[to];
    for (const Y of c ? c.ids : [to]) {
      const rt = r + transferTime(to, Y), cur = ready.get(Y);
      if (!cur || rt < cur.t) ready.set(Y, { t: rt, lab: L });
    }
    for (const [Y, w] of footLinks.get(to) || []) {
      const rt = r + w, cur = ready.get(Y);
      if (!cur || rt < cur.t) ready.set(Y, { t: rt, lab: L });
    }
  }
  if (!bestLab) return null;
  const legs = [];
  for (let L = bestLab; L; L = L.b.prev) legs.unshift(legOf(L.tr, L.b.i, L.j));
  return legs;
}

// réseau théorique : un gabarit = une suite d'arrêts d'une ligne dans un sens, avec temps cumulés
let pats = null, stopPats = null;
function buildPatterns() {
  pats = []; stopPats = new Map();
  const add = (p) => {
    const k = pats.length;
    pats.push(p);
    p.stops.forEach((s, pos) => { let l = stopPats.get(s); if (!l) stopPats.set(s, (l = [])); l.push([k, pos]); });
  };
  for (const [key, list] of Object.entries(S.patterns)) {
    const r = key.split('.')[0];
    if (!list.every((s) => places[s])) continue;
    const times = [0];
    for (let i = 1; i < list.length; i++) { const sg = segment(list[i - 1], list[i]); times.push(times[i - 1] + (sg ? sg.t : 120)); }
    add({ kind: 'm', r, line: group(r), stops: list, times, wait: 300 });
  }
  const seen = new Set();
  for (const tr of railTrips.values()) {
    const stops = tr.s.map((x) => x[0]);
    const sig = tr.ag + tr.routeId + stops.join(',');
    if (seen.has(sig) || !stops.every((s) => places[s])) continue;
    seen.add(sig);
    const t0 = arrT(tr.s[0]);
    add({ kind: 'r', ag: tr.ag, routeId: tr.routeId, line: tr.ag + ':' + tr.routeId, stops, times: tr.s.map((x) => Math.max(0, arrT(x) - t0)), wait: 900 });
  }
}

function staticRoute(start, A, B) {
  if (!pats) buildPatterns();
  // Dijkstra sur des états « à pied à la station s » et « dans le gabarit p à la position pos »
  const dist = new Map(), prev = new Map(), heap = [];
  const push = (k, t, pk, info) => { if (t < (dist.get(k) ?? Infinity)) { dist.set(k, t); prev.set(k, [pk, info]); hpush(heap, [t, k]); } };
  for (const [s, w] of A) push('f|' + s, start + w, null, null);
  let goal = null;
  while (heap.length) {
    const [t, k] = hpop(heap);
    if (t > (dist.get(k) ?? Infinity)) continue;
    if (t > start + 4 * 3600) break;
    if (k === 'g') { goal = k; break; }
    const parts = k.split('|');
    if (parts[0] === 'f') {
      const s = parts[1];
      if (B.has(s)) { push('g', t + B.get(s), k, 'egress'); if (!B.get(s)) continue; }
      for (const [p, pos] of stopPats.get(s) || []) if (pos < pats[p].stops.length - 1) push('r|' + p + '|' + pos, t + pats[p].wait, k, 'board');
      const c = complexOf[s];
      if (c) for (const Y of c.ids) if (Y !== s) push('f|' + Y, t + transferTime(s, Y), k, 'walk');
      if (prev.get(k) && prev.get(k)[1] === 'alight') for (const [Y, w] of footLinks.get(s) || []) push('f|' + Y, t + w, k, 'walk');
    } else {
      const p = +parts[1], pos = +parts[2], P = pats[p];
      const s = P.stops[pos];
      if (pos > 0) push('f|' + s, t + (B.has(s) ? 0 : 60), k, 'alight');
      if (pos < P.stops.length - 1) push('r|' + p + '|' + (pos + 1), t + Math.max(30, P.times[pos + 1] - P.times[pos]), k, 'ride');
    }
  }
  if (!goal) return null;
  // reconstitution des tronçons (gabarit, position de montée, position de descente)
  const chain = [];
  for (let k = goal; k; k = prev.get(k)[0]) chain.unshift(k);
  const legs = [];
  let cur = null;
  for (const k of chain) {
    const parts = k.split('|');
    if (parts[0] === 'r') {
      const p = +parts[1], pos = +parts[2];
      if (!cur || cur.p !== p) { cur = { p, a: pos, b: pos }; legs.push(cur); } else cur.b = pos;
    } else cur = null;
  }
  const first = legs.find((l) => l.b > l.a);
  return anchor(legs.filter((l) => l.b > l.a), start + (first ? A.get(pats[first.p].stops[first.a]) || 0 : 0));
}

// recale chaque tronçon théorique sur le prochain vrai train de la même ligne, sinon horaire estimé
function anchor(raw, start) {
  const out = [];
  let ready = start;
  raw.forEach((x, k) => {
    const P = pats[x.p], from = P.stops[x.a], to = P.stops[x.b];
    if (k > 0) { const pv = out[k - 1]; ready = pv.arr + transferTime(pv.to, from); }
    let bestL = null;
    for (const tr of P.kind === 'r' ? railTrips.values() : trains.values()) {
      if (tripKey(tr) !== P.line) continue;
      const i = tr.s.findIndex((s) => s[0] === from && stopT(s) >= ready - 10);
      if (i < 0) continue;
      const j = tr.s.findIndex((s, m) => m > i && s[0] === to);
      if (j < 0) continue;
      const L = legOf(tr, i, j);
      if (!bestL || L.dep < bestL.dep) bestL = L;
    }
    if (bestL) { out.push(bestL); return; }
    const dep = ready + P.wait;
    const stops = P.stops.slice(x.a, x.b + 1).map((s, m) => { const tt = dep + P.times[x.a + m] - P.times[x.a]; return [s, tt, tt]; });
    out.push({ id: 'est:' + x.p + ':' + x.a, est: true, kind: P.kind, r: P.r, ag: P.ag, routeId: P.routeId, from, to, dep, arr: stops[stops.length - 1][1], stops, dest: P.stops[P.stops.length - 1] });
  });
  return out;
}

// petit tas binaire pour Dijkstra
function hpush(h, x) { h.push(x); let i = h.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } }
function hpop(h) {
  const top = h[0], last = h.pop();
  if (h.length) {
    h[0] = last; let i = 0;
    for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < h.length && h[l][0] < h[m][0]) m = l; if (r < h.length && h[r][0] < h[m][0]) m = r; if (m === i) break; [h[m], h[i]] = [h[i], h[m]]; i = m; }
  }
  return top;
}

function plan(now) {
  const A = access(trip.from), B = access(trip.to);
  if (connsAt !== trip.at || trip.dirty) { buildConns(now); pats = null; }
  const opts = [], seen = new Set();
  let start = now - 20;
  for (let n = 0; n < 8 && opts.length < 5; n++) {
    const legs = csa(start, A, B);
    if (!legs) break;
    const o = mkOpt(legs, A, B);
    const sig = legs.map((l) => l.id).join('+');
    if (!seen.has(sig)) { seen.add(sig); opts.push(o); }
    start = o.dep + 1;
    if (o.dep > now + 2 * 3600) break;
  }
  // pas (ou plus) de trajet dans l'horizon des prévisions : réseau théorique recalé sur les vrais trains
  // et aussi quand le réseau théorique trouve nettement plus rapide : les prévisions MTA ne couvrent pas encore les
  // trains qui partiront dans une heure (ex. Larchmont → Roosevelt Island : 4/5/6 jusqu'à 59 St puis F, plutôt
  // que le seul F déjà annoncé, qui fait le tour par Bleecker St)
  {
    const legs = staticRoute(now, A, B);
    if (legs && legs.length) {
      const o = mkOpt(legs, A, B), bestArr = Math.min(...opts.map((x) => x.arr));
      const sig = legs.map((l) => l.id).join('+');
      if (!seen.has(sig) && (!opts.length || o.arr < bestArr - 300)) opts.push(o);
    }
  }
  // même dernier train : on garde le départ le plus tardif ; puis on écarte ce qu'on ne peut plus attraper
  const lastLeg = new Map();
  for (const o of opts) { const k = o.legs[o.legs.length - 1].id, b = lastLeg.get(k); if (!b || o.dep > b.dep) lastLeg.set(k, o); }
  let keep = opts.filter((o) => lastLeg.get(o.legs[o.legs.length - 1].id) === o);
  // pas d'aller-retour : une correspondance plus loin de l'arrivée que le départ lui-même (ex. remonter à Harrison pour
  // reprendre un express vers Grand Central) n'est gardée que s'il n'y a rien d'autre
  const dB = (id) => { const p = places[id], c = trip.to; return p ? seglen([p.lon, p.lat], [c.lon, c.lat]) * M_LAT : 0; };
  const back = (o) => o.legs.length > 1 && o.legs.slice(1).some((l) => dB(l.from) > dB(o.legs[0].from) + 800);
  if (keep.some((o) => !back(o))) keep = keep.filter((o) => !back(o));
  const reach = keep.filter((o) => verdict(o.go, now).cls !== 'late');
  if (reach.length) keep = reach;
  return keep.sort((a, b) => a.go - b.go || a.arr - b.arr).slice(0, 5);
}

// une option : les tronçons en train, plus la marche depuis / vers un lieu (adresse, monument…) ;
// go = heure à laquelle partir du lieu de départ, arr = arrivée au lieu d'arrivée
function mkOpt(legs, A, B) {
  const walkIn = A.get(legs[0].from) || 0, walkOut = B.get(legs[legs.length - 1].to) || 0;
  return { legs, walkIn, walkOut, dep: legs[0].dep, go: legs[0].dep - walkIn, arr: legs[legs.length - 1].arr + walkOut, est: legs.some((l) => l.est) };
}
// stations utilisables pour un point : toutes celles de la station choisie (0 s), ou, pour un lieu, les stations
// et gares à distance de marche (1,2 km ; sinon les 3 plus proches jusqu'à 4 km) avec leur temps de marche
const walkSecs = (m) => Math.round(m * 1.25 / (80 / 60)); // 80 m/min, détours de rue compris
function access(pt) {
  const m = new Map();
  if (!pt.geo) { for (const id of pt.ids) m.set(id, 0); return m; }
  const near = Object.values(places).map((p) => [seglen([pt.lon, pt.lat], [p.lon, p.lat]) * M_LAT, p.id]).sort((a, b) => a[0] - b[0]);
  let list = near.filter((x) => x[0] <= 1200);
  if (list.length < 3) list = near.slice(0, 3).filter((x) => x[0] <= 4000);
  for (const [d, id] of list) m.set(id, walkSecs(d));
  return m;
}
const ptDist = (a, b) => seglen([a.lon, a.lat], [b.lon, b.lat]) * M_LAT;

const hhmm = (ts) => new Date(ts * 1000).toLocaleTimeString(LANG === 'fr' ? 'fr-FR' : 'en-US', { timeZone: 'America/New_York', hour: LANG === 'fr' ? '2-digit' : 'numeric', minute: '2-digit' });
function countdown(sec) {
  if (sec <= 0) return T('atPlatform');
  if (sec >= 3600) return Math.floor(sec / 3600) + ' h ' + String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
  return Math.floor(sec / 60) + ':' + String(Math.floor(sec % 60)).padStart(2, '0');
}
// « faut-il courir ? » : marge = temps avant le train − marche − 1 min pour descendre sur le quai ;
// en courant, on met environ 60 % du temps de marche
function verdict(dep, now) {
  const left = dep - now, walk = trip.from && trip.from.geo ? 0 : trip.walk * 60, margin = left - walk - (trip.from && trip.from.geo ? 0 : 60);
  if (margin >= 120) return { cls: 'calm', txt: T('leaveIn', Math.floor(margin / 60)) };
  if (margin >= 0) return { cls: 'go', txt: T('leaveNow') };
  if (left - walk * 0.6 - 60 >= 0) return { cls: 'run', txt: T('run') };
  return { cls: 'late', txt: T('tooLate') };
}

function legBadge(l) {
  if (l.kind === 'r') { const r = (R.routes[l.ag] || {})[l.routeId]; return `<span class="rail-chip mini" style="background:${r ? r.color : '#555'}">${l.ag}</span>`; }
  return bulletHtml(l.r, 'xs');
}
const xferTxt = (o) => (o.legs.length === 1 ? T('direct') : T('transfers', o.legs.length - 1));
const optPath = (o) => o.legs.map((l, k) => `${legBadge(l)}${k < o.legs.length - 1 ? ` <span>${esc(placeName(l.to))}</span> ›` : ''}`).join(' ');

function updateTrip(now) {
  const out = document.getElementById('tripOut');
  if (!planning()) return;
  if (trip.from === trip.to) { out.innerHTML = `<p class="muted">${T('sameStation')}</p>`; return; }
  const loading = [...neededFeeds()].some((f) => { const st = feedState.get(f); return !st || !st.ts; });
  if (trip.dirty || now - trip.at > 10) { trip.opts = plan(now); trip.dirty = false; trip.at = now; }
  const sig = LANG + trip.walk + trip.opts.map((o) => o.legs.map((l) => l.id).join('+') + '@' + Math.round(o.dep / 30)).join('|') + loading;
  if (sig !== trip.sig) {
    trip.sig = sig;
    // deux points proches : à pied, c'est souvent plus simple
    const dd = ptDist(trip.from, trip.to), onFoot = dd < 1600 ? `<p class="foot-tip">🚶 ${T('onFoot', Math.max(1, Math.round(walkSecs(dd) / 60)))}</p>` : '';
    if (!trip.opts.length) {
      out.innerHTML = onFoot + `<p class="muted">${loading ? T('loadingPred') : T('noTrip')}</p>`;
      return;
    }
    const geoFrom = !!trip.from.geo;
    const o = trip.opts.find((x) => verdict(x.go, now).cls !== 'late') || trip.opts[0];
    out.innerHTML = onFoot + `<div class="next-big" data-k="${trip.opts.indexOf(o)}">
        <div class="lbl">${T('nextCatch')} · ${esc(placeName(o.legs[0].from))}</div>
        <div class="cd" data-cd="${o.dep}"></div>
        <div class="sub">${o.walkIn ? `🚶 ${Math.round(o.walkIn / 60)} min › ` : ''}${optPath(o)}${o.walkOut ? ` › 🚶 ${Math.round(o.walkOut / 60)} min` : ''} · ${T('arrival')} ${hhmm(o.arr)} · ${T('minTrip', Math.round((o.arr - o.go) / 60))}</div>
        <div class="verdict" data-v="${o.go}"></div>
        ${o.legs.some((l) => l.est) ? `<div class="est-note">${T('estNote')}</div>` : ''}
      </div>
      ${geoFrom ? '' : `<label class="walk">${T('walkTo')} <input id="walkMin" type="number" min="0" max="60" value="${trip.walk}"> min</label>`}
      <div class="sec-t">${T('departures')}</div>
      ${trip.opts.map((x, k) => `<div class="opt${trip.sel === k ? ' sel' : ''}" data-k="${k}">
        <div class="min" data-min="${x.dep}"></div>
        <div><div class="path">${optPath(x)}</div><div class="verdict sm" data-v="${x.go}"></div></div>
        <div class="times">${hhmm(x.go)} → ${hhmm(x.arr)}<small>${Math.round((x.arr - x.go) / 60)} min · ${xferTxt(x)}</small></div></div>`).join('')}`;
    out.querySelectorAll('.opt, .next-big').forEach((el) => (el.onclick = () => showItinerary(+el.dataset.k)));
    const w = document.getElementById('walkMin');
    if (w) w.onclick = (e) => e.stopPropagation();
    if (w) w.onchange = () => { trip.walk = Math.max(0, Math.min(60, +w.value || 0)); store('nytube.walk', trip.walk); trip.dirty = true; updateTrip(nowS()); };
  }
  out.querySelectorAll('[data-cd]').forEach((el) => { const sec = el.dataset.cd - now; el.textContent = countdown(sec); el.classList.toggle('soon', sec < 120); });
  out.querySelectorAll('[data-min]').forEach((el) => { const m = Math.max(0, Math.round((el.dataset.min - now) / 60)); el.innerHTML = m ? `${m}<small> min</small>` : `<small>${T('atPlatform')}</small>`; });
  out.querySelectorAll('[data-v]').forEach((el) => { const v = verdict(+el.dataset.v, now); el.className = 'verdict ' + v.cls + (el.classList.contains('sm') ? ' sm' : ''); el.textContent = v.txt; });
}

// ---------- itinéraire choisi : détail dans le panneau de droite + parcours animé en accéléré sur la carte
function legStops(l) {
  if (l.stops) return l.stops;
  const tr = l.kind === 'r' ? railTrips.get(l.id) : trains.get(l.id);
  if (!tr) return [[l.from, l.dep, l.dep], [l.to, l.arr, l.arr]];
  return tr.s.slice(l.i, l.j + 1).map((x) => [x[0], arrT(x), stopT(x)]);
}
function legDest(l) {
  if (l.dest) return placeName(l.dest);
  const tr = l.kind === 'r' ? railTrips.get(l.id) : trains.get(l.id);
  if (!tr) return '';
  return tr.ag ? placeName(tr.s[tr.s.length - 1][0]) : destination(tr);
}
function legColor(l) {
  if (l.kind === 'r') { const r = (R.routes[l.ag] || {})[l.routeId]; return r ? r.color : (l.ag === 'LIRR' ? '#0039a6' : '#ee0034'); }
  return routeColor(l.r);
}

function itineraryHtml(o) {
  const now = nowS();
  let h = `<div class="pop itin"><h3>${esc(trip.from.name)} → ${esc(trip.to.name)}</h3>
    <div class="meta">${T('dep')} ${hhmm(o.go)} · ${T('arrival')} ${hhmm(o.arr)} · ${Math.round((o.arr - o.go) / 60)} min · ${xferTxt(o)} · <span class="verdict sm ${verdict(o.go, now).cls}">${verdict(o.go, now).txt}</span></div><ol class="steps">`;
  if (o.walkIn) h += `<li class="stop walkpt"><b class="tm">${hhmm(o.go)}</b><span class="nm">${esc(trip.from.name)}</span></li>
    <li class="change walk">🚶 ${T('walkToSt', esc(placeName(o.legs[0].from)), Math.round(o.walkIn / 60))}</li>`;
  o.legs.forEach((l, k) => {
    const st = legStops(l);
    const mid = st.slice(1, -1);
    h += `<li class="stop board" style="--c:${legColor(l)}"><b class="tm">${hhmm(l.dep)}</b><span class="nm">${esc(placeName(l.from))}</span></li>
      <li class="ride" style="--c:${legColor(l)}"><span class="act">${T('take')}</span> ${legBadge(l)} <span>${T('towards')} <b>${esc(legDest(l))}</b></span>${l.est ? ` <span class="est">${T('estimated')}</span>` : ''}
        ${mid.length ? `<details><summary>${T('stops', mid.length)}</summary><ul>${mid.map((x) => `<li><span>${hhmm(x[1])}</span> ${esc(placeName(x[0]))}</li>`).join('')}</ul></details>` : `<div class="muted">${T('noStop')}</div>`}</li>
      <li class="stop ${k === o.legs.length - 1 && !o.walkOut ? 'end' : 'xfer'}" style="--c:${legColor(l)}"><b class="tm">${hhmm(l.arr)}</b><span class="nm">${k === o.legs.length - 1 && !o.walkOut ? T('arriveAt', esc(placeName(l.to))) : T('getOffAt', esc(placeName(l.to)))}</span></li>`;
    if (k < o.legs.length - 1) {
      const n = o.legs[k + 1];
      const tt = Math.round(transferTime(l.to, n.from) / 60), wait = Math.max(0, Math.round((n.dep - l.arr) / 60));
      h += `<li class="change">⇄ ${l.to === n.from ? T('changeSame', wait) : placeName(l.to) === placeName(n.from) ? T('changeIn', tt, wait) : T('changeWalk', placeName(n.from), tt, wait)}</li>`;
    }
  });
  if (o.walkOut) h += `<li class="change walk">🚶 ${T('walkToSt', esc(trip.to.name), Math.round(o.walkOut / 60))}</li>
    <li class="stop end walkpt"><b class="tm">${hhmm(o.arr)}</b><span class="nm">${T('arriveAt', esc(trip.to.name))}</span></li>`;
  h += `</ol>${o.legs.some((l) => l.est) ? `<p class="est-note">${T('estNote')}</p>` : ''}<div class="actions"><button onclick="replayTrip()">${T('replay')}</button><button class="alt" onclick="followTrain()">${T('seeTrain')}</button></div></div>`;
  return h;
}

function showItinerary(k) {
  const o = trip.opts[k];
  if (!o) return;
  trip.sel = k; trip.shown = o; trip.sig = '';
  popupTrain = null;
  showCard(itineraryHtml(o), 'trip');
  drawTrip(o);
  updateTrip(nowS());
}
window.replayTrip = () => { if (trip.shown) drawTrip(trip.shown); };
window.followTrain = () => {
  const o = trip.shown; if (!o) return;
  const l = o.legs[0];
  if (l.kind === 'm') { const g = group(l.r); if (!active.has(g)) { active.add(g); linesChanged(); } }
  else { const k = l.ag + ':' + l.routeId; if (!railActive.has(k)) { railActive.add(k); linesChanged(); } }
  clearTrip();
  const tr = l.kind === 'm' && !l.est ? trains.get(l.id) : null;
  const p = places[l.from];
  map.flyTo({ center: tr && tr.shown ? tr.shown : [p.lon, p.lat], zoom: Math.max(map.getZoom(), 14.5), duration: 1200 });
  if (tr) setTimeout(() => openTrain(tr.id), 300);
};

// tracé entre deux gares régionales consécutives : la portion du tracé LIRR / MNR qui les relie
function railPath(a, b) {
  const A = places[a], B = places[b];
  let best = null;
  railGeo.forEach((L, li) => {
    if (L.a !== A.ag) return;
    const pa = snapRail1([A.lon, A.lat], (x, i) => i === li), pb = snapRail1([B.lon, B.lat], (x, i) => i === li);
    if (!pa || !pb) return;
    const d = Math.sqrt(pa.d) + Math.sqrt(pb.d);
    if (Math.sqrt(pa.d) * M_LAT < 400 && Math.sqrt(pb.d) * M_LAT < 400 && (!best || d < best.d)) best = { d, L, sa: pa.s, sb: pb.s };
  });
  if (!best) return [[A.lon, A.lat], [B.lon, B.lat]];
  const { L, sa, sb } = best, lo = Math.min(sa, sb), hi = Math.max(sa, sb);
  const pts = [alongLine(L, lo).p];
  for (let i = 0; i < L.pts.length; i++) if (L.cum[i] > lo && L.cum[i] < hi) pts.push(L.pts[i]);
  pts.push(alongLine(L, hi).p);
  return sa <= sb ? pts : pts.reverse();
}
function hopPath(a, b, kind) {
  if (kind === 'r') return railPath(a, b);
  const sg = segment(a, b);
  return sg ? sg.pts : [[places[a].lon, places[a].lat], [places[b].lon, places[b].lat]];
}

// points [lon, lat, t] du parcours complet, heures de passage interpolées le long du tracé
function tripTimeline(o) {
  const out = [], feats = [], labels = [];
  const push = (pts, t0, t1) => {
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + seglen(pts[i - 1], pts[i]));
    const L = cum[cum.length - 1] || 1;
    pts.forEach((p, i) => out.push([p[0], p[1], t0 + (t1 - t0) * (cum[i] / L)]));
  };
  if (o.walkIn) {
    const a = trip.from, b = places[o.legs[0].from];
    feats.push({ type: 'Feature', properties: { c: '#ffffff', w: 1 }, geometry: { type: 'LineString', coordinates: [[a.lon, a.lat], [b.lon, b.lat]] } });
    push([[a.lon, a.lat], [b.lon, b.lat]], o.go, o.dep - Math.min(60, o.walkIn / 3));
    labels.push({ type: 'Feature', properties: { main: true, t: hhmm(o.go) + '\n' + a.name, c: '#ffffff' }, geometry: { type: 'Point', coordinates: [a.lon, a.lat] } });
  }
  o.legs.forEach((l, k) => {
    const st = legStops(l);
    const line = [];
    for (let i = 0; i < st.length - 1; i++) {
      const pts = hopPath(st[i][0], st[i + 1][0], l.kind);
      push(pts, st[i][2], st[i + 1][1]);
      line.push(...(i ? pts.slice(1) : pts));
    }
    feats.push({ type: 'Feature', properties: { c: legColor(l), w: 0 }, geometry: { type: 'LineString', coordinates: line } });
    st.forEach((x, i) => {
      const p = places[x[0]];
      const edge = i === 0 || i === st.length - 1;
      let txt = hhmm(i === 0 ? x[2] : x[1]);
      if (i === st.length - 1 && k < o.legs.length - 1) txt += ' → ' + hhmm(o.legs[k + 1].dep);
      if (i === 0 && k > 0) return; // déjà étiqueté comme correspondance
      labels.push({ type: 'Feature', properties: { main: edge, t: edge ? txt + '\n' + p.name : txt, c: legColor(l) }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } });
    });
    if (k < o.legs.length - 1) { // correspondance : marche puis attente
      const n = o.legs[k + 1], a = places[l.to], b = places[n.from];
      if (l.to !== n.from) {
        feats.push({ type: 'Feature', properties: { c: '#ffffff', w: 1 }, geometry: { type: 'LineString', coordinates: [[a.lon, a.lat], [b.lon, b.lat]] } });
        push([[a.lon, a.lat], [b.lon, b.lat]], l.arr, Math.min(n.dep, l.arr + transferTime(l.to, n.from)));
      }
      out.push([b.lon, b.lat, n.dep]);
    }
  });
  if (o.walkOut) {
    const l = o.legs[o.legs.length - 1], a = places[l.to], b = trip.to;
    feats.push({ type: 'Feature', properties: { c: '#ffffff', w: 1 }, geometry: { type: 'LineString', coordinates: [[a.lon, a.lat], [b.lon, b.lat]] } });
    push([[a.lon, a.lat], [b.lon, b.lat]], l.arr, o.arr);
    labels.push({ type: 'Feature', properties: { main: true, t: hhmm(o.arr) + '\n' + b.name, c: '#ffffff' }, geometry: { type: 'Point', coordinates: [b.lon, b.lat] } });
  }
  return { pts: out, feats, labels };
}

let tripAnim = null;
const ANIM_MS = 9000;
function drawTrip(o) {
  const tl = tripTimeline(o);
  map.getSource('trip-path').setData({ type: 'FeatureCollection', features: tl.feats });
  map.getSource('trip-stops').setData({ type: 'FeatureCollection', features: tl.labels });
  tripAnim = { pts: tl.pts, dep: o.go, arr: o.arr, t0: performance.now() };
  setTripDim(true);
  const b = new maplibregl.LngLatBounds();
  for (const p of tl.pts) b.extend([p[0], p[1]]);
  const wide = window.innerWidth > 760;
  if (mode === 'cab') setMode('3d');
  map.fitBounds(b, { padding: wide ? { top: 60, bottom: 60, left: 60, right: 420 } : { top: 40, bottom: window.innerHeight * 0.6, left: 30, right: 30 }, maxZoom: 15, duration: 1000 });
}
function clearTrip() {
  tripAnim = null; trip.shown = null; trip.sel = null; trip.sig = '';
  if (!map.getSource('trip-path')) return;
  for (const id of ['trip-path', 'trip-stops', 'trip-dot']) map.getSource(id).setData({ type: 'FeatureCollection', features: [] });
  setTripDim(false);
}
function setTripDim(on) {
  // le reste du réseau s'estompe pendant qu'on montre un trajet
  map.setPaintProperty('lines', 'line-opacity', on ? 0.25 : 1);
  map.setPaintProperty('trains', 'icon-opacity', on ? 0.3 : (mode !== 'plan' ? ['interpolate', ['linear'], ['zoom'], 15.3, 1, 16.3, 0] : 1));
  map.setPaintProperty('trails', 'line-opacity', on ? 0.2 : 1);
  map.setPaintProperty('rail-lines', 'line-opacity', on ? 0.2 : ['case', ['in', ['get', 'k'], ['literal', [...railActive]]], 0.95, 0.6]);
}
function animTrip(ts) {
  if (!tripAnim) return;
  const { pts, dep, arr } = tripAnim;
  let u = ((ts - tripAnim.t0) % (ANIM_MS + 1800)) / ANIM_MS;
  if (u > 1) u = 1; // pause à l'arrivée avant de reboucler
  const tm = dep + (arr - dep) * u;
  let i = 1;
  while (i < pts.length - 1 && pts[i][2] < tm) i++;
  const a = pts[i - 1], b = pts[i];
  const f = b[2] > a[2] ? Math.max(0, Math.min(1, (tm - a[2]) / (b[2] - a[2]))) : 1;
  const p = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  map.getSource('trip-dot').setData({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { t: hhmm(tm) }, geometry: { type: 'Point', coordinates: p } }] });
}

// ---------- « Je suis ici » : station (ou gare) la plus proche, temps de marche estimé
// « Je suis ici » : indique seulement les stations les plus proches de l'utilisateur (sans toucher au trajet).
// Un clic sur l'une d'elles la prend comme départ.
function locateMe() {
  const btn = document.getElementById('tripMe');
  if (!navigator.geolocation) return toast(T('geoNo'));
  btn.classList.add('busy');
  navigator.geolocation.getCurrentPosition((pos) => {
    btn.classList.remove('busy');
    const me = [pos.coords.longitude, pos.coords.latitude];
    const near = complexes.map((c) => [seglen(me, [c.lon, c.lat]) * M_LAT, c]).sort((a, b) => a[0] - b[0]);
    if (!near.length || near[0][0] > 5000) { toast(T('geoFar')); return; }
    trip.me = me;
    map.getSource('me').setData({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: me } }] });
    // les 3 plus proches, plus la gare LIRR / MNR la plus proche si elle n'y est pas déjà
    const pick = near.slice(0, 3);
    const rail = near.find(([, c]) => c.lines.some((g) => g === 'LIRR' || g === 'MNR'));
    if (rail && !pick.includes(rail) && rail[0] < 8000) pick.push(rail);
    const note = document.getElementById('tripNote');
    note.innerHTML = `<b>${T('nearest')}</b>` + pick.map(([d, c], k) => {
      const m = Math.round(d / 10) * 10, min = Math.max(1, Math.round(d * 1.25 / 80));
      return `<button class="near" data-k="${k}"><span class="nm">${esc(c.name)}</span> <span class="ln">${c.lines.map((g) => lineBadge(g)).join('')}</span><span class="dd">${m < 1000 ? m + ' m' : (m / 1000).toFixed(1) + ' km'} · ${T('walkMin', min)}</span></button>`;
    }).join('') + `<small>${T('nearHint')}</small>`;
    note.querySelectorAll('.near').forEach((b) => { b.onclick = () => { trip.from = pick[+b.dataset.k][1]; tripChanged(); }; });
    const bb = new maplibregl.LngLatBounds(me, me);
    bb.extend([pick[0][1].lon, pick[0][1].lat]);
    map.fitBounds(bb, { padding: 120, maxZoom: 16, duration: 1200 });
  }, (err) => { btn.classList.remove('busy'); toast(err.code === 1 ? T('geoDenied') : T('geoErr')); }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
}

function store(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* stockage indisponible */ } }
function load(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }

function tripChanged() {
  trip.sig = ''; trip.dirty = true;
  if (cardKind === 'trip') hideCard();
  clearTrip();
  document.getElementById('tripFrom').value = trip.from ? trip.from.name : '';
  document.getElementById('tripTo').value = trip.to ? trip.to.name : '';
  document.getElementById('tripNote').textContent = '';
  store('nytube.trip', [ptKey(trip.from), ptKey(trip.to)]);
  const q = new URLSearchParams(location.search);
  trip.from ? q.set('from', ptKey(trip.from)) : q.delete('from');
  trip.to ? q.set('to', ptKey(trip.to)) : q.delete('to');
  const qs = q.toString().replace(/%2C/g, ',').replace(/%3A/g, ':');
  history.replaceState(history.state, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
  if (!planning()) document.getElementById('tripOut').innerHTML = `<p class="muted">${T('tripIntro')}</p>`;
  schedulePoll(100);
  updateTrip(nowS());
}

window.tripSet = (which, id) => {
  trip[which] = complexOf[id] || null;
  showTab('trip');
  tripChanged();
};

// ---------- lieux hors stations : géocodage (Photon / OpenStreetMap, sans clé), clé d'URL « @lat,lon,nom »
const GEO_BBOX = '-74.6,40.35,-72.6,41.45';
const geoCache = new Map();
async function geocode(q) {
  if (geoCache.has(q)) return geoCache.get(q);
  let out = [];
  try {
    const u = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=6&lat=40.754&lon=-73.984&bbox=${GEO_BBOX}&lang=${LANG === 'fr' ? 'fr' : 'en'}`;
    const r = await fetch(u);
    if (r.ok) {
      const j = await r.json();
      const seen = new Set();
      out = (j.features || []).map((f) => {
        const p = f.properties || {}, [lon, lat] = f.geometry.coordinates;
        const street = [p.housenumber, p.street].filter(Boolean).join(' ');
        const name = p.name || street || q;
        const area = p.district || p.locality || p.city || p.county || '';
        const sub = [p.name && street ? street : '', area !== name ? area : '', p.city && p.city !== area ? p.city : ''].filter(Boolean).join(', ');
        return { geo: true, name, sub, lon, lat, ids: [], lines: [] };
      }).filter((g) => { const k = g.name + '|' + g.sub; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 4);
      geoCache.set(q, out); // on ne garde en cache que les vraies réponses, pas les échecs réseau
    }
  } catch (e) { console.warn('géocodage', e); }
  return out;
}
const ptKey = (p) => (!p ? null : p.geo ? `@${p.lat.toFixed(5)},${p.lon.toFixed(5)},${p.name}` : p.ids[0]);
function ptFromKey(k) {
  if (!k) return null;
  if (k[0] === '@') {
    const [lat, lon, ...name] = k.slice(1).split(',');
    if (!isFinite(+lat) || !isFinite(+lon)) return null;
    return { geo: true, name: name.join(',') || '📍', sub: '', lat: +lat, lon: +lon, ids: [], lines: [] };
  }
  return complexOf[k] || null;
}

function setupTrip() {
  buildComplexes();
  trip.walk = load('nytube.walk') ?? 5;
  for (const which of ['from', 'to']) {
    const input = document.getElementById(which === 'from' ? 'tripFrom' : 'tripTo');
    const box = document.getElementById(which === 'from' ? 'suggFrom' : 'suggTo');
    let list = [], hl = 0;
    const render = () => {
      box.innerHTML = list.map((c, k) => c.geo
        ? `<button data-k="${k}" class="geo ${k === hl ? 'hl' : ''}"><span class="nm">📍 ${esc(c.name)}</span><span class="sub">${esc(c.sub || '')}</span></button>`
        : `<button data-k="${k}" class="${k === hl ? 'hl' : ''}"><span class="nm">${esc(c.name)}</span><span class="bl">${c.lines.map((g) => lineBadge(g)).join('')}</span></button>`).join('');
      box.querySelectorAll('button').forEach((b) => (b.onmousedown = (e) => { e.preventDefault(); pick(list[+b.dataset.k]); }));
    };
    const pick = (c) => { trip[which] = c; list = []; render(); input.blur(); tripChanged(); };
    let gTimer = 0, gSeq = 0;
    input.oninput = () => {
      const qv = input.value.trim();
      const st = searchStations(qv);
      list = st; hl = 0; render();
      clearTimeout(gTimer);
      if (qv.length < 3) return;
      const seq = ++gSeq;
      // lieux, adresses, quartiers : géocodeur libre Photon (OpenStreetMap), limité à la région de New York
      gTimer = setTimeout(async () => {
        const geo = await geocode(qv);
        if (seq !== gSeq || document.activeElement !== input) return;
        list = [...st.slice(0, geo.length ? 4 : 8), ...geo];
        render();
      }, 300);
    };
    input.onfocus = () => input.select();
    input.onkeydown = (e) => {
      if (e.key === 'ArrowDown') { hl = Math.min(list.length - 1, hl + 1); render(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { hl = Math.max(0, hl - 1); render(); e.preventDefault(); }
      else if (e.key === 'Enter' && list[hl]) pick(list[hl]);
      else if (e.key === 'Escape') { list = []; render(); input.blur(); }
    };
    input.onblur = () => setTimeout(() => { list = []; render(); input.value = trip[which] ? trip[which].name : ''; }, 120);
  }
  document.getElementById('tripSwap').onclick = () => { [trip.from, trip.to] = [trip.to, trip.from]; tripChanged(); };
  document.getElementById('tripMe').onclick = locateMe;
  const q = new URLSearchParams(location.search);
  const saved = load('nytube.trip') || [];
  const f = q.get('from') || saved[0], to = q.get('to') || saved[1];
  trip.from = ptFromKey(f); trip.to = ptFromKey(to);
  if (trip.from || trip.to) tripChanged();
  if (q.get('from') && q.get('to')) showTab('trip');
}

// ---------- boucle d'animation
let lastFrame = 0, lastHud = 0;
function frame(ts) {
  requestAnimationFrame(frame);
  if (!map.getSource('trains') || ts - lastFrame < 15) return;
  lastFrame = ts;
  const now = nowS();
  const feats = [], boxes = [], trails = [];
  const perGroup = {};
  let nMoving = 0;
  const three = mode !== 'plan';
  // écart entre les deux sens : 30 m en vue d'ensemble, quelques mètres de près (rames sur la voie)
  const sideM = Math.max(2.2, Math.min(30, 30 * Math.pow(2, 14 - map.getZoom())));
  for (const tr of trains.values()) {
    const g = group(tr.r);
    const pos = position(tr, effTime(tr, now));
    tr.pos = pos;
    if (!pos) { tr.shown = null; continue; }
    if (pos.dir) tr.head = pos.dir;
    else if (!tr.head && tr.tl && tr.tl.length > 1) { // pas encore de cap : direction vers la station suivante
      const A = stationById[tr.tl[0].id], B = stationById[tr.tl[1].id];
      tr.head = [B.lon - A.lon, B.lat - A.lat];
    }
    tr.moving = !!pos.dir && !pos.still;
    const p = tr.head ? offsetRight(pos.p, tr.head, sideM) : pos.p;
    tr.shown = p;
    if (!active.has(g)) continue;
    perGroup[g] = (perGroup[g] || 0) + 1;
    if (tr.moving) nMoving++;
    trail(tr.id, p, now, trails);
    const c = routeColor(tr.r);
    if (mode === 'cab' && tr.id === cabTrain) continue;
    feats.push({ type: 'Feature', properties: { k: 'm', id: tr.id, c, t: routeText(tr.r), l: label(tr.r), g, i: 'sub-' + c, b: tr.head ? bearingOf(tr.head) : 0, sel: tr.id === popupTrain }, geometry: { type: 'Point', coordinates: p } });
    if (three && tr.head && !(mode === 'cab' && tr.id === cabTrain)) { const [n, len] = CARS[tr.r] || [10, 18.3]; pushCars(boxes, p, tr.head, n, len, c, tr.id, 'm'); }
  }
  const perBranch = {};
  for (const t of rail.values()) {
    const q = railPos(t, now);
    const p = q.p;
    t.shownP = p;
    if (q.dir) t.dir = q.dir;
    if (!railVisible(t)) continue;
    perBranch[railKey(t)] = (perBranch[railKey(t)] || 0) + 1;
    if (t.v) nMoving++;
    trail(t.id, p, now, trails);
    const c = railRoute(t).color;
    const dir = t.dir || (t.bearing != null ? [Math.sin(t.bearing * Math.PI / 180) / KX, Math.cos(t.bearing * Math.PI / 180)] : null);
    feats.push({ type: 'Feature', properties: { k: 'r', id: t.id, c, i: 'rail-' + c, b: dir ? bearingOf(dir) : 0, sel: t.id === popupTrain }, geometry: { type: 'Point', coordinates: p } });
    if (three && dir) { const [n, len] = RAIL_CARS[t.ag]; pushCars(boxes, p, dir, n, len, c, t.id, 'r'); }
  }
  map.getSource('trains').setData({ type: 'FeatureCollection', features: feats });
  map.getSource('trails').setData({ type: 'FeatureCollection', features: mode === 'cab' ? [] : trails });
  for (const id of trailHist.keys()) if (!trains.has(id) && !rail.has(id)) trailHist.delete(id);
  if (three) map.getSource('trains3d').setData({ type: 'FeatureCollection', features: boxes });
  if (mode === 'cab') cabCamera();
  animTrip(ts);
  if (ts - lastHud > 1000) { lastHud = ts; document.getElementById('countMoving').textContent = nMoving; updateHud(now, perGroup, perBranch); }
}

// traînée : les positions affichées des 40 dernières secondes, échantillonnées toutes les 2 s
const trailHist = new Map();
function trail(id, p, now, out) {
  let h = trailHist.get(id);
  if (!h) trailHist.set(id, (h = []));
  if (!h.length || now - h[h.length - 1][0] >= 2) h.push([now, p[0], p[1]]);
  while (h.length && now - h[0][0] > 40) h.shift();
  if (h.length < 2) return;
  const coords = h.map((x) => [x[1], x[2]]);
  coords.push(p);
  // pas de traînée sur un saut (changement de zoom, nouvelle frise) : on repart de zéro
  for (let i = 1; i < coords.length; i++) if (seglen(coords[i - 1], coords[i]) * M_LAT > 600) { h.splice(0, h.length - 1); return; }
  if (seglen(coords[0], p) * M_LAT < 15) return;
  out.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } });
}

function cabCamera() {
  const tr = trains.get(cabTrain);
  if (!tr || !tr.shown) { cabTrain = pickCabTrain(); if (!cabTrain) setMode('3d'); return; }
  if (!tr.head) return;
  const target = bearingOf(tr.head);
  if (cabBearing == null) cabBearing = target;
  cabBearing += (((target - cabBearing + 540) % 360) - 180) * 0.06;
  const rad = cabBearing * Math.PI / 180, ux = Math.sin(rad), uy = Math.cos(rad);
  const [n, len] = CARS[tr.r] || [10, 18.3];
  const half = (n * len + (n - 1) * 1.2) / 2;
  // œil du conducteur : à l'avant de la rame, à 3,5 m de haut ; regard vers la voie, 40 m devant
  const base = tr.pos ? offsetRight(tr.pos.p, tr.head, 2.2) : tr.shown;
  const eye = [base[0] + (ux * (half - 2)) / M_LON, base[1] + (uy * (half - 2)) / M_LAT];
  const look = [eye[0] + (ux * 40) / M_LON, eye[1] + (uy * 40) / M_LAT];
  const cam = map.calculateCameraOptionsFromTo(maplibregl.LngLat.convert(eye), 3.5, maplibregl.LngLat.convert(look), 0);
  map.jumpTo({ ...cam, pitch: Math.min(85, cam.pitch) });
}

function updateHud(now, perGroup, perBranch) {
  const d = new Date(now * 1000);
  document.getElementById('clock').textContent = d.toLocaleTimeString(LANG === 'fr' ? 'fr-FR' : 'en-US', { timeZone: 'America/New_York', hour: LANG === 'fr' ? '2-digit' : 'numeric', minute: '2-digit' });
  document.getElementById('count').textContent = Object.values(perGroup).reduce((a, b) => a + b, 0);
  document.getElementById('countRail').textContent = Object.values(perBranch).reduce((a, b) => a + b, 0);
  document.querySelectorAll('#legend .bullet').forEach((b) => { b.querySelector('.n').textContent = active.has(b.dataset.g) ? (perGroup[b.dataset.g] ?? 0) : ''; });
  document.querySelectorAll('.branch').forEach((b) => { b.querySelector('.cnt').textContent = railActive.has(b.dataset.k) ? (perBranch[b.dataset.k] ?? 0) : ''; });
  // état du direct : âge des données MTA (horodatage du flux), flux en erreur
  const st = document.getElementById('status');
  const feeds = [...feedState.entries()];
  const bad = feeds.filter(([, f]) => f.err).map(([n]) => n.split('%2F')[1]);
  const ok = feeds.filter(([, f]) => f.ts);
  if (!feeds.length) { st.className = 'idle'; st.innerHTML = T('livePaused'); }
  else if (!ok.length) { st.className = bad.length ? 'err' : ''; st.textContent = bad.length ? T('feedDown', bad.join(', ')) : T('connecting'); }
  else {
    const age = Math.max(0, Math.round(now - Math.min(...ok.map(([, f]) => f.ts))));
    st.className = bad.length ? 'err' : age > 90 ? 'stale' : 'live';
    st.innerHTML = `<i class="dot"></i>${bad.length ? T('feedErr', bad.length, esc(bad.join(', '))) : T('liveMta')} · ${T('dataAge', age, ok.length)}`;
  }
  if (cardKind && cardKind.startsWith('station:')) openStation(cardKind.slice(8));
  updateTrip(now);
  if (popupTrain && cardKind) {
    const tr = trains.get(popupTrain);
    if (tr && cardKind === 'train') showCard(trainHtml(tr), 'train');
    else { const t = rail.get(popupTrain); if (t && cardKind === 'rail') showCard(railHtml(t), 'rail'); }
  }
  updateStrip();
  if (mode === 'cab') {
    const tr = trains.get(cabTrain);
    if (tr) {
      const nx = tr.s.find((x) => (x[1] || x[2]) >= now - 10 && stationById[x[0]]);
      document.getElementById('cabInfo').innerHTML = `${bulletHtml(tr.r, 'lg')}<div><div class="dest">${esc(destination(tr))}</div><div class="next">${nx ? `${T('nextStop')} : <b style="color:#fff">${esc(stationById[nx[0]].name)}</b> · ${fmtMin(nx[1] || nx[2], now)}` : ''}</div></div>`;
    }
  }
}

// ---------- démarrage
(async function start() {
  applyI18n();
  await Promise.all([loadStatic(), new Promise((r) => map.once('load', r))]);
  prepRailGeo();
  addLayers();
  buildLegend();
  // lignes allumées via l'URL (?lines=A,C&rail=LIRR:1,MNR), sinon tout est éteint
  const q = new URLSearchParams(location.search);
  for (const g of (q.get('lines') || q.get('line') || '').split(',')) if (g && SUB_FEED[g]) active.add(g);
  for (const k of (q.get('rail') || '').split(',')) {
    const [ag, r] = k.split(':');
    if (!R.routes[ag]) continue;
    for (const rid of r ? [r] : Object.keys(R.routes[ag])) if (R.routes[ag][rid]) railActive.add(ag + ':' + rid);
  }
  linesChanged();
  if (active.size === 1) setFocus([...active][0], true);
  refreshAlerts();
  setInterval(refreshAlerts, ALERTS_MS);
  requestAnimationFrame(frame);
  if (q.get('mode')) setTimeout(() => setMode(q.get('mode')), 2500);
})();
