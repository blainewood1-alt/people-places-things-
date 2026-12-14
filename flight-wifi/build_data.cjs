// Builds page-data.json for index.html: projects the FlightAware track, test positions and US state outlines.
// Run: NODE_PATH=<dir with us-atlas, topojson-client, d3-geo> node build_data.cjs
const fs = require('fs'), path = require('path');
const topo = require('topojson-client'), d3 = require('d3-geo');
const here = __dirname;
const log = JSON.parse(fs.readFileSync(path.join(here, 'dl843-2026-12-13.json')));
const track = JSON.parse(fs.readFileSync(path.join(here, 'track.json')));
const us = require('us-atlas/states-10m.json');
const states = topo.feature(us, us.objects.states).features.filter(f => !['02','15','72','78','60','66','69'].includes(f.id));
const ATL = [-84.4277, 33.6407], SAN = [-117.1897, 32.7336];
const W = 1200, H = 560;
const pts = track.map(p => p.coord).concat([ATL, SAN]);
const proj = d3.geoConicEqualArea().parallels([29.5, 45.5]).rotate([100, 0])
  .fitExtent([[60, 70], [W - 60, H - 70]], { type: 'MultiPoint', coordinates: pts });
const gp = d3.geoPath(proj);
const r = v => Math.round(v * 10) / 10;
const xy = c => proj(c).map(r);
const P = {
  1: 'At the gate area in Atlanta, taxiing', 2: 'Climbing out of Atlanta', 3: 'Over northern Alabama',
  4: 'Over northeast Mississippi, near Tupelo', 5: 'Over eastern Arkansas, past Memphis',
  6: 'Over north-central Arkansas, the Ozarks', 7: 'Over northeast Oklahoma, near Grand Lake',
  8: 'Over north-central Oklahoma, near Ponca City', 9: 'Over northwest Oklahoma, near Woodward',
  10: 'At the Kansas–Oklahoma line, near Liberal', 11: 'Where Colorado, Oklahoma and New Mexico meet',
  12: 'Over northern New Mexico, near Abiquiu', 13: 'Over northwest New Mexico, near Crownpoint',
  14: 'Over northeast Arizona, near Winslow', 15: 'Over central Arizona, near Prescott',
  16: 'Starting the descent, near Joshua Tree', 17: 'On the ground in San Diego'
};
const ts = iso => Date.parse(iso) / 1000;
const sat = log.satellite_timeline;
const at = sec => { // interpolate a track position at a time
  let k = track.findIndex(p => p.timestamp >= sec);
  if (k <= 0) k = Math.max(1, k < 0 ? track.length - 1 : 1);
  const a = track[k - 1], b = track[k], f = Math.max(0, Math.min(1, (sec - a.timestamp) / ((b.timestamp - a.timestamp) || 1)));
  return xy([a.coord[0] + (b.coord[0] - a.coord[0]) * f, a.coord[1] + (b.coord[1] - a.coord[1]) * f]);
};
const satOf = iso => { const s = ts(iso); const g = sat.segments.find(g => s >= ts(g.start_utc) && s < ts(g.end_utc)); const near = sat.handovers.filter(h => h.kind === 'satellite').some(h => Math.abs(ts(h.utc) - s) <= 180); return g ? { sat: g.sat, name: g.name, near } : null; };
const out = {
  flight: { ident: log.flight, date: log.date, route: log.route, aircraft: log.flightaware.aircraft,
    filed_altitude_ft: log.flightaware.filed_altitude_ft, times_utc: log.flightaware.times_utc },
  view: [W, H],
  states: states.map(f => gp(f)).filter(Boolean).map(d => d.replace(/(\d+\.\d)\d+/g, '$1')),
  airports: [{ code: 'ATL', name: 'Atlanta', xy: xy(ATL) }, { code: 'SAN', name: 'San Diego', xy: xy(SAN) }],
  track: track.map(p => [...xy(p.coord), p.alt * 100, p.gs, p.timestamp]),
  sats: { source: sat.source, segments: sat.segments.map(g => ({ sat: g.sat, name: g.name, start: ts(g.start_utc), end: ts(g.end_utc) })),
    handovers: sat.handovers.map(h => ({ ...h, t: ts(h.utc), xy: at(ts(h.utc)) })) },
  observations: log.observations, policy: log.experience_policy,
  tests: log.tests.map(t => ({
    n: t.n, time: t.time_local, utc: t.time_utc, down: t.download_mbps, up: t.upload_mbps,
    ping: t.ping_ms, jitter: t.jitter_ms, server: t.server, id: t.speedtest_id, phase: t.phase,
    place: P[t.n] || '', note: t.experience_note, rating: t.experience_rating, source: t.experience_source,
    shot: 'thumbs/' + path.basename(t.screenshot).replace('.png', '.jpg'),
    pos: t.position || null, sat: satOf(t.time_utc), xy: t.position ? xy([t.position.lon, t.position.lat]) : null,
    media: (t.media || []).map(m => ({ src: m.src, poster: m.poster, at: m.recorded_local, dur: m.duration_s, how: m.method || '', caption: m.caption }))
  }))
};
fs.writeFileSync(path.join(here, 'page-data.json'), JSON.stringify(out));
console.log('states', out.states.length, 'track', out.track.length, 'tests', out.tests.length, 'bytes', fs.statSync(path.join(here, 'page-data.json')).size);
