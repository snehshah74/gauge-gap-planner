'use strict';
// Checks for the assessment: parsing, geometry, coverage, the notes checks and the sensor plan. No model needed.
const assert = require('assert'); const D = require('../lib/domain'); const S = require('../lib/sample');
let n = 0; const t = (name, f) => { f(); n++; console.log('ok  ' + name); };
const CTX = D.prepare({}).ctx; const R = D.base(CTX); const RULES = D.build(CTX, D.readRules(CTX), 'rules');
const withPlan = extra => D.build(CTX, Object.assign({}, S.READING, extra), 'agent');
const site = (r, id) => r.sites.find(s => s.id === id);

t('parsing: quoted CSV, header aliases, and distances', () => {
  assert.deepEqual(D.parseCSV('a,b\n"x, y","he said ""hi"""\n'), [['a', 'b'], ['x, y', 'he said "hi"']]);
  const p = D.prepare({ sites: 'ID,Site Name,Latitude,Longitude\nA1,Pump house,44.71079,-67.40063\n' }); assert.ok(!p.error, p.error); assert.equal(p.ctx.sites[0].name, 'Pump house'); assert.equal(p.ctx.sites[0].crit, 3);
  assert.equal(Math.round(D.hav({ lat: 0, lon: 0 }, { lat: 1, lon: 0 })), 111);
  assert.deepEqual(D.numbersIn('an hour of notice'), [1]); assert.ok(D.numbersIn('three sensors in phase 1').includes(3)); });
t('layers: channels join their parents, gauges and bridges snap to channels', () => {
  const s = CTX.streams; assert.equal(s['Mill Creek'].parent, 'Ashford River'); assert.ok(Math.abs(s['Mill Creek'].parentKm - 12.0) < 0.2); assert.equal(s['Dry Fork'].parent, 'Mill Creek');
  assert.equal(CTX.gauges.length, 6); assert.equal(CTX.gauges.filter(g => !g.active).length, 1); assert.equal(CTX.gauges.find(g => g.id === 'DEMO-T1').stream, 'Ashford Bay');
  assert.equal(CTX.bridges.length, 9); assert.ok(Math.abs(CTX.bridges.find(b => b.id === 'BR-114').km - 13) < 0.05); assert.equal(CTX.sites.length, 11); assert.deepEqual(CTX.warnings, []); });
t('the hook: a nearest-gauge check says 8 of 10 covered; checked, 3 of the 9 that face water are', () => {
  const c = R.counts; assert.equal(c.naive_covered, 8); assert.equal(c.in_scope, 10); assert.equal(c.exposed, 9); assert.equal(c.covered_now, 3); assert.equal(c.covered_after, 7); assert.equal(c.sensors, 3); assert.equal(c.no_owner, 2);
  assert.match(R.hook, /8 of 10 sites are covered\. Checked, 3 are/); });
t('a gauge close by is not coverage: downstream, on other water, or too close', () => {
  assert.equal(site(R, 'LS-1').naive.covered, true); assert.equal(site(R, 'LS-1').before.status, 'GAP'); assert.match(site(R, 'LS-1').before.why, /Mill Creek at Hayes Street \(retired 2019\) no longer reports/);
  assert.equal(site(R, 'LS-2').before.status, 'PARTIAL'); assert.deepEqual(site(R, 'LS-2').before.missing, ['Mill Creek']);
  assert.equal(site(R, 'LS-3').before.status, 'SHORT'); assert.equal(site(R, 'LS-3').before.lead, 1);
  assert.equal(site(R, 'LS-5').before.status, 'GAP'); assert.match(site(R, 'LS-5').before.why, /downstream/);
  assert.equal(site(R, 'YARD').before.status, 'LOCAL'); assert.equal(site(R, 'TANK').before.status, 'DRY'); });
t('and a gauge far away can be: the water plant has 3.2 h from a gauge 13 km upstream, flagged as a thin margin', () => {
  const w = site(R, 'NWP'); assert.equal(w.naive.covered, false); assert.equal(w.before.status, 'COVERED'); assert.equal(w.before.lead, 3.2); assert.equal(w.req, 3); assert.equal(w.before.tight, true);
  assert.ok(!R.sensors.some(x => x.stream === 'Ashford River')); });
t('a gauge warns only for flow that passes it: tributaries in between must be watched too', () => {
  const b = site(R, 'BPS'); assert.equal(b.before.status, 'COVERED'); assert.equal(b.before.lead, 3.5); assert.match(b.before.why, /Cedar Run near Oakdale/);
  const noCedar = D.build(Object.assign({}, CTX, { gauges: CTX.gauges.filter(g => g.id !== 'DEMO-G5') }), S.READING, 'agent'); assert.equal(site(noCedar, 'BPS').before.lead, 1); });
t('tidal sites go by the tide station on the same water', () => { const w = site(R, 'BWP'); assert.equal(w.hazard, 'tidal'); assert.equal(w.before.status, 'COVERED'); assert.match(w.before.why, /DEMO|tide station/); });
t('the sensor plan: code picks bridges in order of covered sites weighted by criticality', () => {
  assert.deepEqual(R.sensors.map(x => x.id), ['BR-114', 'BR-207', 'BR-310']);
  assert.deepEqual(R.sensors[0].changes.map(c => c.site + ' ' + c.to), ['LS-1 COVERED', 'LS-2 COVERED']); assert.equal(R.sensors[0].changes[0].lead, 3.2);
  assert.equal(site(R, 'LS-4').after.status, 'SHORT'); assert.ok(R.questions.some(q => /Dry Fork Lift Station gets about 1.5 h/.test(q.question)));
  const one = withPlan({ budget: { sensors: 3, line: 2 }, exclude: [] }); assert.equal(site(one, 'QRY').excluded, null);
  const none = withPlan({ budget: null }); assert.equal(none.budget, null); assert.ok(none.questions.some(q => /How many sensors/.test(q.question))); assert.ok(none.sensors.length >= 3); });
t('without the notes, LS-1 matches the nearest water and looks covered', () => {
  const l = site(RULES, 'LS-1'); assert.equal(l.water, 'Ashford River'); assert.equal(l.before.status, 'COVERED'); assert.equal(site(RULES, 'QRY').excluded, null);
  assert.equal(RULES.counts.no_owner, 9); assert.equal(RULES.budget.sensors, 3); assert.match(RULES.note, /keyword rules/); });
t('a water pick needs to be within reach, and the nearest or named by the site note or a cited line', () => {
  const x = withPlan({ waterbodies: [{ site: 'LS-1', waterbody: 'Mill Creek', line: 4 }, { site: 'LS-5', waterbody: 'Ashford River', line: 3 }, { site: 'BPS', waterbody: 'Ashford River' }] });
  assert.equal(site(x, 'LS-1').water, 'Ashford River'); assert.equal(x.rejected.length, 2); assert.match(x.rejected[1].why, /not within 1.5 km/); });
t('numbers, roles and leave-outs need a note line that says them', () => {
  const x = withPlan({ lead_times: [{ applies_to: 'lift station', hours: 6, line: 4 }, { applies_to: 'booster station', hours: 1, line: 6 }, { applies_to: 'other', hours: 1, line: 6 }], budget: { sensors: 5, line: 2 },
    exclude: [{ site: 'LS-1', line: 3 }, { site: 'QRY', line: 7 }], responses: [{ applies_to: 'BWP', owner: 'shift engineer', action: 'closes the gate', line: 11 }, { applies_to: 'lift station', owner: 'on-call supervisor', action: 'dispatches the pump crew', line: 9 }, { applies_to: 'BWP', owner: 'Nobody', action: 'acts on alerts', line: 11 }],
    hazards: [{ site: 'BPS', hazard: 'none', line: 6 }, { site: 'YARD', hazard: 'local', line: 8 }] });
  const why = x.rejected.map(r => r.why).join(' | ');
  assert.match(why, /does not say 6 hours/); assert.match(why, /does not mention booster stations/); assert.match(why, /does not say 5/); assert.match(why, /does not say to leave it out/); assert.match(why, /does not name "shift engineer"/); assert.match(why, /nobody is named/); assert.match(why, /no cited line says the site stays dry/);
  assert.equal(x.rejected.length, 7); assert.equal(x.budget, null); assert.equal(site(x, 'LS-1').excluded, null); assert.equal(site(x, 'BWP').needs_owner, true); });
t('unused note lines and outputs', () => {
  assert.deepEqual(R.unused_lines.map(l => l.line), [1, 12]);
  assert.match(D.sitesCSV(R).split('\n')[0], /^site_id,name,type/); assert.equal(D.sitesCSV(R).trim().split('\n').length, 12);
  assert.match(D.sensorsCSV(R), /Route 9 bridge over Mill Creek/); assert.match(R.proposal, /## Where the sensors go[\s\S]*Route 9 bridge/); assert.match(R.proposal, /Kent Road Booster Station: nobody named yet/); });
t('bad input gets a plain error', () => {
  assert.match(D.prepare({ sites: 'name,lat\nx,1\n' }).error, /missing the columns site_id, lon/);
  assert.match(D.prepare({ sites: 'site_id,lat,lon\nA,10,10\n' }).error, /within 50 km/);
  assert.match(D.prepare({ streams: 'waterbody,lat,lon\nX,1,1\n' }).error, /two or more points/); });
console.log(n + ' assessment tests passed');
