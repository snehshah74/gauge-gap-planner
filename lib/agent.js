'use strict';
// The agent does the reading in a site assessment: which water each site really floods from (from the channels code
// finds within reach), and what the call notes say about lead times, the sensor budget, sites to leave out and who acts
// on an alert. It runs check_plan (code computes every distance, warning time, coverage call and sensor pick), fixes
// what was rejected, then submits. The server rebuilds the result from the submission through validate(), so a water,
// number, owner or note line the inputs do not support never reaches the coverage table or the sensor plan.
const { makeClient } = require('./llm'); const D = require('./domain');

const LINE = { type: 'integer', description: 'The note line that says so' };
const TARGET = { type: 'string', description: 'A site id, a site type from get_sites (for example "lift station"), or "other" for every site without its own rule' };
const PLAN = {
  waterbodies: { type: 'array', description: 'Only where the water a site floods from is not the nearest one. Pick from the site\'s candidates.', items: { type: 'object', properties: { site: { type: 'string' }, waterbody: { type: 'string' }, line: LINE }, required: ['site', 'waterbody'] } },
  hazards: { type: 'array', description: 'Only where the notes change what kind of flooding a site has.', items: { type: 'object', properties: { site: { type: 'string' }, hazard: { type: 'string', enum: ['river', 'tidal', 'local', 'none'] }, line: LINE }, required: ['site', 'hazard'] } },
  lead_times: { type: 'array', description: 'Hours of notice the team needs before water arrives, as the notes give them.', items: { type: 'object', properties: { applies_to: TARGET, hours: { type: 'number' }, line: LINE }, required: ['applies_to', 'hours', 'line'] } },
  budget: { type: 'object', description: 'How many sensors the first phase pays for.', properties: { sensors: { type: 'integer' }, line: LINE } },
  exclude: { type: 'array', description: 'Sites the notes say to leave out.', items: { type: 'object', properties: { site: { type: 'string' }, line: LINE }, required: ['site', 'line'] } },
  responses: { type: 'array', description: 'Who acts when an alert fires, and what they do, in the notes\' words.', items: { type: 'object', properties: { applies_to: TARGET, owner: { type: 'string', description: 'The role exactly as the note line writes it' }, action: { type: 'string' }, line: LINE }, required: ['applies_to', 'owner', 'action', 'line'] } },
};
const TOOLS = [
  { name: 'get_sites', description: 'The prospect\'s sites: id, name, type, criticality, their own note about water, and every channel or coast within 1.5 km with its distance, nearest first.', input_schema: { type: 'object', properties: {} } },
  { name: 'get_notes', description: 'The call notes, one numbered line each. Every item you submit must cite one of these line numbers.', input_schema: { type: 'object', properties: {} } },
  { name: 'get_layers', description: 'The public layers: channels and what each joins, gauges with their status and channel, and how many bridges can carry a sensor.', input_schema: { type: 'object', properties: {} } },
  { name: 'check_plan', description: 'Runs the whole assessment with your draft. Returns each site\'s coverage now and after the sensor plan, the sensors code placed, sites with no one to act on an alert, what was rejected and why, and note lines nothing uses yet.', input_schema: { type: 'object', properties: PLAN } },
  { name: 'submit_plan', description: 'Submit once, at the end. Same fields as check_plan plus "questions" for the prospect, "assumptions" you made (cite a line when one applies), and a one-sentence "summary".', input_schema: { type: 'object', properties: Object.assign({}, PLAN, {
    questions: { type: 'array', items: { type: 'object', properties: { question: { type: 'string' }, line: { type: 'integer' } }, required: ['question'] } },
    assumptions: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, line: { type: 'integer' } }, required: ['text'] } },
    summary: { type: 'string' } }) } },
];

const SYSTEM = `You help a solutions engineer scope water monitoring for a prospect before any sensor is installed. You get the prospect's site list, notes from the kickoff call, and public layers: channels, stream and tide gauges, and bridges that can carry a sensor.

Your job is the reading:
- waterbodies: by default each site floods from the nearest water. Where the site's own note or a call note says it floods from other water within reach, pick that water from the site's candidates and cite the line.
- hazards: mark a site "local" when the notes say it floods from storm drains or rain rather than a river or the coast, and "none" when they say it stays dry.
- lead_times: hours of notice the team needs, for a site, a site type, or "other", with the line that gives the number.
- budget: how many sensors the first phase pays for.
- exclude: sites the notes say to leave out.
- responses: who acts on an alert and what they do, with the role written exactly as in the note.
- questions: for the prospect, one plain sentence each, for anything unclear, missing or that the checks could not settle.
- assumptions: readings you chose where a note could be taken two ways.

Rules:
- Never add a site, water, number, role or note line the tools did not show you.
- Code computes every distance, warning time, coverage call and sensor placement. Never state or change those numbers yourself.
- A gauge close to a site is not coverage by itself. Code decides coverage; your part is to make sure each site is matched to the water that really floods it.
- When unsure, take the cautious reading and ask.
- Call check_plan before you submit, fix anything rejected, and look at the unused note lines. Finish by calling submit_plan once.
- Plain language, no exclamation marks.`;

function runTool(name, input, ctx) {
  input = input || {};
  if (name === 'get_sites') return { sites: ctx.sites.map(s => ({ id: s.id, name: s.name, type: s.type, criticality: s.crit, note: s.note, water_within_1_5_km: s.cands.map(c => ({ waterbody: c.waterbody, kind: c.kind, distance_m: Math.round(c.dist * 1000) })) })), site_types: [...new Set(ctx.sites.map(s => s.type).filter(Boolean))] };
  if (name === 'get_notes') return { lines: ctx.lines };
  if (name === 'get_layers') return { channels: Object.values(ctx.streams).map(s => ({ name: s.name, kind: s.kind, joins: s.parent || null, length_km: Math.round(s.length * 10) / 10 })),
    gauges: ctx.gauges.map(g => ({ id: g.id, name: g.name, status: g.status, on: g.stream })), bridges_on_channels: ctx.bridges.length };
  if (name === 'check_plan') {
    const o = D.build(ctx, input, 'check');
    return { sites: o.sites.map(s => ({ id: s.id, water: s.water, water_from: s.water_from, hazard: s.hazard, lead_needed_h: s.req, now: s.before.status + (s.before.lead != null ? ' ' + s.before.lead + ' h' : ''), after_plan: s.after.status + (s.after.lead != null ? ' ' + s.after.lead + ' h' : ''), why: s.after.why, who_acts: s.response ? s.response.owner : s.needs_owner ? 'nobody named' : null })),
      sensors: o.sensors.map(x => x.mount + ': ' + x.changes.map(c => c.site + ' ' + c.from + ' to ' + c.to).join(', ')), budget: o.budget, rejected: o.rejected, unused_note_lines: o.unused_lines.map(l => l.line) };
  }
  return { error: 'Unknown tool.' };
}
const describe = (n, i, o) => o && o.error ? n + ': ' + o.error
  : n === 'get_sites' ? 'Read ' + o.sites.length + ' sites and the water within reach of each'
  : n === 'get_notes' ? 'Read ' + o.lines.length + ' note lines'
  : n === 'get_layers' ? 'Read the public layers: ' + o.channels.length + ' channels, ' + o.gauges.length + ' gauges, ' + o.bridges_on_channels + ' bridges'
  : n === 'check_plan' ? 'Checked a plan: ' + o.sites.filter(s => /^COVERED/.test(s.after_plan)).length + ' sites covered after ' + o.sensors.length + ' sensors, ' + o.rejected.length + ' rejected, ' + o.unused_note_lines.length + ' lines unused' : n;

async function runAgent(o) {
  const ctx = o.ctx, client = o.client || makeClient(o.llm, { fetchImpl: o.fetchImpl, sleep: o.sleep }), maxTurns = o.maxTurns || 12;
  client.start(SYSTEM, TOOLS, 'New prospect: ' + ctx.sites.length + ' sites, ' + ctx.lines.length + ' note lines, ' + ctx.gauges.length + ' gauges in the public layers.\n\nRead the sites, the notes and the layers, check your plan, then submit it.');
  const trace = [], usage = { input: 0, output: 0 }; let sub = null;
  for (let t = 0; t < maxTurns && !sub; t++) {
    if (t === maxTurns - 2) client.nudge('You are almost out of turns. Call submit_plan now with your best plan.');
    const x = await client.step(); usage.input += x.usage.input; usage.output += x.usage.output;
    if (!x.calls.length) { client.nudge('Call a tool. When you are done, call submit_plan.'); continue; }
    const results = [];
    for (const c of x.calls) {
      if (c.name === 'submit_plan') { sub = c.input || {}; trace.push({ tool: 'submit_plan', note: 'Plan submitted' }); results.push({ id: c.id, content: 'Received.' }); continue; }
      const out = runTool(c.name, c.input || {}, ctx); trace.push({ tool: c.name, note: describe(c.name, c.input || {}, out) }); results.push({ id: c.id, content: JSON.stringify(out).slice(0, 14000) });
    }
    client.addResults(results);
  }
  if (!sub) { const b = D.base(ctx); b.note = 'The agent did not finish, so this is the result without it.'; return { result: b, trace, usage }; }
  return { result: D.build(ctx, sub, 'agent'), trace, usage, model: client.label };
}

module.exports = { TOOLS, SYSTEM, runTool, runAgent };
