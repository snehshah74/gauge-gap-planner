# Gauge gap planner

A site assessment agent for a company that sells water monitoring as a service. It does the step before any sensor goes in: take a prospect's list of sites and the kickoff call notes, and work out which sites public gauges already warn for, which ones nobody is watching, where the first few sensors should go, and who acts when an alert fires.

The usual shortcut is a nearest-gauge check: if a public gauge is within 10 km, call the site covered. That is wrong in both directions. A gauge downstream reports after the water has passed. A gauge on the river says nothing about the creek that actually floods the site. A gauge 4 km upstream may give one hour of notice when the crew needs two. And a gauge 13 km upstream on the right river can already give enough warning, so the prospect does not need to spend a sensor there.

You give it:

- **The prospect's sites:** site_id, lat, lon, and if known a name, type, criticality (1 to 5) and a note about water.
- **The kickoff notes:** one line each, as taken on the call.
- **Public layers:** channels (with which one joins which), stream and tide gauges with their status, and bridges that can carry a sensor.

You get back:

- **Coverage per site, now and after the plan:** covered, short warning, partial (a tributary joins with no gauge), on-site only, gap, local drainage, or dry, with the warning time in hours and the reason.
- **Where the first sensors go:** code tries every bridge on a channel and every site roof, picks the one that adds the most covered sites weighted by criticality, then the next, up to the budget in the notes.
- **When an alert fires:** the role and action the notes give for each site, and the sites that would get alerts with no one named to act.
- **Questions for the prospect,** **what the notes changed** (each tied to its line), **what the agent could not back up,** and downloads: the site table, the sensor plan and a short plan in Markdown to send.

## The demo

The sample is made up: a small water and sewer utility with 11 sites on an invented river, bay and three creeks. The coordinates do not match any real river and the gauge ids start with DEMO-. Files are in `demo/` and the page loads them by default.

**A nearest-gauge check says 8 of 10 sites are covered. Checked, 3 of the 9 that face water are. Three sensors on bridges, the budget in the notes, bring it to 7.**

- LS-1 sits 130 m from the river and 200 m from Mill Creek. Matched to the nearest water, it looks covered with 6.9 hours of warning. The notes say it flooded in 2023 when Mill Creek backed up while the river gauge never reached flood stage. The agent cites that line, and LS-1 becomes a gap: the only Mill Creek gauge was retired in 2019.
- LS-2 has a gauge 1 km away, but it is downstream. The gauge upstream on the river sees the river, not Mill Creek, which joins in between. One sensor on the Route 9 bridge over Mill Creek covers both LS-1 (3.2 h) and LS-2 (3.8 h).
- The North Water Plant has no gauge within 10 km, so the simple check calls it a gap. A gauge 13 km upstream on the same river already gives 3.2 hours, against the 3 hours the operators need, so it does not get one of the first sensors. The margin is flagged as thin.
- The Kent Road booster station is covered because the gauge far upstream is backed by a gauge on Cedar Run, the tributary that joins in between.
- Dry Fork Lift Station gets 1.5 hours even with a sensor at the top bridge, short of the 2 hours the crew needs. That becomes a question, not a promise.
- The Elm Street yard floods from storm drains, so no stream sensor helps; the plan says so and asks whether a rainfall alert would serve better.
- The notes name who acts at the lift stations and the water plant. Nobody is named for the wastewater plant or the booster station, so those two would get alerts no one acts on.

## How the agent works

Code computes every number. The model does the reading:

1. `get_sites`, `get_notes` and `get_layers` show each site with every channel or coast within 1.5 km, the numbered note lines, and the channels and gauges.
2. The agent reads which water each site really floods from, which sites flood from local drainage, the lead time each type of site needs, the sensor budget, sites to leave out, and who acts on an alert.
3. `check_plan` runs the whole assessment on its draft and says what was rejected. The agent fixes it and calls `submit_plan`.

The server rebuilds the result from the submission. A water pick has to be within reach of the site, and either the nearest, named in the site's own note, or named together with the site on the cited line. A lead time or budget has to be written in the line it cites. A role has to appear in its line, and a line that says nobody is named cannot supply one. A leave-out needs a line that names the site and says to leave it out. The model cannot change a distance, a warning time, a coverage call or a sensor pick.

Warning time is channel distance from the gauge or sensor down to the site, divided by an assumed flood-wave speed of 4 km/h. A gauge only counts if every tributary joining between it and the site is also watched; the warning is then the shortest of those paths.

## Try it

```
npm test        # 28 tests, no model needed
npm start       # http://localhost:3000
```

With no model key the page still works: the sample shows a stored reading of its notes, and other input gets keyword rules only (lead times and the sensor budget; every site matched to its nearest water).

## Deploy on Cloudflare

```
npm run build
npx wrangler secret put GEMINI_API_KEY     # or GROQ_API_KEY; both have free tiers
npx wrangler secret put ACCESS_CODE        # optional, gates agent runs
npx wrangler deploy
```

Optional: `LLM_PROVIDER` and `LLM_MODEL` to pick a model, `ALLOWED_ORIGIN`, `RUNS_PER_HOUR` (default 12 per address). Keys live only in Cloudflare secrets or a local `.env`, never in the repo.

To host the page on GitHub Pages instead, serve `docs/` and set `apiBase` in `docs/config.js` to the Worker's address.

## Limits

- The demo layers are made up. For a real prospect, channels would come from a national hydrography dataset, gauges from the public stream and tide gauge networks, and mount points from a bridge inventory; this repo reads them as CSV and does not fetch them.
- The 4 km/h flood-wave speed is one assumption for every channel. Real travel times vary with slope and flow; a season of readings should replace it.
- "Within reach" is 1.5 km and the simple check uses 10 km; both are settings at the top of `lib/domain.js`.
- Tidal coverage is a tide station on the same water within 15 km. Tides are predicted, but a storm surge can run higher than forecast.
- It does not translate a water level at a bridge into a water level at a site; alert levels still have to be set with the prospect's operators.
