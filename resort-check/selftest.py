"""python3 selftest.py [app folder] – breaks things on purpose and makes sure the check notices. Run it after every change to the checks."""
import os, sys, subprocess
if os.name == 'nt' and not sys.flags.utf8_mode: sys.exit(subprocess.call([sys.executable, '-X', 'utf8'] + sys.argv))   # Windows: read and write UTF-8
import json, os, re, shutil, subprocess, sys, tempfile
H = os.path.dirname(os.path.abspath(__file__)); R = H + ('/..' if os.path.exists(H + '/../app.js') else '/../app'); APP = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else R); W = tempfile.mkdtemp(); C = json.load(open(H + '/resorts/4vallees.json'))
osm = lambda: json.load(open(R + '/osm.json')); C['status'] = R + '/status/status.json'; bad = 0
def run(name, expect, data=None, app=None, cfg=None, env=None):
    global bad; d = f'{W}/{re.sub("[^a-z]", "", name)}'; os.makedirs(d + '/r'); c = dict(C, **(cfg or {})); o = osm(); o = data(o) or o if data else o; json.dump(o, open(d + '/osm.json', 'w')); c['data'] = d + '/osm.json'; json.dump(c, open(d + '/r/x.json', 'w')); a = APP
    if app: a = d + '/app'; shutil.copytree(APP, a, ignore=shutil.ignore_patterns('.git*', 'resort-check')); s = open(a + '/app.js').read(); t = app(s); assert s != t, name + ': nothing was changed'; open(a + '/app.js', 'w').write(t)
    subprocess.run([sys.executable, H + '/check.py', d + '/r/x.json', '--app', a, '--report', d, '--only-routes'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=dict(os.environ, **(env or {})))
    f = {r['id'] for r in json.load(open(f'{d}/{c["id"]}.json'))['results'] if r['ok'] is False}; ok = expect <= f if expect else not f; bad += not ok; print('OK ' if ok else 'MISSED', name, '→', ', '.join(sorted(f)) or 'nothing failed', flush=True)
ways = lambda o, k: [e for e in o['elements'] if e['type'] == 'way' and k(e.get('tags', {}))]
def nocolour(o):
    for e in ways(o, lambda t: t.get('piste:type') == 'downhill')[::5]: e['tags'].pop('piste:difficulty', None)
def nolift(o): o['elements'] = [e for e in o['elements'] if e.get('tags', {}).get('aerialway') not in ('gondola', 'cable_car', 'mixed_lift')]
def old(o): o['fetched'] = '2025-01-01T00:00:00Z'
run('untouched', set())
run('runs without a colour', {'data.difficulty'}, data=nocolour)
run('old data', {'data.fresh'}, data=old)
run('main lifts missing', {'route.places', 'reach.lifts', 'status.lifts'}, data=nolift)
run('closed lifts ignored', {'route.closed'}, app=lambda s: s.replace('if (e.fid && isClosed(e.fid)) return Infinity;', ''))
run('lift bends lost', {'route.online'}, app=lambda s: s.replace('pts = [...(e.mid || []), G.nodes[b]]', 'pts = [G.nodes[b]]'))
run('run level ignored', {'route.level'}, app=lambda s: s.replace('if (e.diff && !NAV_LEVELS[navLevel].includes(e.diff)) return Infinity;', ''))
run('wrong heights', {'reach.lifts'}, env={'RC_TEST_HEIGHTS': '1'})
run('lift direction ignored', {'height.lifts'}, env={'RC_TEST_HEIGHTS': '1'}, app=lambda s: s.replace('eb < ea - 10 ? f.coords.slice().reverse() : f.coords', 'false ? 0 : f.coords'))
run('view dives into the mountain', {'view.camera'}, env={'RC_TEST_HEIGHTS': '1'}, app=lambda s: s.replace('map.transformCameraUpdate = t => {', 'map.transformCameraUpdate = t => { return {};'))
run('Hebrew intact', set(), env={'RC_TEST_HEBREW': '1'})
run('Hebrew missing in one place', {'screen.hebrew'}, env={'RC_TEST_HEBREW': '1'}, app=lambda s: s.replace("openSheet('Settings'", "openSheet('Preferences'"))
run('SOS closes the tour', set(), env={'RC_TEST_SOS': '1'})
run('tour hides an SOS', {'sos.over-tour'}, env={'RC_TEST_SOS': '1'}, app=lambda s: s.replace('if (tourAt >= 0) tourEnd();', ''))
run('going to a place', set(), env={'RC_TEST_PLACES': '1'})
run('map runs back to me, tilted, lines on icons, one voice', {'view.places', 'screen.icons-on-top', 'voice.languages', 'voice.sides', 'view.zoom-out', 'data.bars', 'view.start'}, env={'RC_TEST_PLACES': '1'}, app=lambda s: s.replace('return rel > 25 && rel < 155', 'return rel < -25 && rel > -155 ? \' on your right\' : rel > 25 && rel < 155').replace('if (!keep) lookAway();', '').replace('pitch: 0, essential: true', 'pitch: 58, essential: true').replace('const underIcons = () =>', 'const underIcons = () => undefined &&').replace("return [['he-IL', s.normalize", "return [['en-GB', s], ['he-IL', s.normalize").replace("source: 'demLow'", "source: 'demShade'").replace("source: 'demFar'", "source: 'demShade'").replace("? null : known", "? {} : known").replace("byHand && map.getPitch() > 10", "false"))
run('new marks', set(), env={'RC_TEST_MARKS': '1'})
run('marks broken', {'map.closed-sign', 'route.ends', 'data.toilets', 'group.hazards'}, env={'RC_TEST_MARKS': '1'}, app=lambda s: s.replace('addClosedLayer(); applyLayerPrefs()', 'applyLayerPrefs()').replace("(end === 'top') === firstIsTop ? a : b", 'a').replace("7.23359, 46.09352, 'Médran'", "7.33359, 46.03352, 'Médran'").replace('if (m.by !== id || m.epoch !== K.epoch || !Array.isArray(m.list)) return;', ''))
P = [['Haute-Nendaz', 'Village · gondola', 7.2912, 46.1798, 15, 'x'], ['Siviez', 'Base', 7.3158, 46.1353, 15, 'x']]
run('jump on landing', {'view.landing'}, env={'RC_TEST_HEIGHTS': '1'}, app=lambda s: s.replace('if (flight && flight.to != null', 'if (false && flight'))
run('another resort', {'own.leftovers'}, cfg=dict(id='other', name='Other', app='patched', bbox=dict(s=46.02, w=7.14, n=46.245, e=7.47), start=dict(center=[7.29, 46.128], zoom=11.45, pitch=56, bearing=-12), places=P, exclude=[], offpiste_from=1800))
shutil.rmtree(W); print('ALL CAUGHT' if not bad else f'{bad} NOT CAUGHT'); sys.exit(bad)
