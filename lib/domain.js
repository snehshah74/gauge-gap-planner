'use strict';
// Gauge gap planner: every distance, travel time, coverage call and sensor pick is code. The agent (lib/agent.js) only
// fills in what needs reading: which water a site really floods from (from the candidates code offers), what the call
// notes say about lead times, the sensor budget, sites to leave out and who acts on an alert. build() checks each item
// against the inputs and drops what fails.
const S = require('./sample');

// ---------- settings ----------
const CELERITY_KMH = 4;      // assumed speed of a flood wave along the channel (about 1.1 m/s); see README
const NEAR_WATER_KM = 1.5;   // water farther than this is not a candidate for a site
const AT_SITE_KM = 0.3;      // an observer this close along the channel counts as "at the site"
const TIDE_KM = 15;          // a tide station covers sites on the same tidal water within this straight-line distance
const NAIVE_KM = 10;         // the simple check: any gauge within this straight-line distance counts as coverage
const BRIDGE_SNAP_KM = 0.15; // a bridge farther than this from a channel is not a mount point on it
const DEFAULT_LEAD_H = 2;    // used when the notes give no lead time for a site, and flagged
const MAX_SITES = 500;

// ---------- parsing ----------
function parseCSV(text) {
  const rows = []; let row = [], f = '', q = false; const s = String(text || '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; } else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows.filter(r => r.some(x => String(x).trim() !== ''));
}
const norm = s => String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
const words = s => norm(s).split(' ').filter(Boolean);
const r1 = n => Math.round(n * 10) / 10;
const ALIAS = { latitude: 'lat', y: 'lat', longitude: 'lon', lng: 'lon', long: 'lon', x: 'lon', id: 'site_id', site: 'site_id', asset_id: 'site_id', site_name: 'name', asset: 'name', asset_name: 'name',
  asset_type: 'type', kind_of_site: 'type', site_type: 'type', priority: 'criticality', crit: 'criticality', importance: 'criticality', note: 'water_note', notes: 'water_note', water: 'water_note', description: 'water_note', flooding: 'water_note',
  water_body: 'waterbody', stream: 'waterbody', river: 'waterbody', id_gauge: 'gauge_id', site_no: 'gauge_id', station_id: 'gauge_id', station: 'name', bridge: 'bridge_id', structure_number: 'bridge_id', feature: 'crosses' };
function table(text, need) {
  const rows = parseCSV(text); if (rows.length < 2) return { error: 'needs a header row and at least one data row' };
  const head = rows[0].map(h => { const k = String(h).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''); return ALIAS[k] || k; });
  const miss = need.filter(n => !head.includes(n)); if (miss.length) return { error: 'is missing the column' + (miss.length > 1 ? 's ' : ' ') + miss.join(', ') };
  return { rows: rows.slice(1).map((r, i) => { const o = { _row: i + 2 }; head.forEach((h, j) => (o[h] = String(r[j] == null ? '' : r[j]).trim())); return o; }) };
}
const num = v => { const n = parseFloat(String(v).replace(/,/g, '')); return isFinite(n) ? n : null; };
const okLL = (la, lo) => la !== null && lo !== null && Math.abs(la) <= 90 && Math.abs(lo) <= 180;

// ---------- geometry ----------
function hav(a, b) { const R = 6371.0088, rad = Math.PI / 180, dLa = (b.lat - a.lat) * rad, dLo = (b.lon - a.lon) * rad;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.min(1, Math.sqrt(h))); }
// Local flat projection in km around the layers' centre; good to a few metres over a county.
function projector(pts) { const la = pts.reduce((a, p) => a + p.lat, 0) / pts.length, lo = pts.reduce((a, p) => a + p.lon, 0) / pts.length; const kx = 111.32 * Math.cos(la * Math.PI / 180), ky = 110.57;
  return p => [(p.lon - lo) * kx, (p.lat - la) * ky]; }
// Nearest point on one channel: distance off the channel and river km (measured up from its mouth).
function snapTo(st, xy) {
  let best = null;
  for (let i = 1; i < st.xy.length; i++) {
    const a = st.xy[i - 1], b = st.xy[i], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, ((xy[0] - a[0]) * dx + (xy[1] - a[1]) * dy) / L2)) : 0;
    const px = a[0] + t * dx, py = a[1] + t * dy, d = Math.hypot(xy[0] - px, xy[1] - py);
    if (!best || d < best.dist) best = { stream: st.name, dist: d, km: st.cum[i - 1] + t * Math.sqrt(L2) };
  }
  return best;
}

// ---------- inputs ----------
function prepare(body) {
  body = body || {}; const pick = (k, d) => (typeof body[k] === 'string' && body[k].trim() ? body[k] : d);
  const src = { sites: pick('sites', S.SITES), notes: typeof body.notes === 'string' ? body.notes : S.NOTES, gauges: pick('gauges', S.GAUGES), bridges: pick('bridges', S.BRIDGES), streams: pick('streams', S.STREAMS) };
  const isSample = src.sites === S.SITES && src.notes === S.NOTES && src.gauges === S.GAUGES && src.bridges === S.BRIDGES && src.streams === S.STREAMS;
  const warnings = [];
  // channels
  const st = table(src.streams, ['waterbody', 'lat', 'lon']); if (st.error) return { error: 'The streams layer ' + st.error + '.' };
  const streams = {}, order = [];
  st.rows.forEach(r => { const la = num(r.lat), lo = num(r.lon); if (!r.waterbody || !okLL(la, lo)) return; if (!streams[r.waterbody]) { streams[r.waterbody] = { name: r.waterbody, kind: /tid|bay|coast|sea|estuar|harbou?r/i.test(r.kind || '') ? 'tidal' : 'stream', joins: r.joins || '', pts: [] }; order.push(r.waterbody); } streams[r.waterbody].pts.push({ lat: la, lon: lo }); });
  order.forEach(n => { if (streams[n].pts.length < 2) { warnings.push('Skipped ' + n + ': a channel needs at least two points.'); delete streams[n]; } });
  const names = Object.keys(streams); if (!names.length) return { error: 'The streams layer has no channel with two or more points.' };
  const proj = projector(names.flatMap(n => streams[n].pts));
  names.forEach(n => { const s = streams[n]; s.xy = s.pts.map(proj); s.cum = [0]; for (let i = 1; i < s.xy.length; i++) s.cum.push(s.cum[i - 1] + Math.hypot(s.xy[i][0] - s.xy[i - 1][0], s.xy[i][1] - s.xy[i - 1][1])); s.length = s.cum[s.cum.length - 1]; s.tribs = []; });
  names.forEach(n => { const s = streams[n]; const p = streams[s.joins]; if (!p || p === s) { s.parent = null; return; } const sn = snapTo(p, s.xy[0]); s.parent = p.name; s.parentKm = sn.km; if (sn.dist > 0.3) warnings.push(n + ' is listed as joining ' + p.name + ' but its first point is ' + Math.round(sn.dist * 1000) + ' m from it.'); p.tribs.push({ name: n, at: sn.km }); });
  // gauges
  const gt = table(src.gauges, ['gauge_id', 'lat', 'lon']); if (gt.error) return { error: 'The gauges layer ' + gt.error + '.' };
  const gauges = gt.rows.map(r => { const la = num(r.lat), lo = num(r.lon); if (!okLL(la, lo)) return null; const xy = proj({ lat: la, lon: lo });
    let sn = null; const named = Object.values(streams).find(s => norm(s.name) === norm(r.waterbody)); if (named) { const x = snapTo(named, xy); if (x.dist <= 0.5) sn = x; }
    if (!sn) { names.forEach(n => { const x = snapTo(streams[n], xy); if (x.dist <= 0.5 && (!sn || x.dist < sn.dist)) sn = x; }); }
    const status = r.status || 'active';
    return { id: r.gauge_id, agency: r.agency || '', name: r.name || r.gauge_id, lat: la, lon: lo, xy, status, active: /^(active|current|operating|real.?time)/i.test(status), stream: sn ? sn.stream : null, km: sn ? sn.km : null, flood_stage: num(r.flood_stage_ft) };
  }).filter(Boolean);
  // bridges (mount points)
  const bt = table(src.bridges, ['bridge_id', 'lat', 'lon']); if (bt.error) return { error: 'The bridges layer ' + bt.error + '.' };
  const bridges = bt.rows.map(r => { const la = num(r.lat), lo = num(r.lon); if (!okLL(la, lo)) return null; const xy = proj({ lat: la, lon: lo }); let sn = null;
    names.forEach(n => { if (streams[n].kind !== 'stream') return; const x = snapTo(streams[n], xy); if (x.dist <= BRIDGE_SNAP_KM && (!sn || x.dist < sn.dist)) sn = x; });
    return sn ? { id: r.bridge_id, road: r.road || r.bridge_id, lat: la, lon: lo, xy, stream: sn.stream, km: sn.km } : null; }).filter(Boolean);
  // sites
  const sg = table(src.sites, ['site_id', 'lat', 'lon']); if (sg.error) return { error: 'The site list ' + sg.error + '. It needs site_id, lat and lon; name, type, criticality and water_note help.' };
  const seen = new Set(); const sites = [];
  sg.rows.forEach(r => { const la = num(r.lat), lo = num(r.lon); if (!r.site_id || !okLL(la, lo)) { warnings.push('Row ' + r._row + ' of the site list has no id or no usable lat/lon, so it was skipped.'); return; }
    if (seen.has(r.site_id)) { warnings.push('Site ' + r.site_id + ' is listed twice; the first row is used.'); return; } seen.add(r.site_id);
    const c = num(r.criticality); const xy = proj({ lat: la, lon: lo });
    const cands = names.map(n => snapTo(streams[n], xy)).filter(x => x.dist <= NEAR_WATER_KM).sort((a, b) => a.dist - b.dist).map(x => ({ waterbody: x.stream, kind: streams[x.stream].kind, dist: x.dist, km: x.km }));
    sites.push({ id: r.site_id, name: r.name || r.site_id, type: (r.type || '').toLowerCase().trim(), lat: la, lon: lo, xy, crit: c === null ? 3 : Math.max(1, Math.min(5, Math.round(c))), note: r.water_note || '', cands }); });
  if (!sites.length) return { error: 'The site list has no row with an id and a usable lat/lon.' };
  if (sites.length > MAX_SITES) return { error: 'The site list has ' + sites.length + ' sites; the limit is ' + MAX_SITES + '. Send a region at a time.' };
  const far = sites.filter(s => !s.cands.length && Math.min(...names.map(n => snapTo(streams[n], s.xy).dist)) > 50); if (far.length === sites.length) return { error: 'None of the sites is within 50 km of the channels in the streams layer. Load the layers for the sites\' area.' };
  const lines = String(src.notes || '').split(/\r?\n/).map(t => t.trim()).filter(Boolean).slice(0, 200).map((text, i) => ({ line: i + 1, text }));
  return { ctx: { isSample, streams, gauges, bridges, sites, lines, warnings, proj } };
}

// ---------- reading the notes ----------
const NUMW = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, an: 1, a: 1 };
function numbersIn(text) { const out = (String(text).match(/\d+(?:\.\d+)?/g) || []).map(Number); words(text).forEach(w => { if (NUMW[w.toLowerCase()] && w !== 'A' && w !== 'AN') out.push(NUMW[w.toLowerCase()]); });
  if (/\b(an|one|a)\s+hour\b/i.test(text)) out.push(1); if (/\bhalf an hour\b/i.test(text)) out.push(0.5); return out; }
const GENERIC = new Set(['LIFT', 'STATION', 'STATIONS', 'PLANT', 'PLANTS', 'YARD', 'ROAD', 'RD', 'ST', 'STREET', 'AVE', 'NORTH', 'SOUTH', 'EAST', 'WEST', 'OLD', 'NEW', 'PUBLIC', 'WORKS', 'THE', 'AND', 'OF', 'AT', 'PUMP', 'SITE', 'BOOSTER', 'TANK', 'STORAGE',
  'CREEK', 'CK', 'CR', 'RIVER', 'R', 'RUN', 'FORK', 'FK', 'BROOK', 'BAY', 'HARBOR', 'BRANCH', 'BR', 'LAKE', 'CANAL', 'STREAM', 'WATER', 'WASTEWATER', 'TREATMENT', 'FACILITY', 'MAIN', 'UPPER', 'LOWER', 'LS']);
const distinct = s => words(s).filter(w => w.length >= 3 && !GENERIC.has(w) && !/^\d+$/.test(w));
const hasWord = (text, w) => words(text).includes(w);
function namesSite(text, site) { if (new RegExp('(^|[^A-Za-z0-9])' + site.id.replace(/[^A-Za-z0-9]/g, '.') + '($|[^A-Za-z0-9])', 'i').test(text)) return true; let d = distinct(site.name); if (!d.length) d = words(site.name).filter(w => w.length >= 3 && !STOP.has(w) && !['OF', 'AT'].includes(w)); return d.length > 0 && d.every(w => hasWord(text, w)); }
const namesWater = (text, wb) => { const d = distinct(wb); return d.length > 0 && d.every(w => hasWord(text, w)); };
const hasType = (text, type) => { if (!type) return false; const t = norm(type), x = ' ' + norm(text) + ' '; return x.includes(' ' + t + ' ') || x.includes(' ' + t + 'S '); };
const DRAIN = /storm ?drain|drainage|ponding|rain(fall)?\b|runoff|sewer back|backs? up from the (drain|street)|catch basin|culvert/i;
const DRY = /nowhere near|no water|never (had|seen) water|never flooded|high ground|on the hill/i;
const OTHER = /\b(other|all other|rest|remaining|everything else|every other)\b/i;
const EXCL = /\b(leave (it|them)? ?out|leave out|skip|exclude|not part of|drop|being sold|sold|decommission|out of scope|no longer ours)\b/i;
const KEEP = /\b(keep|include|still ours)\b/i;
const STOP = new Set(['THE', 'AND', 'FOR', 'WITH', 'FROM', 'THAT', 'THIS', 'WHEN', 'THEN', 'THEIR', 'THEY', 'INTO', 'ONTO', 'WILL', 'SHOULD', 'ALERT', 'ALERTS', 'SITE']);

function validate(ctx, plan) {
  plan = plan || {}; const rej = [], used = new Set(), out = { wb: {}, hazard: {}, leads: [], budget: null, excluded: {}, responses: [], questions: [], assumptions: [], summary: '' };
  const L = n => ctx.lines.find(l => l.line === +n); const byId = id => ctx.sites.find(s => s.id === String(id || '').trim()) || ctx.sites.find(s => norm(s.name) === norm(id));
  const no = (what, why) => rej.push({ what, why });
  const arr = v => (Array.isArray(v) ? v : []).slice(0, 300);
  const types = [...new Set(ctx.sites.map(s => s.type).filter(Boolean))];
  // what a lead time or response applies to: a site, a site type, or "other"
  function target(applies, line, what) {
    const a = String(applies || '').trim(); const site = byId(a);
    if (site) return namesSite(line.text, site) ? { kind: 'site', value: site.id } : (no(what, 'line ' + line.line + ' does not name ' + site.id), null);
    const ty = types.find(t => norm(t) === norm(a) || norm(t) + 'S' === norm(a));
    if (ty) return hasType(line.text, ty) ? { kind: 'type', value: ty } : (no(what, 'line ' + line.line + ' does not mention ' + ty + 's'), null);
    if (/^(other|others|all other|rest|default)$/i.test(a)) return OTHER.test(line.text) ? { kind: 'other', value: 'other' } : (no(what, 'line ' + line.line + ' does not speak of the other sites'), null);
    no(what, '"' + a + '" is not a site id, a site type in the list, or "other"'); return null;
  }
  const cite = (n, what) => { const l = L(n); if (!l) { no(what, n == null ? 'no note line cited' : 'there is no note line ' + n); return null; } return l; };
  arr(plan.waterbodies).forEach(p => { const site = byId(p && p.site), what = 'Water for ' + ((p && p.site) || '?') + ': ' + ((p && p.waterbody) || '?');
    if (!site) return no(what, 'no such site'); const c = site.cands.find(x => norm(x.waterbody) === norm(p.waterbody));
    if (!c) return no(what, (p.waterbody || 'that water') + ' is not within ' + NEAR_WATER_KM + ' km of the site');
    if (c === site.cands[0]) { out.wb[site.id] = { waterbody: c.waterbody, from: 'nearest water' }; return; }
    const shared = distinct(c.waterbody).some(w => distinct(site.note).includes(w));
    const l = p.line != null ? L(p.line) : null;
    if (shared) { out.wb[site.id] = { waterbody: c.waterbody, from: 'site note names it' }; return; }
    if (l && namesSite(l.text, site) && namesWater(l.text, c.waterbody)) { used.add(l.line); out.wb[site.id] = { waterbody: c.waterbody, from: 'note line ' + l.line, line: l.line }; return; }
    no(what, site.cands[0].waterbody + ' is closer, and neither the site note nor ' + (l ? 'line ' + l.line : 'a cited line') + ' names both the site and ' + c.waterbody); });
  arr(plan.hazards).forEach(p => { const site = byId(p && p.site), h = String((p && p.hazard) || '').toLowerCase(), what = 'Hazard for ' + ((p && p.site) || '?') + ': ' + h;
    if (!site) return no(what, 'no such site'); const l = p.line != null ? L(p.line) : null; const cited = l && namesSite(l.text, site);
    const wb = (out.wb[site.id] && out.wb[site.id].waterbody) || (site.cands[0] && site.cands[0].waterbody);
    const wk = wb ? site.cands.find(c => c.waterbody === wb).kind : null;
    if (h === 'river' || h === 'tidal') { if (wk === (h === 'river' ? 'stream' : 'tidal')) { out.hazard[site.id] = { hazard: h, from: 'water picked' }; return; } return no(what, wb ? wb + ' is not ' + (h === 'river' ? 'a river or creek' : 'tidal water') : 'no water within ' + NEAR_WATER_KM + ' km'); }
    if (h === 'local') { if (cited && DRAIN.test(l.text)) { used.add(l.line); out.hazard[site.id] = { hazard: 'local', from: 'note line ' + l.line, line: l.line }; return; } if (DRAIN.test(site.note)) { out.hazard[site.id] = { hazard: 'local', from: 'site note' }; return; } return no(what, 'neither the site note nor a cited line that names the site speaks of drains, rain or ponding'); }
    if (h === 'none') { if (!site.cands.length) { out.hazard[site.id] = { hazard: 'none', from: 'no water nearby' }; return; } if (cited && DRY.test(l.text)) { used.add(l.line); out.hazard[site.id] = { hazard: 'none', from: 'note line ' + l.line, line: l.line }; return; } return no(what, site.cands[0].waterbody + ' is ' + Math.round(site.cands[0].dist * 1000) + ' m away and no cited line says the site stays dry'); }
    no(what, 'hazard must be river, tidal, local or none'); });
  arr(plan.lead_times).forEach(p => { const h = num(p && p.hours), what = 'Lead time ' + ((p && p.hours) || '?') + ' h for ' + ((p && p.applies_to) || '?'); const l = cite(p && p.line, what); if (!l) return;
    if (h === null || h <= 0 || h > 72) return no(what, 'hours must be between 0 and 72');
    if (!numbersIn(l.text).some(x => Math.abs(x - h) < 1e-9)) return no(what, 'line ' + l.line + ' does not say ' + h + ' hour' + (h === 1 ? '' : 's'));
    const t = target(p.applies_to, l, what); if (!t) return; used.add(l.line); out.leads.push({ kind: t.kind, value: t.value, hours: h, line: l.line }); });
  if (plan.budget && typeof plan.budget === 'object') { const b = plan.budget, n = num(b.sensors), what = 'Budget of ' + (b.sensors == null ? '?' : b.sensors) + ' sensors'; const l = cite(b.line, what);
    if (l) { if (n === null || n < 1 || n > 50 || n !== Math.round(n)) no(what, 'the number of sensors must be a whole number from 1 to 50'); else if (!/sensor/i.test(l.text)) no(what, 'line ' + l.line + ' does not speak of sensors'); else if (!numbersIn(l.text).includes(n)) no(what, 'line ' + l.line + ' does not say ' + n); else { used.add(l.line); out.budget = { sensors: n, line: l.line }; } } }
  arr(plan.exclude).forEach(p => { const site = byId(p && p.site), what = 'Leave out ' + ((p && p.site) || '?'); if (!site) return no(what, 'no such site'); const l = cite(p.line, what); if (!l) return;
    if (!namesSite(l.text, site)) return no(what, 'line ' + l.line + ' does not name ' + site.id); if (!EXCL.test(l.text) || KEEP.test(l.text)) return no(what, 'line ' + l.line + ' does not say to leave it out');
    used.add(l.line); out.excluded[site.id] = l.line; });
  arr(plan.responses).forEach(p => { p = p || {}; const owner = String(p.owner || '').trim(), action = String(p.action || '').trim(), what = 'On an alert at ' + (p.applies_to || '?') + ': ' + (owner || '?') + ' ' + action; const l = cite(p.line, what); if (!l) return;
    if (!owner || !norm(l.text).includes(norm(owner))) return no(what, 'line ' + l.line + ' does not name "' + owner + '"');
    const aw = words(action).filter(w => w.length >= 4 && !STOP.has(w)); if (!aw.length || !aw.some(w => hasWord(l.text, w))) return no(what, 'line ' + l.line + ' does not say that action');
    if (/\b(nobody|no one|not yet|has not|hasn'?t)\b/i.test(l.text)) return no(what, 'line ' + l.line + ' says nobody is named yet');
    const t = target(p.applies_to, l, what); if (!t) return; used.add(l.line); out.responses.push({ kind: t.kind, value: t.value, owner, action, line: l.line }); });
  arr(plan.questions).slice(0, 15).forEach(q => { const t = String((q && q.question) || q || '').trim().slice(0, 300); if (t) { const l = q && L(q.line); if (l) used.add(l.line); out.questions.push({ question: t, line: l ? l.line : null }); } });
  arr(plan.assumptions).slice(0, 10).forEach(a => { const t = String((a && a.text) || a || '').trim().slice(0, 300); if (t) { const l = a && L(a.line); if (l) used.add(l.line); out.assumptions.push(t + (l ? ' (line ' + l.line + ')' : '')); } });
  out.summary = String(plan.summary || '').trim().slice(0, 400); out.rejected = rej; out.used = used; return out;
}

// Keyword rules: what a script can read without a model. Lead times next to a site type or name, and a sensor count.
function readRules(ctx) {
  const types = [...new Set(ctx.sites.map(s => s.type).filter(Boolean))]; const plan = { lead_times: [], budget: null };
  ctx.lines.forEach(l => {
    const m = l.text.match(/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/i);
    if (m) { types.filter(t => hasType(l.text, t)).forEach(t => plan.lead_times.push({ applies_to: t, hours: +m[1], line: l.line })); ctx.sites.filter(s => namesSite(l.text, s)).forEach(s => plan.lead_times.push({ applies_to: s.id, hours: +m[1], line: l.line })); }
    const b = l.text.match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+sensors?\b/i); if (b && !plan.budget) plan.budget = { sensors: NUMW[b[1].toLowerCase()] || +b[1], line: l.line };
  });
  return plan;
}

// ---------- coverage ----------
// Best warning for water arriving at (stream, km) from observers upstream on the same channel. A gauge only warns for
// the flow that passes it, so every tributary joining in between must itself be watched; otherwise that gauge is
// "partial". extra is channel distance already travelled from this point down to the site.
function leadAt(ctx, obs, stream, km, extra, depth) {
  if (depth > 8) return null; const st = ctx.streams[stream]; if (!st) return null;
  const ups = obs.filter(o => o.stream === stream && o.km >= km - AT_SITE_KM).sort((a, b) => a.km - b.km);
  let best = null, partial = null;
  for (const o of ups) {
    const at = Math.abs(o.km - km) <= AT_SITE_KM; let lead = at ? 0 : (o.km - km + extra) / CELERITY_KMH; const via = [{ obs: o, km: o.km - km + extra }], miss = [];
    if (!at) st.tribs.filter(t => t.at > km && t.at < o.km).forEach(t => { const r = leadAt(ctx, obs, t.name, 0, extra + (t.at - km), depth + 1);
      if (!r || r.partial || r.lead === 0) { miss.push(t.name); (r && r.missing || []).forEach(x => miss.push(x)); } else { lead = Math.min(lead, r.lead); r.via.forEach(v => via.push(v)); } });
    if (!miss.length) { if (!best || lead > best.lead) best = { lead, via, missing: [], at }; }
    else if (!partial || (o.km - km) > (partial.raw || 0)) partial = { partial: true, lead: null, raw: (o.km - km + extra) / CELERITY_KMH, via, missing: [...new Set(miss)] };
  }
  return best || partial;
}
const SCORE = { COVERED: 1, SHORT: 0.6, PARTIAL: 0.4, 'ON-SITE': 0.3, GAP: 0, LOCAL: 0, DRY: 0, EXCLUDED: 0 };
const fmtH = h => (h < 1 ? Math.round(h * 60) + ' min' : r1(h) + ' h');
const kmS = k => (k < 1 ? Math.round(k * 1000) + ' m' : r1(k) + ' km');
function evaluate(ctx, sites, obs) {
  return sites.map(s => {
    if (s.excluded) return { status: 'EXCLUDED', why: 'Left out: note line ' + s.excluded + '.' };
    if (s.hazard === 'none') return { status: 'DRY', why: s.cands.length ? 'The notes say it stays dry.' : 'No river, creek or coast within ' + NEAR_WATER_KM + ' km.' };
    if (s.hazard === 'local') { const on = obs.find(o => o.site === s.id); return on ? { status: 'ON-SITE', lead: 0, via: [{ obs: on, km: 0 }], why: 'A sensor on site would see water rise in the lot, with no warning ahead. It floods from local drainage, which no stream gauge sees.' } : { status: 'LOCAL', why: 'Floods from local drainage, not a river or the coast. No stream gauge warns of it.' }; }
    if (s.hazard === 'tidal') { const t = obs.filter(o => o.tidal && o.stream === s.water).map(o => ({ o, d: hav(o, s) })).sort((a, b) => a.d - b.d)[0];
      return t && t.d <= TIDE_KM ? { status: 'COVERED', lead: null, tide: true, via: [{ obs: t.o, km: t.d }], why: t.o.name + ' is ' + kmS(t.d) + ' away on ' + s.water + '. Tides are predicted ahead; a storm surge can still run higher than forecast.' } : { status: 'GAP', why: 'No working tide station on ' + s.water + ' within ' + TIDE_KM + ' km.' }; }
    const r = leadAt(ctx, obs.filter(o => !o.tidal), s.water, s.km, 0, 0);
    const retired = ctx.gauges.filter(g => !g.active && g.stream === s.water && g.km > s.km - AT_SITE_KM);
    const down = ctx.gauges.filter(g => g.active && g.stream === s.water && g.km < s.km - AT_SITE_KM).sort((a, b) => b.km - a.km)[0];
    const tail = (retired.length ? ' ' + retired.map(g => g.name + ' (' + g.status + ')').join(', ') + ' no longer reports.' : '');
    const viaText = v => v.map(x => x.obs.name + ' (' + kmS(x.km) + ' up' + (x.obs.stream !== s.water ? ', on ' + x.obs.stream : '') + ')').join(' and ');
    if (r && !r.partial) {
      if (r.at) return { status: 'ON-SITE', lead: 0, via: r.via, why: 'Only the sensor at the site watches this water, so there is no warning ahead.' + tail };
      const st = r.lead >= s.req - 1e-9 ? 'COVERED' : 'SHORT'; const tight = st === 'COVERED' && r.lead < s.req * 1.25;
      return { status: st, lead: r.lead, via: r.via, tight, why: 'About ' + fmtH(r.lead) + ' of warning from ' + viaText(r.via) + (st === 'COVERED' ? '; ' : ', short of the ') + fmtH(s.req) + ' needed.' + (tight ? ' That margin is thin, so check it against measured travel times.' : '') + tail };
    }
    if (r && r.partial) return { status: 'PARTIAL', lead: null, raw: r.raw, via: r.via.slice(0, 1), missing: r.missing, why: r.via[0].obs.name + ' upstream sees ' + s.water + ' but not ' + r.missing.join(' or ') + ', which joins in between with no working gauge.' + tail };
    return { status: 'GAP', why: 'No working gauge upstream on ' + s.water + '.' + (down ? ' ' + down.name + ' is ' + kmS(s.km - down.km) + ' downstream, so it reports after the water has passed.' : '') + tail };
  });
}
function naive(ctx, s) { const g = ctx.gauges.map(x => ({ x, d: hav(x, s) })).sort((a, b) => a.d - b.d)[0]; return g ? { gauge: g.x.name, active: g.x.active, dist: r1(g.d), covered: g.d <= NAIVE_KM } : { gauge: null, covered: false }; }

// ---------- sensor plan ----------
function placeSensors(ctx, sites, budget) {
  const gaugeObs = ctx.gauges.filter(g => g.active && g.stream).map(g => ({ id: g.id, name: g.name, stream: g.stream, km: g.km, lat: g.lat, lon: g.lon, tidal: ctx.streams[g.stream].kind === 'tidal', kind: 'gauge' }));
  const cands = ctx.bridges.map(b => ({ id: b.id, name: b.road + ' bridge', mount: b.road + ' bridge over ' + b.stream, stream: b.stream, km: b.km, lat: b.lat, lon: b.lon, kind: 'sensor' }))
    .concat(sites.filter(s => !s.excluded && (s.hazard === 'river' || s.hazard === 'local')).map(s => ({ id: 'AT-' + s.id, name: 'sensor at ' + s.id, mount: 'On site at ' + s.name, stream: s.hazard === 'river' ? s.water : null, km: s.hazard === 'river' ? s.km : null, lat: s.lat, lon: s.lon, site: s.id, kind: 'sensor' })));
  const total = ev => ev.reduce((a, e, i) => a + sites[i].crit * (SCORE[e.status] || 0), 0);
  let obs = gaugeObs.slice(), cur = evaluate(ctx, sites, obs); const before = cur, picked = [];
  const max = budget ? budget.sensors : 5, minGain = budget ? 0.05 : 1;
  for (let k = 0; k < max; k++) {
    let best = null;
    cands.forEach(c => { if (picked.some(p => p.id === c.id)) return; const ev = evaluate(ctx, sites, obs.concat([c])); const gain = total(ev) - total(cur); if (gain > minGain + 1e-9 && (!best || gain > best.gain + 1e-9)) best = { c, ev, gain }; });
    if (!best) break;
    const changes = sites.map((s, i) => ({ s, a: cur[i], b: best.ev[i] })).filter(x => x.a.status !== x.b.status || (x.b.status !== 'COVERED' && (x.b.lead || 0) > (x.a.lead || 0) + 0.05)).map(x => ({ site: x.s.id, name: x.s.name, from: x.a.status, to: x.b.status, lead: x.b.lead == null ? null : r1(x.b.lead), req: x.s.req }));
    picked.push(Object.assign({}, best.c, { rank: picked.length + 1, gain: r1(best.gain), changes, river_km: best.c.km == null ? null : r1(best.c.km) })); obs = obs.concat([best.c]); cur = best.ev;
  }
  return { before, after: cur, sensors: picked, unused: max - picked.length, gaugeObs };
}

// ---------- build ----------
const list = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
const STATUS_TEXT = { COVERED: 'covered', SHORT: 'short warning', PARTIAL: 'partial', 'ON-SITE': 'on-site only', GAP: 'gap', LOCAL: 'local drainage', DRY: 'no water nearby', EXCLUDED: 'left out' };
function build(ctx, plan, source) {
  const v = validate(ctx, plan); const L = n => ctx.lines.find(l => l.line === n);
  const sites = ctx.sites.map(s0 => {
    const s = Object.assign({}, s0); const pick = v.wb[s.id]; const c = pick ? s.cands.find(x => x.waterbody === pick.waterbody) : s.cands[0];
    s.water = c ? c.waterbody : null; s.water_from = pick ? pick.from : c ? 'nearest water, ' + Math.round(c.dist * 1000) + ' m' : ''; s.km = c ? c.km : null; s.water_dist = c ? c.dist : null; s.wline = pick && pick.line;
    const hz = v.hazard[s.id];
    s.hazard = hz ? hz.hazard : !c ? (DRAIN.test(s.note) ? 'local' : 'none') : c.kind === 'tidal' ? 'tidal' : 'river'; s.hazard_from = hz ? hz.from : !c && DRAIN.test(s.note) ? 'site note' : '';
    if (hz && hz.line) s.hline = hz.line;
    if (v.excluded[s.id]) s.excluded = v.excluded[s.id];
    const lt = v.leads.find(x => x.kind === 'site' && x.value === s.id) || v.leads.find(x => x.kind === 'type' && x.value === s.type) || v.leads.find(x => x.kind === 'other');
    s.req = lt ? lt.hours : DEFAULT_LEAD_H; s.req_line = lt ? lt.line : null; s.req_default = !lt;
    s.naive = naive(ctx, s); return s; });
  const P = placeSensors(ctx, sites, v.budget);
  const rows = sites.map((s, i) => {
    const b = P.before[i], a = P.after[i]; const resp = v.responses.find(x => x.kind === 'site' && x.value === s.id) || v.responses.find(x => x.kind === 'type' && x.value === s.type) || v.responses.find(x => x.kind === 'other');
    const alerts = !s.excluded && ['COVERED', 'SHORT', 'PARTIAL', 'ON-SITE'].includes(a.status);
    return { id: s.id, name: s.name, type: s.type, crit: s.crit, note: s.note, lat: s.lat, lon: s.lon, xy: s.xy, water: s.water, water_from: s.water_from, water_line: s.wline || null, river_km: s.km == null ? null : r1(s.km), hazard: s.hazard, hazard_from: s.hazard_from,
      excluded: s.excluded || null, req: s.req, req_line: s.req_line, req_default: s.req_default && !s.excluded && ['river'].includes(s.hazard),
      naive: s.naive, before: { status: b.status, lead: b.lead == null ? null : r1(b.lead), why: b.why, missing: b.missing || [], tight: !!b.tight }, after: { status: a.status, lead: a.lead == null ? null : r1(a.lead), why: a.why, missing: a.missing || [], tight: !!a.tight },
      response: alerts && resp ? { owner: resp.owner, action: resp.action, line: resp.line } : null, needs_owner: alerts && !resp, candidates: s.cands.map(c => ({ waterbody: c.waterbody, dist_m: Math.round(c.dist * 1000) })) };
  });
  const scope = rows.filter(r => !r.excluded), exposed = scope.filter(r => r.hazard !== 'none');
  const cnt = (list, k, st) => list.filter(r => r[k].status === st).length;
  const counts = { sites: rows.length, in_scope: scope.length, exposed: exposed.length, naive_covered: scope.filter(r => r.naive.covered).length, covered_now: cnt(exposed, 'before', 'COVERED'), covered_after: cnt(exposed, 'after', 'COVERED'),
    sensors: P.sensors.length, budget: v.budget ? v.budget.sensors : null, no_owner: rows.filter(r => r.needs_owner).length,
    naive_wrong: scope.filter(r => r.naive.covered !== (r.before.status === 'COVERED')).length };
  const saved = scope.filter(r => !r.naive.covered && r.before.status === 'COVERED');
  const fooled = scope.filter(r => r.naive.covered && r.before.status !== 'COVERED' && r.hazard !== 'none');
  // questions: from the checks first, then the agent's
  const qs = [];
  rows.forEach(r => { if (r.excluded) return;
    if (r.after.status === 'SHORT') qs.push({ question: r.name + ' gets about ' + fmtH(r.after.lead) + ' of warning even after the plan, under the ' + fmtH(r.req) + ' your crews need. Can they start on the upstream alert, or keep a pump staged there in wet weather?', line: r.req_line });
    if (r.after.status === 'PARTIAL') qs.push({ question: 'At ' + r.name + ', ' + r.after.missing.join(' and ') + ' joins with no gauge, so a rise there comes unannounced. Is that a known risk?', line: null });
    if (r.after.status === 'LOCAL') qs.push({ question: r.name + ' floods from local drainage, which a stream sensor will not see coming. Would a rainfall alert serve better, or do you want a sensor on site to log each event?', line: r.hazard_from && /line/.test(r.hazard_from) ? +r.hazard_from.split(' ').pop() : null });
    if (r.req_default && r.after.status !== 'DRY') qs.push({ question: 'How much notice does your team need at ' + r.name + '? I assumed ' + fmtH(DEFAULT_LEAD_H) + '.', line: null });
    if (r.needs_owner) qs.push({ question: 'Who gets the alert at ' + r.name + ', and what do they do when it fires?', line: null }); });
  if (!v.budget) qs.push({ question: 'How many sensors can the first phase pay for? The plan shows the picks that add the most until the gain gets small.', line: null });
  const seen = new Set(qs.map(q => norm(q.question).slice(0, 40)));
  v.questions.forEach(q => { const k = norm(q.question).slice(0, 40); const dup = rows.some(r => r.needs_owner && norm(q.question).includes(norm(r.name))); if (!seen.has(k) && !dup) { seen.add(k); qs.push(q); } });
  const unused = ctx.lines.filter(l => !v.used.has(l.line) && !rows.some(r => r.water_line === l.line || r.req_line === l.line || r.excluded === l.line || (r.response && r.response.line === l.line)));
  const sensors = P.sensors.map(x => ({ rank: x.rank, id: x.id, mount: x.mount, stream: x.stream, river_km: x.river_km, lat: x.lat, lon: x.lon, xy: ctx.proj(x), site: x.site || null, gain: x.gain, changes: x.changes }));
  const after = cnt(exposed, 'after', 'COVERED');
  const summary = exposed.length + ' sites face water. ' + counts.covered_now + ' already have enough warning from public gauges' + (saved.length ? ', including ' + saved.map(r => r.name).join(' and ') + ', which a nearest-gauge check calls a gap' : '') + '. '
    + (sensors.length ? 'With ' + sensors.length + ' sensor' + (sensors.length > 1 ? 's' : '') + ' placed by this plan, ' + after + ' are covered.' : 'No sensor in the candidates improves coverage.')
    + (counts.no_owner ? ' ' + counts.no_owner + ' site' + (counts.no_owner > 1 ? 's' : '') + ' would get alerts with no one named to act.' : '');
  const hook = 'A nearest-gauge check says ' + counts.naive_covered + ' of ' + counts.in_scope + ' sites are covered. Checked, ' + counts.covered_now + ' are.'
    + (fooled.length ? ' It counts ' + list(fooled.map(r => r.id)) + ' as covered because a gauge is close, but ' + (fooled.length > 1 ? 'for each one' : 'there') + ' the gauge is downstream, on other water, or too close to give enough notice.' : '')
    + (saved.length ? ' It calls ' + list(saved.map(r => r.name)) + ' a gap, though a public gauge upstream already gives ' + saved.map(r => fmtH(r.before.lead)).join(' and ') + ' of warning, so it does not need one of the first sensors.' : '');
  const note = source === 'sample' ? 'No model key is set, so the sample uses a stored agent reading of its notes.' : source === 'rules' ? 'No model is connected, so the notes were read by keyword rules only: lead times and the sensor budget. Which water each site floods from is the nearest channel.' : '';
  const result = { source, note, warnings: ctx.warnings, settings: { celerity_kmh: CELERITY_KMH, near_water_km: NEAR_WATER_KM, naive_km: NAIVE_KM, tide_km: TIDE_KM, default_lead_h: DEFAULT_LEAD_H }, counts, sites: rows, sensors, budget: v.budget,
    leads: v.leads, responses: v.responses, questions: qs, assumptions: v.assumptions, rejected: v.rejected, unused_lines: unused, summary, hook, agent_summary: source === 'agent' ? v.summary : '',
    map: mapData(ctx, P.gaugeObs) };
  result.proposal = proposal(result);
  return result;
}
function base(ctx) { return ctx.isSample ? build(ctx, S.READING, 'sample') : build(ctx, readRules(ctx), 'rules'); }
function mapData(ctx, gobs) { return { streams: Object.values(ctx.streams).map(s => ({ name: s.name, kind: s.kind, xy: s.xy })), gauges: ctx.gauges.map(g => ({ id: g.id, name: g.name, active: g.active, xy: g.xy, tidal: !!(g.stream && ctx.streams[g.stream].kind === 'tidal') })), bridges: ctx.bridges.map(b => ({ id: b.id, xy: b.xy })) }; }

// ---------- outputs ----------
const q = v => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
function sitesCSV(r) { const k = ['site_id', 'name', 'type', 'criticality', 'water', 'water_from', 'hazard', 'lead_needed_h', 'nearest_gauge', 'nearest_gauge_km', 'simple_check', 'status_now', 'warning_now_h', 'status_after_plan', 'warning_after_h', 'why', 'who_acts'];
  return k.join(',') + '\n' + r.sites.map(s => [s.id, s.name, s.type, s.crit, s.water || '', s.water_from, s.hazard, s.req, s.naive.gauge, s.naive.dist, s.naive.covered ? 'covered' : 'gap', STATUS_TEXT[s.before.status], s.before.lead, STATUS_TEXT[s.after.status], s.after.lead, s.after.why, s.response ? s.response.owner + ': ' + s.response.action : s.needs_owner ? 'not named' : ''].map(q).join(',')).join('\n') + '\n'; }
function sensorsCSV(r) { return 'rank,mount,water,river_km,lat,lon,sites_improved\n' + r.sensors.map(x => [x.rank, x.mount, x.stream || '', x.river_km, x.lat, x.lon, x.changes.map(c => c.site + ' ' + STATUS_TEXT[c.from] + ' to ' + STATUS_TEXT[c.to] + (c.lead != null ? ' (' + c.lead + ' h)' : '')).join('; ')].map(q).join(',')).join('\n') + '\n'; }
function proposal(r) {
  const c = r.counts; const out = ['# First-phase monitoring plan', '', r.summary, '', '## Where the sensors go', ''];
  if (!r.sensors.length) out.push('No candidate mount point improves coverage.');
  r.sensors.forEach(x => out.push(x.rank + '. ' + x.mount + (x.river_km != null ? ' (river km ' + x.river_km + ' on ' + x.stream + ')' : '') + ': ' + x.changes.map(ch => ch.name + ' from ' + STATUS_TEXT[ch.from] + ' to ' + STATUS_TEXT[ch.to] + (ch.lead ? ', ' + fmtH(ch.lead) + ' of warning' : '')).join('; ') + '.'));
  out.push('', '## Sites public gauges already cover', '');
  const cov = r.sites.filter(s => !s.excluded && s.before.status === 'COVERED'); cov.forEach(s => out.push('- ' + s.name + ': ' + s.before.why)); if (!cov.length) out.push('- None.');
  out.push('', '## When an alert fires', '');
  r.sites.filter(s => s.response).forEach(s => out.push('- ' + s.name + ': the ' + s.response.owner + ' ' + s.response.action + '.'));
  r.sites.filter(s => s.needs_owner).forEach(s => out.push('- ' + s.name + ': nobody named yet.'));
  out.push('', '## Open questions', ''); r.questions.forEach((x, i) => out.push((i + 1) + '. ' + x.question));
  out.push('', 'Warning times assume a flood wave moves about ' + r.settings.celerity_kmh + ' km/h along the channel. The first season of readings should replace that with measured travel times.');
  return out.join('\n') + '\n';
}

module.exports = { parseCSV, hav, prepare, validate, readRules, build, base, evaluate, naive, numbersIn, namesSite, sitesCSV, sensorsCSV, proposal, STATUS_TEXT, fmtH, CELERITY_KMH, NEAR_WATER_KM, NAIVE_KM, DEFAULT_LEAD_H };
