'use strict';
// Made-up demo data: one small water and sewer utility and the public layers around it. The river, bay, gauges, bridges
// and sites are invented and the coordinates do not match any real river. Gauge ids start with DEMO- for that reason.
// READING is a stored agent reading of NOTES, used when no model key is set.
const SITES = "site_id,name,type,lat,lon,criticality,water_note\nLS-1,Mill Creek Lift Station,lift station,44.71079,-67.40063,5,Floods from the creek behind it\nLS-2,Riverside Lift Station,lift station,44.69009,-67.40023,4,On the river bank downtown\nLS-3,Cedar Run Lift Station,lift station,44.91262,-67.42422,3,Low spot near the run\nLS-4,Dry Fork Lift Station,lift station,44.79403,-67.21688,3,Next to Dry Fork\nLS-5,Oakdale Lift Station,lift station,44.93401,-67.50736,3,Water came up to the door in 2021\nBWP,Bayside Wastewater Plant,wastewater plant,44.60317,-67.37477,5,Outfall to the bay; high tides reach the lower lot\nNWP,North Water Plant,water plant,45.00587,-67.39803,5,River intake\nBPS,Kent Road Booster Station,booster station,44.83437,-67.39556,2,River side of Kent Rd\nYARD,Elm Street Public Works Yard,yard,44.68501,-67.37981,2,Ponding in the lot after heavy rain\nTANK,South Hill Tank,tank,44.63798,-67.35584,1,On the hill\nQRY,Old Quarry Road Storage Yard,yard,44.94382,-67.55599,1,Pipe and parts storage\n";
const GAUGES = "gauge_id,agency,name,waterbody,lat,lon,status,flood_stage_ft\nDEMO-G1,USGS,Ashford River at Hollis,Ashford River,45.1231,-67.40051,active,14\nDEMO-G2,USGS,Ashford River near Kent,Ashford River,44.87052,-67.39778,active,12\nDEMO-G3,USGS,Ashford River at Ashford,Ashford River,44.68101,-67.40098,active,11\nDEMO-G4,USGS,Mill Creek at Hayes Street,Mill Creek,44.72447,-67.34376,retired 2019,7\nDEMO-G5,USGS,Cedar Run near Oakdale,Cedar Run,44.9244,-67.47193,active,8\nDEMO-T1,NOAA,Ashford Bay tide station,Ashford Bay,44.60045,-67.43785,active,\n";
const BRIDGES = "bridge_id,road,crosses,lat,lon\nBR-114,Route 9,MILL CR,44.75658,-67.25332\nBR-121,Hayes St,MILL CR,44.72908,-67.33005\nBR-207,Ridge Rd,CEDAR RUN,44.95726,-67.60826\nBR-209,Oakdale Rd,CEDAR RUN,44.93753,-67.52567\nBR-310,Dry Fork Rd,DRY FK,44.8471,-67.20111\nBR-312,Pine Hill Rd,DRY FK,44.81625,-67.21094\nBR-020,Main St,ASHFORD R,44.69909,-67.40186\nBR-041,Kent Rd,ASHFORD R,44.84347,-67.39489\nBR-055,Route 4,ASHFORD R,45.05094,-67.40235\n";
const STREAMS = "waterbody,kind,joins,lat,lon\nAshford Bay,tidal,,44.60271,-67.57663\nAshford Bay,tidal,,44.59638,-67.51355\nAshford Bay,tidal,,44.60181,-67.45047\nAshford Bay,tidal,,44.6,-67.4\nAshford Bay,tidal,,44.59729,-67.36215\nAshford Bay,tidal,,44.60181,-67.3243\nAshford River,stream,Ashford Bay,44.6,-67.4\nAshford River,stream,Ashford Bay,44.63618,-67.39495\nAshford River,stream,Ashford Bay,44.67235,-67.4\nAshford River,stream,Ashford Bay,44.70853,-67.40252\nAshford River,stream,Ashford Bay,44.76279,-67.39622\nAshford River,stream,Ashford Bay,44.81706,-67.39243\nAshford River,stream,Ashford Bay,44.87132,-67.39748\nAshford River,stream,Ashford Bay,44.9075,-67.4\nAshford River,stream,Ashford Bay,44.96176,-67.39369\nAshford River,stream,Ashford Bay,45.01603,-67.39748\nAshford River,stream,Ashford Bay,45.07029,-67.40505\nAshford River,stream,Ashford Bay,45.12455,-67.4\nAshford River,stream,Ashford Bay,45.17882,-67.39622\nMill Creek,stream,Ashford River,44.70853,-67.40252\nMill Creek,stream,Ashford River,44.71395,-67.37477\nMill Creek,stream,Ashford River,44.72209,-67.34953\nMill Creek,stream,Ashford River,44.73114,-67.3243\nMill Creek,stream,Ashford River,44.74018,-67.29907\nMill Creek,stream,Ashford River,44.74923,-67.27384\nMill Creek,stream,Ashford River,44.75827,-67.2486\nMill Creek,stream,Ashford River,44.76731,-67.22337\nMill Creek,stream,Ashford River,44.77636,-67.19814\nMill Creek,stream,Ashford River,44.7854,-67.17291\nMill Creek,stream,Ashford River,44.79445,-67.14767\nMill Creek,stream,Ashford River,44.80349,-67.12244\nDry Fork,stream,Mill Creek,44.76731,-67.22337\nDry Fork,stream,Mill Creek,44.78992,-67.21706\nDry Fork,stream,Mill Creek,44.81706,-67.21076\nDry Fork,stream,Mill Creek,44.83515,-67.20445\nDry Fork,stream,Mill Creek,44.85776,-67.19814\nCedar Run,stream,Ashford River,44.9075,-67.4\nCedar Run,stream,Ashford River,44.91654,-67.43785\nCedar Run,stream,Ashford River,44.92559,-67.4757\nCedar Run,stream,Ashford River,44.93463,-67.51355\nCedar Run,stream,Ashford River,44.94367,-67.5514\nCedar Run,stream,Ashford River,44.95272,-67.58924\nCedar Run,stream,Ashford River,44.96176,-67.62709\nCedar Run,stream,Ashford River,44.97081,-67.65233\n";
const NOTES = "Kickoff call with the utility's operations manager, Dec 9, 2026.\nCouncil approved money for three sensors in the first phase, with more next year if the pilot works.\nLS-1 flooded in May 2023 when Mill Creek backed up into the wet well, even though the downtown river gauge never reached flood stage.\nPump crews need about 2 hours to reach a lift station and set a bypass pump.\nAt the North Water Plant, operators need 3 hours to close the river intake and switch to the reservoir.\nFor the other plants and stations, an hour of notice is enough to get someone on site.\nThe Old Quarry Road storage yard is being sold in March, so leave it out.\nThe Elm Street yard floods from the storm drains in heavy rain; it is nowhere near the river.\nOn a lift station alert, the on-call supervisor dispatches the pump crew.\nOn a water plant alert, the plant operator on shift closes the intake.\nNobody has said yet who acts on alerts at the Bayside plant.\nToday someone checks the public gauge website by hand, mostly after a storm has already started.\n";
const READING = {
 "waterbodies": [
  {
   "site": "LS-1",
   "waterbody": "Mill Creek",
   "line": 3
  }
 ],
 "hazards": [
  {
   "site": "YARD",
   "hazard": "local",
   "line": 8
  }
 ],
 "lead_times": [
  {
   "applies_to": "lift station",
   "hours": 2,
   "line": 4
  },
  {
   "applies_to": "NWP",
   "hours": 3,
   "line": 5
  },
  {
   "applies_to": "other",
   "hours": 1,
   "line": 6
  }
 ],
 "budget": {
  "sensors": 3,
  "line": 2
 },
 "exclude": [
  {
   "site": "QRY",
   "line": 7
  }
 ],
 "responses": [
  {
   "applies_to": "lift station",
   "owner": "on-call supervisor",
   "action": "dispatches the pump crew",
   "line": 9
  },
  {
   "applies_to": "water plant",
   "owner": "plant operator",
   "action": "closes the intake",
   "line": 10
  }
 ],
 "questions": [
  {
   "question": "Who should get the alert at the Bayside Wastewater Plant, and what do they do when it fires?",
   "line": 11
  }
 ],
 "assumptions": [
  {
   "text": "Read \"the other plants and stations\" as every site without its own lead time, so the booster station needs one hour.",
   "line": 6
  }
 ],
 "summary": "LS-1 sits on Mill Creek, not the river, so the gauges the utility watches today never see the water that flooded it."
};
module.exports = { SITES, GAUGES, BRIDGES, STREAMS, NOTES, READING };
