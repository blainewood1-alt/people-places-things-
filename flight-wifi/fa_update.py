"""Pull DL843 data from FlightAware page (path to saved HTML as argv[1]) and update the log:
saves the track, flight times, and each test's nearest track position."""
import json, re, sys, datetime as dt
html = open(sys.argv[1]).read()
f = list(json.loads(re.search(r'trackpollBootstrap = (\{.*?\});\s*</script>', html, re.S).group(1))['flights'].values())[0]
here = __file__.rsplit('/', 1)[0]
logp = f'{here}/dl843-2026-12-13.json'
log = json.load(open(logp))
track = f.get('track') or []
if len(track) >= len(json.load(open(f'{here}/track.json')) if __import__('os').path.exists(f'{here}/track.json') else []):
    json.dump(track, open(f'{here}/track.json', 'w'))
else:
    track = json.load(open(f'{here}/track.json'))
iso = lambda b: dt.datetime.fromtimestamp(b, dt.UTC).strftime('%Y-%m-%dT%H:%M:%SZ') if b else None
log['flightaware']['times_utc'] = {k: {a: iso(b) for a, b in f.get(k, {}).items()} for k in
    ['gateDepartureTimes', 'takeoffTimes', 'landingTimes', 'gateArrivalTimes']}
ET = dt.timezone(dt.timedelta(hours=-5))
for t in log['tests']:
    h, m = map(int, t['time_local'].split(':'))
    ts = dt.datetime(2026, 12, 13, h, m, tzinfo=ET).timestamp()
    t['time_utc'] = iso(ts)
    tko = (f.get('takeoffTimes') or {}).get('actual')
    if tko and ts < tko:
        t['position'] = {'lon': -84.4277, 'lat': 33.6407, 'alt_ft': 0, 'groundspeed_kt': 0, 'note': 'on the ground at ATL'}
    elif track:
        p = min(track, key=lambda p: abs(p['timestamp'] - ts))
        if abs(p['timestamp'] - ts) < 180:
            t['position'] = {'lon': p['coord'][0], 'lat': p['coord'][1], 'alt_ft': (p['alt'] or 0) * 100,
                             'groundspeed_kt': p['gs'], 'track_time_utc': iso(p['timestamp'])}
json.dump(log, open(logp, 'w'), indent=2)
for t in log['tests']: print(t['n'], t['time_local'], t.get('position'))
print('track points', len(track), 'last', track[-1] if track else None)
