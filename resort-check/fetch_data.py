"""python3 fetch_data.py resorts/<name>.json – downloads the runs, lifts and restaurants of a resort (needs internet)."""
import os, sys, subprocess
if os.name == 'nt' and not sys.flags.utf8_mode: sys.exit(subprocess.call([sys.executable, '-X', 'utf8'] + sys.argv))   # Windows: read and write UTF-8
import json, os, sys, time, datetime, urllib.parse, urllib.request
p = sys.argv[1]; c = json.load(open(p)); b = ','.join(str(c['bbox'][k]) for k in 'swne')
A = '"amenity"~"^(restaurant|cafe|bar|pub|fast_food)$"'
Q = f'''[out:json][timeout:180];rel["piste:type"]({b})->.pr;(way["piste:type"]({b});way(r.pr);
way["aerialway"~"^(cable_car|gondola|mixed_lift|chair_lift|drag_lift|t-bar|j-bar|platter|rope_tow|magic_carpet|zip_line)$"]({b});
way["railway"="funicular"]({b});node[{A}]({b});way[{A}]({b});node["aerialway"="station"]({b}););out tags geom;.pr out body;'''
for u in ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'] * 3:
    try:
        r = urllib.request.Request(u, urllib.parse.urlencode({'data': Q}).encode(), {'User-Agent': 'resort-check/1.0'})
        d = json.load(urllib.request.urlopen(r, timeout=240)); assert d['elements'], 'empty'; break
    except Exception as e: print(u, e); time.sleep(20)
else: sys.exit('all servers failed')
d['fetched'] = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
out = os.path.join(os.path.dirname(os.path.abspath(p)), c['data']); json.dump(d, open(out, 'w'), ensure_ascii=False, separators=(',', ':')); print(len(d['elements']), 'elements →', out)
