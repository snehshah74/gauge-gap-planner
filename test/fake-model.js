'use strict';
// Scripted stand-in for an OpenAI-compatible chat API, for tests. Not a real model.
// It reads the sites, notes and layers, then checks and submits the stored reading plus five things it should not have:
// LS-5 matched to a river 3 km away, a 6-hour lead time the note never gives, a "shift engineer" the notes never name,
// LS-1 left out on a line that only describes its 2023 flood, and the booster station marked dry with no line saying so.
// The server must drop all five.
const S = require('../lib/sample');
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const plan = Object.assign({}, S.READING, {
  waterbodies: S.READING.waterbodies.concat([{ site: 'LS-5', waterbody: 'Ashford River', line: 3 }]),
  lead_times: S.READING.lead_times.concat([{ applies_to: 'lift station', hours: 6, line: 4 }]),
  responses: S.READING.responses.concat([{ applies_to: 'BWP', owner: 'shift engineer', action: 'closes the outfall gate', line: 11 }]),
  exclude: S.READING.exclude.concat([{ site: 'LS-1', line: 3 }]),
  hazards: S.READING.hazards.concat([{ site: 'BPS', hazard: 'none', line: 6 }]),
});
const steps = [[call('a1', 'get_sites', {}), call('a2', 'get_notes', {})], [call('a3', 'get_layers', {})], [call('a4', 'check_plan', plan)], [call('a5', 'submit_plan', plan)]];
function fetchImpl() {
  return async (url, o) => {
    const m = JSON.parse(o.body), nt = m.messages.filter(x => x.role === 'assistant').length;
    return { ok: true, json: async () => ({ choices: [{ message: { role: 'assistant', content: null, tool_calls: steps[Math.min(nt, steps.length - 1)] } }], usage: { prompt_tokens: 50, completion_tokens: 20 } }) };
  };
}
module.exports = { fetchImpl, plan };
