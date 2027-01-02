#!/usr/bin/env python3
"""Automatic resort check.   python3 check.py resorts/<name>.json [--app ../4v] [--report DIR]

A resort may enter the app only if the verdict is PASS. "Not checked" is never counted as passed.
RULE: every new feature or new kind of test in the app also gets a check here (see README.md).
"""
import os, sys, subprocess
if os.name == 'nt' and not sys.flags.utf8_mode: sys.exit(subprocess.call([sys.executable, '-X', 'utf8'] + sys.argv))   # Windows: read and write UTF-8
import argparse, asyncio, collections, datetime, functools, http.server, json, math, os, random, re, shutil, sys, tempfile, threading
HERE = os.path.dirname(os.path.abspath(__file__))
REVIEWED_APP = 96      # the app version for which this list of checks was last completed – raise it only after adding what is new
DEFAULT = dict(max_age_days=45, min_runs=10, min_lifts=3, no_difficulty=0.03, no_name=0.35, lifts_matched=0.9, runs_matched=0.85, run_unreachable=0.03, resto_unreachable=0.05, taps=1.0, search=1.0, sos_m=5)
DIST = lambda a, b: math.hypot((a[0]-b[0])*math.cos(math.radians(a[1]))*111319.5, (a[1]-b[1])*111319.5)
RES = []
def rec(cid, title, ok, detail='', items=()):   # ok: True / False / None = could not be checked
    RES.append(dict(id=cid, title=title, ok=ok, detail=detail, items=list(items)))
    print({True: 'PASS', False: 'FAIL', None: '----'}[ok], cid.ljust(18), title, '·', detail, flush=True)
    for x in list(items)[:8]: print('       ', x)
def lst(cid, title, items, allowed=0, of=None, cfg=None):
    acc = (cfg or {}).get('accepted', {}).get(cid, {}); new = [x for x in items if not any(k in x for k in acc)]
    rec(cid, title, len(new) <= allowed, f'{len(new)} found' + (f' of {of}' if of is not None else '') + (f', {len(items)-len(new)} accepted with a reason' if len(new) != len(items) else ''), new)

# ---------- 1. the map data ----------
def data_checks(cfg, L, els):
    T = lambda e: e.get('tags', {}); runs = [e for e in els if e['type'] == 'way' and T(e).get('piste:type') == 'downhill']; lifts = [e for e in els if e['type'] == 'way' and T(e).get('aerialway') not in (None, 'zip_line', 'station')]
    rec('data.enough', 'Enough runs and lifts', len(runs) >= L['min_runs'] and len(lifts) >= L['min_lifts'], f'{len(runs)} run pieces, {len(lifts)} lifts')
    f = cfg['_osm'].get('fetched'); age = (datetime.datetime.now(datetime.timezone.utc) - datetime.datetime.fromisoformat(f.replace('Z', '+00:00'))).days if f else None
    rec('data.fresh', 'Map data is recent', age is not None and age <= L['max_age_days'], f'{age} days old' if age is not None else 'no date')
    rel = {m['ref'] for e in els if e['type'] == 'relation' and T(e).get('piste:difficulty') for m in e.get('members', [])}
    nd = [f"{T(e).get('piste:name') or T(e).get('name') or 'unnamed'} [w{e['id']}]" for e in runs if not T(e).get('piste:difficulty') and e['id'] not in rel]
    lst('data.difficulty', 'Every run has a colour', nd, int(len(runs)*L['no_difficulty']), len(runs), cfg)
    nn = [e for e in runs if not (T(e).get('piste:name') or T(e).get('name') or T(e).get('piste:ref') or T(e).get('ref'))]
    rel2 = {m['ref'] for e in els if e['type'] == 'relation' and (T(e).get('piste:name') or T(e).get('name')) for m in e.get('members', [])}; nn = [e for e in nn if e['id'] not in rel2]
    rec('data.names', 'Runs have names or numbers', len(nn) <= len(runs)*L['no_name'], f'{len(nn)} of {len(runs)} pieces without')
    dup = [k for k, n in collections.Counter((e['type'], e['id']) for e in els).items() if n > 1]; lst('data.duplicates', 'Nothing appears twice', [str(d) for d in dup], 0, None, cfg)
    broken = [f"w{e['id']}" for e in runs + lifts if len([p for p in e.get('geometry', []) if p]) < 2]; lst('data.shape', 'Every line can be drawn', broken, 0, None, cfg)
    if cfg.get('bbox'):
        b = cfg['bbox']; cut = [f"{T(e).get('name') or T(e).get('piste:name') or ''} [w{e['id']}]" for e in runs + lifts if any(not (b['s'] < p['lat'] < b['n'] and b['w'] < p['lon'] < b['e']) for p in e.get('geometry', []) if p)]
        lst('data.edge', 'No run or lift is cut by the edge of the area', cut, 0, None, cfg)

# ---------- a private copy of the app with this resort inside ----------
def make_site(cfg, app):
    d = tempfile.mkdtemp(prefix='resort-'); shutil.copytree(app, d, dirs_exist_ok=True, ignore=shutil.ignore_patterns('.git*', 'resort-check')); s = open(d + '/app.js', encoding='utf-8').read()
    def one(pat, new):
        nonlocal s; s, n = re.subn(pat, lambda m: new, s, count=1, flags=re.S)
        if n != 1: sys.exit('The app changed: cannot find ' + pat + ' – update make_site()')
    j = lambda x: json.dumps(x, ensure_ascii=False)
    if cfg['app'] == 'patched':
        one(r"const BBOX = \{.*?\};", f"const BBOX = {j(cfg['bbox'])};"); one(r"const START = \{.*?\};", f"const START = {j(cfg['start'])};")
        one(r"const PLACES = \[.*?\n\];", f"const PLACES = {j(cfg['places'])};"); one(r"const EXCLUDE = \[.*?\]\];", f"const EXCLUDE = {j(cfg.get('exclude', []))};"); one(r"const OFFPISTE_FROM = \d+;", f"const OFFPISTE_FROM = {int(cfg['offpiste_from'])};")
    open(d + '/app.js', 'w', encoding='utf-8').write(s); json.dump(cfg['_osm'], open(d + '/osm.json', 'w'))
    os.makedirs(d + '/status', exist_ok=True); p = d + '/status/status.json'
    if os.path.exists(p): os.remove(p)
    if cfg['_status']: json.dump(dict(cfg['_status'], fetched=datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')), open(p, 'w'))
    return d

# ---------- 2. routes, 3. the screen ----------
async def app_checks(cfg, L, site):
    part = cfg.get('_part', 0)   # 0 = everything
    from playwright.async_api import async_playwright
    class Q(http.server.SimpleHTTPRequestHandler):
        def __init__(s, *a, **k): super().__init__(*a, directory=site, **k)
        def log_message(s, *a): pass
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Q); threading.Thread(target=srv.serve_forever, daemon=True).start(); url = f'http://localhost:{srv.server_port}/'
    chrome = next((p for p in ('/usr/bin/google-chrome', '/usr/bin/chromium') if os.path.exists(p)), None); errs = []
    async with async_playwright() as pw:
        b = await pw.chromium.launch(executable_path=chrome, args=['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        async def slope(r):   # an invented mountainside that has steep ridges and rises to the south
            import io; from PIL import Image; z, _, y = [int(v) for v in r.request.url.split('.png')[0].split('/')[-3:]]; im = Image.new('RGB', (256, 256))
            for j in range(256):
                t = (y * 256 + j) * 2 ** (13 - z); for_h = int(32768 + 1000 + t % 60000 / 4 % 8000 + 1300 * abs(t % 260 / 130 - 1)); im.paste((for_h >> 8, for_h & 255, 0), (0, j, 256, j + 1))
            o = io.BytesIO(); im.save(o, 'PNG'); await r.fulfill(body=o.getvalue(), content_type='image/png', headers={'access-control-allow-origin': '*'})
        async def page(h=844, geo=None, lang='en'):
            c = await b.new_context(viewport={'width': 390, 'height': h}, has_touch=True, is_mobile=True, service_workers='block', **({'geolocation': geo, 'permissions': ['geolocation']} if geo else {}))
            c.set_default_timeout(120000)   # a computer without a graphics chip draws so slowly that a tap can take over 30 seconds
            await c.add_init_script("localStorage.setItem('fv4_welcomed2','true');localStorage.setItem('fv4_toured','true');localStorage.setItem('fv4_lang',JSON.stringify('" + lang + "'))")
            await c.route('**/*', lambda r: r.continue_() if 'localhost' in r.request.url or 'elevation-tiles-prod' in r.request.url or 'mapterhorn' in r.request.url and not os.environ.get('RC_TEST_HEIGHTS') else r.abort())   # the real heights, as on a phone
            if os.environ.get('RC_TEST_HEIGHTS'): await c.route('**/elevation-tiles-prod/**', slope)   # only for selftest.py
            p = await c.new_page(); p.on('pageerror', lambda e: errs.append(str(e))); await p.goto(url); await p.wait_for_function('window.__DB && __DB.byId.size > 0', timeout=60000); await p.wait_for_timeout(6000); return p
        # Hebrew: every screen, no sentence left in English, nothing beyond the edge of a small phone, a minus in front of its number, spoken sentences too
        async def hebrew(ll):
            p = await page(667, dict(longitude=ll[0], latitude=ll[1], accuracy=5), 'he'); H = await p.evaluate("""async()=>{const W=t=>new Promise(r=>setTimeout(r,t)),$=i=>document.getElementById(i),out=new Set(),own=new Set();let seen=0;
          const add=x=>x&&own.add(String(x).trim().toLowerCase());for(const f of __DB.byId.values())for(const k in f.tags||{})add(f.tags[k]);for(const q of __chk.PLACES)add(q[0]);if(__chk.ST)for(const k of ['lifts','slopes','links'])for(const x of __chk.ST[k]||[])add(x.name);
          const EN=/\\b(the|of|to|your|you|is|are|for|and|with|open|closed|close|run|runs|lift|lifts|no|not|now|from|by|at|in|on|today|updated|show|me|my|new|day|wind|snow|per|min|map|take|ride)\\b/i;
          const look=n=>{const r=document.createTreeWalker(document.body,4);while(r.nextNode()){const e=r.currentNode.parentElement,t=r.currentNode.data.replace(/\\u200e/g,'').replace(/\\s+/g,' ').trim();if(!t||!e||e.closest('script,style,[data-raw],.maplibregl-ctrl-attrib,.maplibregl-canvas-container')||!e.getClientRects().length)continue;seen++;
              if(/[A-Za-z]{2}/.test(t)&&!own.has(t.toLowerCase())&&!/^[^ ]+\\.[a-z]{2,}\\//.test(t)&&1){let u=t.toLowerCase();for(const x of own)if(x.length>2&&u.includes(x))u=u.split(x).join(' ');if(EN.test(u)||!/[\\u0590-\\u05ff]/.test(t)&&/[a-z]{3}/.test(u))out.add(n+': “'+t.slice(0,90)+'” is not translated')}
              if(/(^|[\\s(])[-−]\\d/.test(r.currentNode.data)&&getComputedStyle(e).direction==='rtl')out.add(n+': the minus of “'+t.slice(0,40)+'” lands on the wrong side');
              const b=e.getBoundingClientRect();if(e.closest('#sheetBody,#tourCard,#nav')&&b.width&&(b.left<-1||b.right>innerWidth+1)&&!e.closest('.chips,.seg,[style*="overflow"]'))out.add(n+': “'+t.slice(0,40)+'” leaves the screen')}};
          const shut=async()=>{$('sheetClose').click();await W(350)};
          if(document.documentElement.dir!=='rtl')out.add('the page is not right-to-left');look('map');$('btnMe').click();await W(1500);
          for(const i of ['btnSearch','btnWx','btnLegend','btnStats','friendsBtn','btnLayers','btnSos','btnSet','brand']){$(i).click();await W(700);look(i);await shut()}
          for(const [t,n] of [['lift',0],['piste',0],['resto',0]]){$('btnSearch').click();await W(400);const b=document.querySelector('#stabs [data-tab='+t+']');if(b)b.click();await W(300);const r=document.querySelectorAll('#sres button')[n];if(r)r.click();await W(700);look(t);await shut()}
          $('btnSet').click();await W(400);$('stTour').click();await W(900);for(let i=0;i<30&&$('tour');i++){look('tour '+(i+1));$('tourNext').click();await W(120)}
          const P=__chk.PLACES;for(let i=1;i<Math.min(4,P.length);i++){__plan({ll:[P[i][2],P[i][3]]},P[i][0],[P[0][2],P[0][3]]);await W(2500);look('route');const r=__nav.route;if(r)for(const s of r.steps){const say=__chk.stepSpeech(s);if(!/[\\u0590-\\u05ff]/.test(say)||/\\b(take|ride|ski|towards|run|then|walk)\\b/i.test(say))out.add('spoken: “'+say+'”')}await shut()}
          return seen>150?[...out]:['only '+seen+' texts were seen']}"""); await p.context.close(); lst('screen.hebrew', 'Hebrew: everything translated, nothing cut off', H, 0, None, cfg)
        # a friend's SOS while the first-time tour is open: the tour closes at once and nothing lies above the alert, also when both start together
        async def sos_tour():
            p = await page(667); o = await p.evaluate("""async()=>{const W=t=>new Promise(r=>setTimeout(r,t)),$=i=>document.getElementById(i),out=[],U=async f=>{for(let i=0;i<150&&!f();i++)await W(100)};__fv4.map.painter.render=()=>{};   // waits for the screen, not for a fixed time: a busy computer is slow
              const still=async()=>{let a=-1;await U(()=>{const e=$('sosTheir'),y=e?e.getBoundingClientRect().top:-1,ok=e&&y===a&&y<innerHeight;a=y;return ok})};
              const sos=n=>__grp.onGroupExtra('s','chk'+n,{id:'chk'+n,epoch:__grp.ctx().epoch,name:'Test',emoji:'',lat:__chk.PLACES[0][3],lon:__chk.PLACES[0][2],acc:5,ft:Date.now(),t:Date.now()});
              const look=n=>{const e=$('sosTheir');if($('tour'))out.push(n+': the tour is still open');if(!e||!$('sheet').classList.contains('open'))return out.push(n+': no alert on the screen');const b=e.getBoundingClientRect(),h=document.elementFromPoint(b.left+b.width/2,b.top+b.height/2);if(!h||!h.closest('#sheet'))out.push(n+': something covers the alert')};
              const open=async()=>{$('sheetClose').click();await W(400);$('btnSet').click();await U(()=>$('stTour'));$('stTour').click()};
              await open();await U(()=>$('tour'));if(!$('tour'))out.push('the tour did not open');sos(1);await still();look('SOS during the tour');
              if($('tour'))$('tourSkip').click();await open();sos(2);await W(1200);await still();look('SOS as the tour starts');return out}"""); await p.context.close(); lst('sos.over-tour', 'A friend’s SOS closes the tour and is never covered', o, 0, None, cfg)
        # choosing a place while "my location" is on, far away: the map stays there, seen from above, I'm not faded; lines lie under icons; one voice; no white when zooming out
        async def places():
            p = await page(700, dict(longitude=34.9, latitude=32.0, accuracy=9), 'he')
            o = await p.evaluate("""async()=>{const m=__fv4.map,W=t=>new Promise(r=>setTimeout(r,t)),B=document.getElementById('btn3d'),out=[],q=__chk.PLACES[0];for(let i=0;i<20&&m.isMoving();i++)await W(300);if(m.getPitch()>1||!B.textContent.includes('2D'))out.push('opens tilted: '+Math.round(m.getPitch())+' degrees, button '+B.textContent);
              m.jumpTo({center:[q[2],q[3]],zoom:16.4,pitch:0});await W(4000);const t=m.transform,h=t.getCameraAltitude()-m.terrain.getElevationForLngLatZoom(t.getCameraLngLat(),t.zoom);if(h<25)out.push('flat and zoomed in, the camera is '+Math.round(h)+' m above the ground');
              m.fire('movestart',{originalEvent:{}});m.jumpTo({pitch:40},{originalEvent:{}});await W(200);if(!B.textContent.includes('3D'))out.push('tilted, but the button still says 2D');B.click();for(let i=0;i<120&&(i<4||m.getPitch()>1);i++)await W(250);/* a slow computer needs longer to turn it */if(m.getPitch()>1)out.push('the button does not bring it back flat');return out}"""); lst('view.start', 'The app opens flat (2D), also zoomed in safely; tilting makes it 3D', o, 0, None, cfg)
            q = await p.evaluate("""async()=>{const W=t=>new Promise(r=>setTimeout(r,t)),$=i=>document.getElementById(i),m=__fv4.map;for(let i=0;i<60&&!document.querySelector('.fm.me');i++){if(i%8===0&&!__chk.follow)$('btnMe').click();await W(500)}
              if(!__chk.follow)$('btnMe').click();await W(4000);const on=__chk.follow;$('btnSearch').click();await W(400);document.querySelector('#stabs [data-tab=areas]').click();await W(300);document.querySelector('#sres [data-fly]').click();await W(4000);return on}""")
            for i in range(3): await p.context.set_geolocation(dict(longitude=34.9 + (i + 1) * .0003, latitude=32.0, accuracy=9)); await p.wait_for_timeout(1500)
            o = await p.evaluate("""async on=>{const m=__fv4.map,q=__chk.PLACES[0],c=m.getCenter(),e=document.querySelector('.fm.me'),out=[];if(!on)out.push('my location could not be switched on');
              const d=__chk.dist([c.lng,c.lat],[q[2],q[3]]);if(d>2000)out.push('the map left the chosen place: '+Math.round(d/1000)+' km away');if(m.getPitch()>5)out.push('the place is not seen from above: '+Math.round(m.getPitch())+' degrees');
              if(!e||+getComputedStyle(e).opacity<.9)out.push('my own marker is faded or missing');if(m.getMinZoom()<7)out.push('the map can be zoomed out to an empty world');
              if(m.getCanvas().clientHeight<m.getContainer().clientHeight-1)out.push('an empty strip below the map');return out}""", q); lst('view.places', 'A chosen place stays on the screen, seen from above', o, 0, None, cfg)
            o = await p.evaluate("""async()=>{const W=t=>new Promise(r=>setTimeout(r,t)),out=[],P=__chk.PLACES;__plan({ll:[P[1][2],P[1][3]]},P[1][0],[P[0][2],P[0][3]]);for(let i=0;i<60&&!__fv4.map.getLayer('route');i++)await W(500);__fv4.map.getLayer('route')||out.push('no route was drawn');
              const L=__fv4.map.getStyle().layers.map(l=>l.id),lines=['mytrack-case','mytrack','hl-case','hl-line','hl-pt','route-glow','route'];for(const i of ['station','closed','resto','wc','clinic','aid'])for(const l of lines)if(L.includes(i)&&L.indexOf(l)>L.indexOf(i))out.push(l+' covers '+i);return out}"""); lst('screen.icons-on-top', 'Routes and tracks never cover icons', o, 0, None, cfg)
            o = await p.evaluate("""()=>{const out=[],f=__chk.speechParts,r=__nav.route;if(!f||!r)return ['nothing to listen to'];const T=[...r.steps.map(s=>'עכשיו, '+__chk.stepSpeech(s)+'.'),'צריך לצאת חזרה ל־Siviez בעוד 20 דקות.','דפיברילטור · After Bar במרחק 1.2 ק״מ.'];
              for(const t of T)for(const [l,x] of f(t)){if(f(t).length!==1||l!=='he-IL')out.push('more than one voice in: “'+t+'”');if(/[·״׳]|(^|\\s)[לבכמ]־?$/.test(x))out.push('cannot be read aloud: “'+x+'”')}return out}"""); lst('voice.languages', 'One voice says the whole sentence', o, 0, None, cfg)
            o = await p.evaluate("""async()=>{const P=__chk.PLACES,D=__chk.dist,bad=new Set(),seen=new Set(),n=a=>((a+540)%360)-180,B=(a,b)=>{const r=Math.PI/180;return Math.atan2(Math.sin((b[0]-a[0])*r)*Math.cos(b[1]*r),Math.cos(a[1]*r)*Math.sin(b[1]*r)-Math.sin(a[1]*r)*Math.cos(b[1]*r)*Math.cos((b[0]-a[0])*r))/r},side=t=>/right|מימין/.test(t)?1:/left|משמאל/.test(t)?-1:0;let said=0;
              if(!__nav.sideOf)return ['left and right cannot be looked at'];
              for(let i=0;i<P.length;i++)for(const j of [(i+1)%P.length,(i+4)%P.length]){if(i===j)continue;await __plan({ll:[P[j][2],P[j][3]]},P[j][0],[P[i][2],P[i][3]]);const r=__nav.route;if(!r||!r.line)continue;const L=r.line;
                for(let k=0;k<r.steps.length-1;k++){const a=r.steps[k],b=r.steps[k+1],w=side(__nav.sideOf(k)),nm=(a.name||a.kind)+' → '+(b.name||b.kind);if(seen.has(nm))continue;seen.add(nm);if(!w)continue;said++;if(a.kind!=='run'||b.kind!=='run'){bad.add(nm+': a side is said at a lift');continue}
                  let q=L.findIndex(x=>x.k===k+1),d=0,u=q-1;while(u>0&&L[u].k===k&&L[q-1].cum-L[u].cum<30)u--;let v=q;while(v<L.length-1&&L[v].k===k+1&&L[v].cum-L[q].cum<30)v++;const t=n(B(L[q].p,L[v].p)-B(L[u].p,L[q-1].p));if(t*w<-25&&Math.abs(t)<155)bad.add(nm+': the wrong side is said')}}
              if(said<3)bad.add('hardly any side was said ('+said+')');return [...bad]}"""); lst('voice.sides', 'Left and right fit the bend between two runs, and are not said at a lift', o, 0, None, cfg)
            o = await p.evaluate("""()=>{const out=[];for(const f of __fv4.map.getSource('osm')?[...__DB.byId.values()]:[])if(f.kind==='resto'&&/^(bar|pub)$/.test(f.tags.amenity)&&f.off)out.push(f.tags.name);return out}"""); lst('data.bars', 'A bar is called a bar, not a known restaurant', o, 0, None, cfg)
            o = await p.evaluate("()=>{const m=document.querySelector('meta[name=color-scheme]'),c=getComputedStyle(document.documentElement).colorScheme;return m&&/only/.test(m.content)&&/light/.test(m.content)&&/only/.test(c)?[]:['a phone in dark mode may turn the white parts black (snowman, buttons, bar)']}"); lst('view.no-forced-dark', 'Browsers are told not to darken the app by themselves', o, 0, None, cfg)
            o = await p.evaluate("()=>{const S=__fv4.map.getStyle().sources,out=[];if(!(S.topo.minzoom>=11&&S.topoLow.minzoom>=11))out.push('the topographic map turns dark red from afar');if(!/swisstopo/.test(S.satLow.tiles[0])||!(S.sat.minzoom>=12))out.push('the satellite map is a patchwork of dark and bright from afar');return out}"); lst('view.map-styles', 'Satellite and topographic maps keep their colours from afar', o, 0, None, cfg)
            # zooming out in one step: the very first picture, before anything new can arrive, must be covered by the map everywhere
            o = await p.evaluate("""async()=>{const m=__fv4.map,W=t=>new Promise(r=>setTimeout(r,t)),out=[],gl=m.getCanvas().getContext('webgl2'),q=__chk.PLACES[0];document.getElementById('sheetClose').click();m.setPaintProperty('bg','background-color','#ff00ff');
              for(const [a,b,pitch,max] of [[14.5,11.5,0,.02],[13.5,10.5,45,.02],[14.5,9,60,.15]]){m.jumpTo({center:[q[2],q[3]],zoom:a,pitch});for(let i=0;i<40&&!(m.getSource('demLow')&&m.isSourceLoaded('demLow'));i++)await W(500);await W(2500);m.jumpTo({zoom:b});m.redraw();
                const w=gl.drawingBufferWidth,h=gl.drawingBufferHeight,d=new Uint8Array(w*h*4);gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,d);let n=0;for(let i=0;i<d.length;i+=4)if(d[i]>200&&d[i+1]<60&&d[i+2]>200)n++;if(n/(w*h)>max)out.push('zoom '+a+' to '+b+': '+Math.round(100*n/(w*h))+'% of the screen is empty')}return out}"""); await p.context.close(); lst('view.zoom-out', 'Zooming out fast never shows an empty map', o, 0, None, cfg)
        # closed runs carry a sign, both ends of runs and lifts can be chosen, toilets lie at the slopes, hazards reach the group and nobody else's can be forged
        async def marks():
            p = await page(700, dict(longitude=34.9, latitude=32.0, accuracy=9))
            o = await p.evaluate("""async()=>{const m=__fv4.map,W=t=>new Promise(r=>setTimeout(r,t)),out=[];for(let i=0;i<40&&!m.getLayer('closed');i++)await W(500);if(!m.getLayer('closed'))return ['closed runs have no sign'];
              const d=m.getSource('osm')._data,F=(d.geojson||d).features,L=m.getStyle().layers.map(l=>l.id);if(L.indexOf('closed')<L.indexOf('lift'))out.push('the sign lies under the lines');const Z=F.map(f=>f.properties.closed);F.forEach(f=>f.properties.closed=0);let at=null;const x=F.filter(f=>f.properties.kind==='lift'&&f.geometry.coordinates.length).find(f=>{f.properties.closed=1;at=__cab.closedSpots().find(s=>s.properties.z<=13);f.properties.closed=0;return at});F.forEach((f,i)=>f.properties.closed=Z[i]);if(!x)return ['no lift has room for a sign'];
              const put=()=>{F.forEach(f=>f.properties.closed=f===x?1:0);m.getSource('osm').setData({type:'FeatureCollection',features:F});__cab.closedSigns()};put();const c=x.geometry.coordinates;const a=c[0],b=c[c.length-1];const go=()=>m.jumpTo({center:at.geometry.coordinates,zoom:14,pitch:0});go();const heavy=m.getStyle().layers.filter(l=>/^(hillshade|raster|color-relief)$/.test(l.type)&&m.getLayoutProperty(l.id,'visibility')!=='none').map(l=>l.id),ter=m.getTerrain();m.setTerrain(null);for(const l of heavy)m.setLayoutProperty(l,'visibility','none');   // without a graphics card one picture of the mountains takes ten seconds: leave them out while waiting for the sign
              let n=0,fr=0;const cnt=()=>fr++;m.on('render',cnt);for(const t0=performance.now();performance.now()-t0<120000&&!n;){const now=m.getSource('osm')._data;if(x.properties.closed!==1||(now.geojson||now).features!==F)put();/* newer map data came in meanwhile: mark again */if(Math.abs(m.getZoom()-14)>.05&&!m.isMoving())go();/* the opening ended only now and showed the whole area, where there are no signs */m.triggerRepaint();await W(500);n=m.queryRenderedFeatures({layers:['closed']}).length}
              m.off('render',cnt);const ok=m.isSourceLoaded('osm');for(const l of heavy)m.setLayoutProperty(l,'visibility','visible');if(ter)m.setTerrain(ter);if(!n)out.push('('+fr+' pictures drawn, runs loaded: '+ok+')');if(!n)out.push('a closed lift shows no sign on the map');return out}"""); lst('map.closed-sign', 'A closed run or lift carries a clear sign', o, 0, None, cfg)
            o = await p.evaluate("""async()=>{const W=t=>new Promise(r=>setTimeout(r,t)),out=[],m=__fv4.map;for(let i=0;i<240&&!__cab.on;i++)await W(500);if(!__cab.on)return ['lifts are still drawn on the snow like runs'];
              const all=[...__DB.byId].filter(([,f])=>__cab.cabIs(f));if(__cab.cabs.size!==all.length)out.push(all.length-__cab.cabs.size+' lifts without a cable');if(!m.getLayer('cables'))out.push('the cables are not on the map');if(m.getPaintProperty('lift','line-opacity')!==0)out.push('the line on the snow is still there');
              for(const [id,{p}] of __cab.cabs){const n=(__DB.byId.get(id).tags.name||id);if(p.some(q=>q[2]-q[3]<4))out.push(n+': the cable touches the ground');let d=[0];for(let i=1;i<p.length;i++)d.push(d[i-1]+Math.hypot((p[i][0]-p[i-1][0])*77250,(p[i][1]-p[i-1][1])*111320));for(let i=1;i<p.length-1;i++){const t=(d[i]-d[i-1])/(d[i+1]-d[i-1]);if(d[i+1]>d[i-1]&&p[i][2]<p[i-1][2]+(p[i+1][2]-p[i-1][2])*t-1){out.push(n+': the cable sags like a run');break}}}
              const rgb=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16)),F=m.getSource('osm')._data,G=(F.geojson||F).features,runs=new Set(G.filter(f=>f.properties.down===1).map(f=>f.properties.color).filter(c=>c!=='#7a8796'));for(const c of new Set(G.filter(f=>f.properties.kind==='lift').map(f=>f.properties.color)))for(const r of runs)if(Math.hypot(...rgb(c).map((v,i)=>v-rgb(r)[i]))<60)out.push('a lift has almost the colour of a run: '+c+' / '+r);return out}"""); lst('map.lift-cables', 'Lifts hang straight in the air and never look like a run', o, 0, None, cfg)
            o = await p.evaluate("""()=>{const out=[],F=__DB.features,was=F.map(f=>f.properties.closed),line=f=>f.geometry.type==='LineString'&&!f.properties.area&&(f.properties.kind==='lift'||f.properties.down===1);let i=0;for(const f of F)if(line(f))f.properties.closed=i++%3?0:1;
              const S=__cab.closedSpots(),open=F.filter(f=>line(f)&&!f.properties.closed),shut=F.filter(f=>line(f)&&f.properties.closed),bad=new Set();
              for(const s of S){const [x,y]=s.geometry.coordinates,px=15*54330/2**s.properties.z;for(const f of open){const c=f.geometry.coordinates;for(let j=1;j<c.length;j++){const ax=(c[j-1][0]-x)*77250,ay=(c[j-1][1]-y)*111320,dx=(c[j][0]-c[j-1][0])*77250,dy=(c[j][1]-c[j-1][1])*111320,L=dx*dx+dy*dy,t=L?Math.max(0,Math.min(1,-(ax*dx+ay*dy)/L)):0;if(Math.hypot(ax+t*dx,ay+t*dy)<px){bad.add(f.properties.label||f.properties.fid);break}}}}
              F.forEach((f,i)=>{f.properties.closed=was[i]});for(const b of bad)out.push(b+' is open but carries a closed sign');const n=new Set(S.map(s=>s.properties.fid)).size;if(n<shut.length*.6)out.push('only '+n+' of '+shut.length+' closed runs and lifts have a sign');return out}"""); lst('map.sign-place', 'A closed sign never lies on a run or lift that is open', o, 0, None, cfg)
            o = await p.evaluate("""async()=>{const out=[],W=t=>new Promise(r=>setTimeout(r,t)),$=i=>document.getElementById(i),P=__chk.PLACES,from=[P[0][2],P[0][3]];const today=[...stByFid];stByFid.clear();/* as if all is open: when the connecting lifts are closed there truly is no way to half the resort */ __chk.setLevel('all');await __chk.buildGraph();let n=0,tried=0;
              for(const kind of ['lift','piste'])for(const [id,f] of [...__DB.byId].filter(([i,f])=>f.kind===kind&&!f.area&&(f.tags['piste:name']||f.tags.name)&&(kind==='lift'?__chk.NAV_LIFTS.has(f.ltype)&&f.coords.length:f.tags['piste:type']==='downhill'&&f.coords.length>8)).filter((x,i)=>i%9===0).slice(0,4)){
                const c=f.coords,e=await Promise.all([__chk.elevAt(c[0]),__chk.elevAt(c[c.length-1])]),name=f.tags['piste:name']||f.tags.name,got={};
                for(const end of ['top','bottom']){tried++;$('sheetClose').click();await __planEnd(id,end,name,from);const r=__nav.route;if(!r||!r.steps.length||r.target.end!==end)continue;n++;const s=r.steps[r.steps.length-1].coords;if(!r.partial&&!r.joinedLow)got[end]=await __chk.elevAt(s[s.length-1]);const d=__chk.dist(s[s.length-1],r.to);if(d>130&&!r.partial&&!r.joinedLow)out.push(name+': the '+end+' is missed by '+Math.round(d)+' m')}
                if(got.top!=null&&got.bottom!=null&&e[0]!=null&&Math.abs(e[0]-e[1])>60&&got.top<=got.bottom)out.push(name+': top and bottom are mixed up')}
              for(const [i,x] of today)stByFid.set(i,x);if(n<tried/2)out.push('only '+n+' of '+tried+' routes to an end were found');return out}"""); lst('route.ends', 'Routes lead to the chosen end of a run or lift', o, 0, None, cfg)
            o = await p.evaluate("""()=>{const out=[],T=__haz.TOILETS,ids=new Set();if(!__fv4.map.getLayer('wc'))out.push('toilets are not on the map');for(const [id,x,y,n] of T){if(!/^[nwr]\\d+$/.test(id)||ids.has(id))out.push('strange or double source: '+id);ids.add(id);if(!n)out.push('no place name: '+id);let d=1e9;for(const f of __DB.byId.values())if(f.kind==='piste'||f.kind==='lift')for(const c of f.coords)d=Math.min(d,__chk.dist(c,[x,y]));if(d>350)out.push(n+' '+id+': '+Math.round(d)+' m from the nearest run or lift')}return out}"""); lst('data.toilets', 'Toilets have a source and lie at the runs and lifts', o, 0, None, cfg)
            o = await p.evaluate("""async()=>{const out=[],$=i=>document.getElementById(i),W=t=>new Promise(r=>setTimeout(r,t)),ids=new Set(),L=[...__DB.byId.values()].filter(f=>f.kind==='lift');if(!__fv4.map.getLayer('rent'))out.push('rental shops are not on the map');
              for(const [id,x,y,n,w,t] of __shops){if(!/^[a-z]\\d{5,}$/.test(id)||ids.has(id))out.push('strange or double source: '+id);ids.add(id);if(!n||!w)out.push('no name or place: '+id);if(!/^[+]\\d{10,13}$/.test(t))out.push('strange phone: '+n);let d=1e9;for(const f of L)for(const c of f.coords)d=Math.min(d,__chk.dist(c,[x,y]));if(d>1500)out.push(n+' '+w+': '+Math.round(d)+' m from the nearest lift')}
              $('sheetClose').click();$('btnSearch').click();await W(300);$('openShops')?.click();await W(300);const R=document.querySelectorAll('#sheetBody [data-shop]');if(R.length!==__shops.length)out.push('the list of rental shops is not complete: '+R.length);R[0]?.click();await W(400);if(!document.querySelector('#sheetBody a[href^="tel:"]')||!document.querySelector('#sheetBody [data-nav]'))out.push('no phone or no way to a rental shop');$('sheetClose').click();return out}"""); lst('data.rental', 'Rental shops have a source and a phone, and lie at the resort', o, 0, None, cfg)
            q = await p.evaluate("()=>{const c=[...__DB.byId.values()].find(f=>f.kind==='piste'&&f.coords.length>4).coords;return c[2]}")
            await p.evaluate("()=>{document.getElementById('sheetClose').click();document.getElementById('friendsBtn').click()}"); await p.wait_for_timeout(700); await p.fill('#nm', 'Test'); await p.click('#go'); await p.wait_for_timeout(1500)
            o = await p.evaluate("""async q=>{const W=t=>new Promise(r=>setTimeout(r,t)),out=[],E=__grp.ctx().epoch,H=(id,o)=>__haz.onHazard(id,Object.assign({by:id,epoch:E,name:'F'},o)),n=()=>document.querySelectorAll('.hazpin').length,now=Date.now();if(E==null)return ['no group could be made'];__haz.seat('c');H('a',{list:[{k:0,ll:q,t:now}]});if(n())out.push('a stranger\\u2019s hazard was accepted');__haz.seat('a');__haz.seat('b');
              H('a',{list:[{k:0,ll:q,t:now}]});if(n()!==1)out.push('a friend\\u2019s hazard is not on the map');H('b',{by:'c',list:[{k:1,ll:q,t:now}]});if(n()!==1)out.push('a hazard in someone else\\u2019s name was accepted');H('b',{epoch:E+1,list:[{k:1,ll:q,t:now}]});H('b',{list:[{k:99,ll:q,t:now},{k:1,ll:['x',1],t:now},{k:1,ll:q,t:now-9*36e5}]});if(n()!==1)out.push('an old or broken hazard was accepted');
              document.querySelector('.hazpin').click();await W(500);const b=document.getElementById('hazX');if(!b)out.push('a tap on the hazard opens nothing');else b.click();await W(300);if(n())out.push('hiding does not hide');H('a',{list:[{k:0,ll:q,t:now},{k:2,ll:q,t:now+1}]});return out}""", q)
            await p.evaluate("()=>{window.SAID=[];new MutationObserver(()=>SAID.push(document.getElementById('load').textContent)).observe(document.getElementById('load'),{childList:true,characterData:true,subtree:true})}"); await p.context.set_geolocation(dict(longitude=q[0] + .0005, latitude=q[1], accuracy=6)); await p.evaluate("()=>document.getElementById('btnMe').click()"); told = ''
            for i in range(60):
                told = ' | '.join(await p.evaluate("()=>{__haz.seat('a');return SAID}")); await p.wait_for_timeout(500)   # the real group list from the server may arrive late and has no invented friends
                if i % 8 == 7: await p.context.set_geolocation(dict(longitude=q[0] + .0005 - i * 1e-6, latitude=q[1], accuracy=6))
                if 'hazard ahead' in told: break
            if 'hazard ahead' not in told: o.append('no warning close to a hazard, only: ' + told[:120])
            await p.evaluate("()=>__haz.onHazard('a',null)")
            if await p.evaluate("()=>document.querySelectorAll('.hazpin').length"): o.append('a removed hazard stays on the map')
            await p.context.close(); lst('group.hazards', 'Hazards of the group: shown, warned about, removed; false ones refused', o, 0, None, cfg)
        # the first picture is on the screen before any of the big files has arrived
        # the heights the app speaks of and hangs the lifts on are the mountain on the screen (read here straight from the good model); what the recording of 1.1.2027 showed
        async def heights():
            c = await b.new_context(viewport={'width': 390, 'height': 700}, has_touch=True, is_mobile=True, service_workers='block'); await c.add_init_script("localStorage.setItem('fv4_welcomed2','true');localStorage.setItem('fv4_toured','true');localStorage.setItem('fv4_lang',JSON.stringify('he'))")
            await c.route('**/*', lambda r: r.continue_() if any(x in r.request.url for x in ('localhost', 'elevation-tiles-prod', 'mapterhorn')) else r.abort()); p = await c.new_page(); p.on('pageerror', lambda e: errs.append(str(e))); await p.goto(url)
            await p.wait_for_function('window.__cab&&__cab.on', timeout=150000); await p.evaluate("()=>{__fv4.map.painter.render=()=>{}}")   # numbers only: nothing has to be drawn
            o = await p.evaluate("""async()=>{const T=new Map(),tile=k=>{if(!T.has(k))T.set(k,(async()=>{const r=await fetch('https://tiles.mapterhorn.com/12/'+k+'.webp');if(!r.ok)throw 0;const g=new OffscreenCanvas(512,512).getContext('2d');g.drawImage(await createImageBitmap(await r.blob()),0,0);return g.getImageData(0,0,512,512).data})());return T.get(k)};
              const real=async q=>{const n=4096,x=(q[0]+180)/360*n,r=q[1]*Math.PI/180,y=(1-Math.log(Math.tan(r)+1/Math.cos(r))/Math.PI)/2*n,d=await tile(Math.floor(x)+'/'+Math.floor(y)),i=(Math.floor(y%1*512)*512+Math.floor(x%1*512))*4;return d[i]*256+d[i+1]+d[i+2]/256-32768};
              const out=[];let n=0;try{for(const [fid,{p:P}] of __cab.cabs){const name=__DB.byId.get(fid).tags.name||fid;let low=0,off=0;for(const q of P){const e=await real(q);n++;low=Math.min(low,q[2]-e);off=Math.max(off,Math.abs(q[3]-e))}if(low<-3)out.push(name+': the cable is '+Math.round(-low)+' m under the ground');else if(off>25)out.push(name+': the height is '+Math.round(off)+' m off')}}catch{return null}return n<100?['only '+n+' points were measured']:out}""")
            if o is None: rec('data.heights', 'Lifts hang above the mountain that is drawn', None, 'the height data could not be reached from this computer')
            else: lst('data.heights', 'Lifts hang above the mountain that is drawn', o, 0, None, cfg)
            o = await p.evaluate("""async()=>{const W=t=>new Promise(r=>setTimeout(r,t)),$=i=>document.getElementById(i),m=__fv4.map,out=[],F=(d=>(d.geojson||d).features)(m.getSource('osm')._data),pts=F.filter(f=>f.properties.kind==='station'||f.properties.dot===1).map(f=>f.geometry.coordinates);
              for(const f of F)if(f.properties.kind==='lift'&&__cab.cabs.has(f.properties.fid)&&f.properties.ltype!=='zip_line'){const c=f.geometry.coordinates;for(const q of [c[0],c[c.length-1]])if(!pts.some(s=>__chk.dist(s,q)<=50))out.push((f.properties.label||f.properties.fid)+' ends in the air, without a dot')}
              for(const f of __DB.byId.values())if(f.kind==='piste'&&/\\bancien(ne)?\\b/i.test((f.tags['piste:name']||'')+' '+(f.tags.name||'')))out.push('the former run “'+f.tags.name+'” is drawn as if it were open');
              const zip=[...__DB.byId].filter(([,f])=>f.ltype==='zip_line'&&/mont.?fort/i.test(f.tags.name||'')),z=((__chk.ST||{}).slopes||[]).filter(x=>/zip/i.test(x.diff));if(zip.length===1&&z.length===1&&(stByFid.get(zip[0][0])||{}).status!==z[0].status)out.push('the zip line does not follow the resort’s list');
              const B=$('btn3d'),q=__chk.PLACES[0];$('btn3dRow').click();await W(1500);if(m.getPitch()<20)out.push('3D was chosen, but the map stays flat');m.jumpTo({center:[q[2],q[3]],zoom:14,pitch:0});await W(400);if(!B.textContent.includes('2D'))out.push('the map is flat, but the button says '+B.textContent);$('btn3dRow').click();await W(1500);if(m.getPitch()<20)out.push('one tap on the button does not tilt the flat map');
              $('btnStats').click();await W(700);const g=document.querySelector('#sheetBody [style*=linear-gradient]');if(!g||!/270deg/.test(g.getAttribute('style')))out.push('the colours of slow and fast are the wrong way round in Hebrew');
              $('sheetBody').innerHTML='<div class="row frow"><button class="rowbtn"><span class="av emo">🐼</span><span class="grow"><b>x</b></span></button></div>';const a=document.querySelector('#sheetBody .av').getBoundingClientRect();if(Math.abs(a.width-a.height)>1)out.push('the circle of a friend is an oval');if(m.getPaintProperty('piste-label','text-halo-width')<2.5)out.push('the run shows through between the words of its name');for(const f of F)if(f.properties.down===1&&f.geometry.type==='LineString'){const c=f.geometry.coordinates;let L=0;for(let i=1;i<c.length;i++)L+=__chk.dist(c[i-1],c[i]);if(L<38&&!f.properties.link)out.push((f.properties.label||f.properties.fid)+': a knot of '+Math.round(L)+' m is drawn as a blob')}return out}"""); await c.close(); lst('map.true', 'Ends of lifts, former runs, zip line, the 2D/3D button and the colours of speed tell the truth', o, 0, None, cfg)
        async def opening():
            c = await b.new_context(viewport={'width': 390, 'height': 700}); asked = []; hold = lambda r: asked.append(r.request.url.split('/')[-1][:40])   # never answered, like a very slow line
            await c.route('**/*.js*', hold); await c.route('**/*css*', hold); await c.route('**/opening.*', hold); p = await c.new_page(); await p.add_init_script("new MutationObserver(()=>{const v=document.querySelector('#splash video');if(v&&window.FILM===undefined)window.FILM=v.muted&&v.playsInline&&v.autoplay}).observe(document,{childList:true,subtree:true})"); await p.goto(url, wait_until='commit'); await p.wait_for_selector('#splash', timeout=15000)
            painted = await p.evaluate("()=>new Promise(r=>{const f=()=>{const e=performance.getEntriesByName('first-contentful-paint')[0];e?r(e.startTime):setTimeout(f,20)};f();setTimeout(()=>r(null),6000)})")
            v0 = await p.evaluate("()=>new Promise(r=>{const n=performance.now(),f=()=>{const v=window.FILM;v!==undefined?r(v):performance.now()-n>5000?r(false):setTimeout(f,20)};f()})")
            o = [] if v0 else ['the film would not start by itself on a phone']; o += await p.evaluate("()=>{const out=[],s=document.getElementById('splash')||{};if(s.nodeType&&!/data:image.{8000}/.test(getComputedStyle(s).backgroundImage))out.push('no picture until the film arrives');return out}")
            if painted is None: o.append('nothing is drawn until the big files arrive')
            if await p.evaluate("()=>performance.getEntriesByType('navigation')[0].loadEventEnd<=0"): o.append('the page is not finished before the big files: ' + ', '.join(asked[:3]))
            await c.close(); c = await b.new_context(viewport={'width': 390, 'height': 700}); await c.route('**/opening.*', lambda r: r.abort()); p = await c.new_page(); await p.goto(url, wait_until='commit')
            try: await p.wait_for_function("()=>window.maplibregl&&!document.getElementById('splash')", timeout=25000)
            except Exception: o.append('without the film the opening never leaves')
            await c.close(); lst('screen.opening', 'The first picture is there at once when the app opens', o, 0, None, cfg)
        # the saved map: tiles of older versions move out of Cache Storage (an iPhone reads all of it before it opens the app: seconds of black screen), nothing is lost, and all of it is there without signal
        async def saved_map():
            c = await b.new_context(viewport={'width': 390, 'height': 700}); await c.add_init_script("localStorage.setItem('fv4_welcomed2','true');localStorage.setItem('fv4_toured','true')"); p = await c.new_page(); o = []
            await p.goto(url.split('?')[0] + 'manifest.webmanifest'); N = 700
            await p.evaluate("""async N=>{const c=await caches.open('fv4-tiles-1');for(let i=0;i<N;i++)await c.put(i%2?'https://tiles.openfreemap.org/planet/any/14/1/'+i+'.pbf':'https://tiles.mapterhorn.com/99/1/'+i+'.webp',new Response(new Uint8Array([i&255,i>>8,7]),{headers:{'content-type':'image/webp'}}))}""", N)
            await p.goto(url); await p.evaluate("()=>navigator.serviceWorker.register('sw.js')"); READ = """async N=>{let bad=0;for(let i=0;i<N;i+=7){try{const r=await fetch(i%2?'https://tiles.openfreemap.org/planet/2026x/14/1/'+i+'.pbf':'https://tiles.mapterhorn.com/99/1/'+i+'.webp'),b=new Uint8Array(await r.arrayBuffer());if(b.length!==3||b[0]!==(i&255)||b[1]!==i>>8)bad++}catch{bad++}}return bad}"""
            await p.wait_for_function("()=>navigator.serviceWorker.controller", timeout=30000); bad = await p.evaluate(READ, N)
            if bad: o.append(f'{bad} saved pictures are not found before the move')
            try: await p.wait_for_function("async()=>window.caches&&!(await caches.has('fv4-tiles-1'))", timeout=120000, polling=1000)
            except Exception: o.append('the saved map stays in the place that delays the start')
            await c.set_offline(True); bad = await p.evaluate(READ, N)
            if bad: o.append(f'{bad} saved pictures are lost without signal')
            await c.close(); lst('offline.saved-map', 'The saved map does not delay the start and is there without signal', o, 0, None, cfg)
        # fingers: from the valley over the mountains and close in, seen from above, the camera never enters a mountain; runs stay while zooming out; what is tapped goes to the middle
        async def moving():
            p = await page(700)
            await p.evaluate("""()=>{const cv=__fv4.map.getCanvas(),R=()=>new Promise(r=>requestAnimationFrame(r)),T=P=>P.map(([x,y],i)=>new Touch({identifier:i,target:cv,clientX:x,clientY:y})),ev=(k,L,C)=>cv.dispatchEvent(new TouchEvent(k,{bubbles:true,cancelable:true,touches:L,targetTouches:L,changedTouches:C||L}));
              window.FINGERS=async(f,n)=>{ev('touchstart',T(f(0)));for(let i=1;i<=n;i++){await R();ev('touchmove',T(f(i/n)))}await R();ev('touchend',[],T(f(1)))}}""")
            o = await p.evaluate("""async()=>{const m=__fv4.map,W=t=>new Promise(r=>setTimeout(r,t)),out=[],E=1.35;let L=[...__DB.byId.values()].filter(f=>f.kind==='lift'&&f.coords.length>1),best=null;for(const f of L.slice(0,80)){const a=f.coords[0],b=f.coords[f.coords.length-1],x=await __chk.elevAt(a),y=await __chk.elevAt(b);if(x!=null&&y!=null&&(!best||Math.abs(x-y)>best.d))best={d:Math.abs(x-y),lo:x<y?a:b,hi:x<y?b:a}}if(!best)return ['no lift with heights'];
              m.jumpTo({center:best.lo,zoom:14.2,pitch:0});await W(3000);for(let i=0;i<14;i++){const p=m.project(best.hi),x=p.x-195,y=p.y-350,d=Math.hypot(x,y);if(d<25)break;const k=Math.min(1,260/d);await FINGERS(t=>[[195-x*k*(t-.5),350-y*k*(t-.5)]],5)}for(let i=0;i<4;i++)await FINGERS(t=>{const r=40+160*t;return [[195-r*.5,350-r],[195+r*.5,350+r]]},8);await W(3000);
              const t=m.transform,c=t.getCameraLngLat(),e=await __chk.elevAt([c.lng,c.lat]),h=Math.round(t.getCameraAltitude()/E-e);if(m.getZoom()<15.5)out.push('zooming in did not work: '+m.getZoom().toFixed(1));if(h<250)out.push('the camera is '+h+' m above the ground at the top of a lift');return out}"""); lst('view.no-dive', 'Zooming in flat never enters the mountain', o, 0, None, cfg)
            o = await p.evaluate("""async()=>{const m=__fv4.map,W=t=>new Promise(r=>setTimeout(r,t)),q=__chk.PLACES[0],n=()=>new Set(m.queryRenderedFeatures({layers:['u-lines']}).map(f=>f.properties.fid)).size;if(!m.getLayer('u-lines'))return ['no coarse runs under the exact ones'];m.jumpTo({center:[q[2],q[3]],zoom:15,pitch:0});await W(5000);for(let i=1;i<=14;i++){m.jumpTo({zoom:15-i*.25});await new Promise(r=>requestAnimationFrame(r))}const a=n();await W(6000);const b=n();return !b?['no runs at all']:a<b*.9?['only '+a+' of '+b+' runs and lifts are there at once']:[]}"""); lst('view.runs-stay', 'Runs and lifts stay on the map while zooming out', o, 0, None, cfg)
            o = await p.evaluate("""async()=>{const m=__fv4.map,W=t=>new Promise(r=>setTimeout(r,t)),out=[],H=innerHeight,X=(50+390-90)/2,Y=(110+H-Math.round(H*.42+30))/2,D=[...__DB.byId.entries()];
              const mid=c=>{let a=[1e9,1e9],b=[-1e9,-1e9];for(const q of c){const p=m.project(q);a=[Math.min(a[0],p.x),Math.min(a[1],p.y)];b=[Math.max(b[0],p.x),Math.max(b[1],p.y)]}return [(a[0]+b[0])/2,(a[1]+b[1])/2]};
              for(const kind of ['lift','piste','resto']){let ok=null;for(const [id,f] of D.filter(([i,f])=>f.kind===kind&&!f.area&&(kind!=='resto'||f.ski)&&(kind!=='piste'||f.tags['piste:type']==='downhill')&&(kind==='resto'||f.coords.length>2)).filter((x,i)=>i%7===0).slice(0,5)){
                const at=f.coords[Math.floor(f.coords.length/2)];document.getElementById('sheetClose').click();m.jumpTo({center:at,zoom:15,pitch:0});m.panBy([-110,-190],{duration:0});await W(2500);const p=m.project(at),before=document.getElementById('sheetTitle').textContent;m.fire('click',{point:p,lngLat:m.unproject(p),originalEvent:{}});await W(1500);for(let i=0,c=0,z='';i<240&&c<4;i++){await W(250);const k=m.isMoving()+m.getCenter().toString()+m.getZoom();c=!m.isMoving()&&k===z?c+1:0;z=k}/* until the flight has ended: a slow computer needs longer */
                if(!document.getElementById('sheet').classList.contains('open'))continue;const hl=m.getSource('hl')&&m.getSource('hl')._data,g=((hl&&(hl.geojson||hl))||{features:[]}).features.flatMap(z=>z.geometry.type==='Point'?[z.geometry.coordinates]:z.geometry.coordinates);if(!g.length)continue;const c=mid(g);ok=Math.hypot(c[0]-X,c[1]-Y)<70;if(!ok)out.push(kind+' '+(f.tags.name||id)+' lies '+Math.round(Math.hypot(c[0]-X,c[1]-Y))+' px from the middle');break}
                if(ok===null)out.push('no '+kind+' could be tapped')}return out}"""); lst('view.tap-centre', 'What is tapped on the map moves to the middle of the screen', o, 0, None, cfg)
            o = await p.evaluate("""async()=>{const m=__fv4.map,W=t=>new Promise(r=>setTimeout(r,t)),out=[],P=__chk.PLACES,all=()=>['piste','lift'].map(l=>{const v=m.getPaintProperty(l,'line-opacity');return Array.isArray(v)?v[v.length-1]:v}),was=JSON.stringify(all());document.getElementById('sheetClose').click();await __plan({ll:[P[1][2],P[1][3]]},P[1][0],[P[0][2],P[0][3]]);await W(1500);if(!__nav.route||!__nav.route.steps.length)return ['no route to try it on'];
              __nav.startNav(false);await W(800);if(all().some(v=>!(v<.5)))out.push('other runs and lifts are as strong as the route');for(const l of ['piste','lift','piste-casing','piste-glow'])if(typeof m.getPaintProperty(l,'line-opacity')!=='number')out.push(l+' goes pale only after the map is cut anew');if(!m.getLayer('route')||(m.getPaintProperty('route','line-opacity')??1)<1)out.push('the route itself is pale');if(__cab.on){const need=[...new Set(__nav.route.steps.filter(s=>s.kind==='lift'&&__cab.cabs.has(s.fid)).map(s=>s.fid))],A=__cab.cabData(()=>[0,0,0]),al=[];for(let i=11;i<A.length;i+=13)al.push(A[i]);if(need.some(f=>!__cab.hot.includes(f)))out.push('a lift of the route does not stand out');if(need.length&&al[al.length-1]!==1)out.push('the lifts of the route are pale');if(!(Math.min(...al)<.5)||!(al[0]<.5))out.push('the other lifts are as strong as the route')}document.getElementById('navX').click();await W(800);if(JSON.stringify(all())!==was)out.push('runs stay pale after the navigation');return out}"""); await p.context.close(); lst('nav.stands-out', 'While navigating only the route stands out', o, 0, None, cfg)
        # the snowman: understands the questions, tells the truth about what is near, says when he doesn't know, an emergency goes straight to the help page, an alert is never under him
        async def asking():
            p = await page(700); at = await p.evaluate("()=>[__chk.PLACES[0][2],__chk.PLACES[0][3]]"); await p.context.close()
            p = await page(700, dict(longitude=at[0], latitude=at[1], accuracy=6), 'he')
            o = await p.evaluate("""async()=>{const W=t=>new Promise(r=>setTimeout(r,t)),$=i=>document.getElementById(i),out=[];if(!$('snow')||!window.__ask)return ['there is no snowman'];
              const Q={wc:['איפה השירותים הקרובים?','יש פה שירותים','where is the nearest toilet'],food:['איפה אפשר לאכול?','אני רעב','הבר הכי קרוב'],open:['מה פתוח היום?','האם המסלול כבר סגור'],back:['מתי צריך לחזור?','מתי המעלית האחרונה'],friends:['איפה החברים שלי?'],wx:['מה מזג האוויר מחר?','כמה קר למעלה'],ava:['מה סכנת המפולות'],sos:['נפצעתי','חבר שלי שבר את הרגל','I am hurt'],clinic:['אני צריך רופא','כואבת לי הברך'],where:['איפה אני?'],run:['מסלול כחול קרוב'],lift:['איפה המעלית הכי קרובה','היי, איפה המעלית?'],hello:['שלום','היי','בוקר טוב'],thanks:['תודה רבה'],close:['מתי המעליות נסגרות?','עד מתי הרכבל פתוח','when do the lifts close'],meet:['איך קובעים נקודת מפגש?','איפה ניפגש'],nav:['איך מנווטים למקום?'],cams:['יש מצלמות?'],right:['למי יש זכות קדימה','who has the right of way'],pass:['איך עוקפים מישהו'],stop:['איפה מותר לעצור?'],join:['איך נכנסים למסלול'],signs:['מה אומר השלט הצהוב?'],rules:['מה הכללים על המסלול'],none:['איזה מגפיים כדאי לקנות?','כמה עולה סקי פס','כבר מאוחר','who won the world cup']};
              for(const w of ['סיביי','סיביז','סיבייה']){const g=__ask.intent('איך מגיעים ל'+w);if(g[0]!=='place'||g[1][0]!=='Siviez')out.push('“'+w+'” is not understood as Siviez')}for(const k in Q)for(const q of Q[k]){const g=__ask.intent(q)[0];if(g!==k)out.push('“'+q+'” was understood as '+g+', not '+k)}
              const last=()=>[...document.querySelectorAll('#askLog .a')].pop(),say=async q=>{await __ask.say(q);await W(300);return last()};
              $('btnMe').click();for(let i=0;i<40&&!document.querySelector('.fm.me');i++)await W(300);
              const M=__fv4.map,moving=()=>[...document.querySelectorAll('#snow,#snow *')].some(e=>e.getAnimations().some(a=>a.playState==='running'));for(let i=0;i<40&&M.isMoving();i++)await W(200);let live=false;for(let i=0;i<150&&!live;i++){await W(100);live=moving()}if(!live)out.push('the snowman shows no sign of life in 15 s');
              for(const d of __snow.all){const did=__snow.do(d);if(!moving())out.push('the snowman does not move: '+d+(did?'':' (the map was still moving)'));await W(90)}M.panBy([90,0],{duration:900});if(moving()||__snow.do('hop')||moving())out.push('the snowman moves while the map moves');for(let i=0;i<30&&M.isMoving();i++)await W(100);$('snow').click();await W(400);if(!$('askBox'))return [...out,'a tap on the snowman opens nothing'];
              const b=$('askBox').getBoundingClientRect();if(b.left<0||b.right>innerWidth||b.top<0||b.bottom>innerHeight)out.push('the panel leaves the screen');
              const a=await say('איפה השירותים הקרובים?'),r=a.querySelector('[data-wc]'),P=__chk.PLACES[0],D=__haz.TOILETS.map(w=>__chk.dist([P[2],P[3]],[w[1],w[2]]));if(!r)out.push('no toilets in the answer');else if(D[+r.dataset.wc]>Math.min(...D)+60)out.push('the first toilet is not the nearest');if(!a.querySelector('[data-nav]'))out.push('no way to the toilets is offered');
              const u=await say('איזה מגפיים כדאי לקנות?');if(!/לא יודע/.test(u.textContent)||!u.querySelector('[data-ask]'))out.push('does not say that he does not know');
              for(const q of ['מתי צריך לחזור?','מה פתוח היום?','איפה אני?','מה סכנת המפולות'])if((await say(q)).textContent.trim().length<8||/השתבש/.test(last().textContent))out.push('no answer to “'+q+'”');
              for(const e of document.querySelectorAll('#askLog *'))if(!e.closest('[data-raw]')&&!e.children.length&&/[a-z]{3,} [a-z]{2,} [a-z]{2,}/.test(e.textContent))out.push('not translated: “'+e.textContent.slice(0,60)+'”');
              $('askX').click();$('snow').click();await W(200);if(document.querySelectorAll('#askLog [data-ask]').length!==5)out.push('he does not open with four questions and a way to more');document.querySelector('#askLog [data-ask=all]').click();await W(300);const ids=[...document.querySelectorAll('#askLog [data-ask]')].map(e=>e.dataset.ask);if(ids.length!==Object.keys(__ask.q).length||new Set(ids).size!==ids.length)out.push('the list of all questions is not complete: '+ids.length);
              for(const e of document.querySelectorAll('#askLog [data-ask]')){const r=e.getBoundingClientRect(),z=$('askLog').getBoundingClientRect();if(r.left<z.left||r.right>z.right||r.height<44)out.push('the question “'+e.textContent+'” does not fit')}
              for(const id of ids){if(!document.querySelector('#askLog [data-ask="'+id+'"]')){$('askX').click();$('snow').click();document.querySelector('#askLog [data-ask=all]').click();await W(60)}const e=document.querySelector('#askLog [data-ask="'+id+'"]');if(!e){out.push('no button for '+id);continue}const t=e.textContent,g=__ask.intent(t);if(g[0]!==(id==='accident'?'sos':__ask.q[id][0]))out.push('the button “'+t+'” written by hand is understood as '+g[0]);e.click();for(let i=0;i<70&&(!last()||last().textContent.trim().length<8||/^(רגע|One moment)/.test(last().textContent.trim()));i++)await W(100);await W(60);const x=last()?.textContent||'';if(x.trim().length<8||/השתבש|לא יודע[.] בזה/.test(x))out.push('no answer to the button “'+t+'”');if(/[a-z]{3,} [a-z]{2,} [a-z]{2,}/.test([...last().querySelectorAll('p,.askchips button')].filter(n=>!n.closest('[data-raw]')).map(n=>n.textContent).join('|')))out.push('not translated: the answer to “'+t+'”');
                if(id==='close'&&/נסגרה/.test(last().querySelector('.row')?.textContent||'')&&last().querySelector('[data-nav]'))out.push('offers the way to a lift that has closed');const nx=last().querySelectorAll('.asknext [data-ask]').length;if(['sos','clinic','accident'].includes(id)?nx:nx!==3)out.push('after “'+t+'” there are '+nx+' next questions')}
              const rp=Object.keys(__ask.q).filter(k=>['right','pass','stop','join'].includes(k));for(const k of rp){await say(document.documentElement.lang&&{right:'למי יש זכות קדימה?',pass:'איך עוקפים?',stop:'איפה מותר לעצור?',join:'איך נכנסים למסלול?'}[k]);const g=last().querySelector('svg.rpic')?.getBoundingClientRect(),z=$('askLog').getBoundingClientRect();if(!g||g.width<200||g.left<z.left||g.right>z.right)out.push('no drawing for the rule '+k)}
              if((await say('עשרת הכללים של FIS')).querySelectorAll('.rules li').length!==10)out.push('not ten rules');
              {const R=(q,k)=>{const g=__ask.intent(q)[0];if(g!==k)out.push('“'+q+'” is understood as '+g)};for(const q of ['נשבר לי הסקי','המקל שלי נשבר','איפה אפשר לשכור ציוד?','הנעל שלי לוחצת','where can I rent skis'])R(q,'rent');for(const q of ['נשברה לי היד','נשבר לי הסקי ונפצעתי','שבר את הרגל עם הסקי','נשבר לי הסקי ואני מדמם','נשברה לי הקסדה'])R(q,'sos')}
              $('askX').click();$('brand').click();if(!$('btnRules').offsetHeight)out.push('rules and signs are not in the menu');$('btnRules').click();await W(300);{const B=$('sheetBody'),S=[...B.querySelectorAll('[data-sign]')],T=new Set();if(S.length!==__signs.length)out.push('signs are missing on the page of the rules');for(const b of S){b.click();T.add(B.querySelector('.signsays').textContent.trim())}if(T.size!==S.length)out.push('a sign on the page of the rules is not explained');B.querySelector('[data-rtab=how]').click();if(B.querySelectorAll('svg.rpic').length!==4||!B.querySelector('[data-go=btnSos]'))out.push('a rule has no drawing, or no way to the emergency page');B.querySelector('[data-rtab=fis]').click();if(B.querySelectorAll('.rules li').length!==10)out.push('not ten rules on the page of the rules')}$('sheetClose').click();await W(200);$('snow').click();await W(200);
              await say('מה אומר השלט הזה?');const sg=[...document.querySelectorAll('#askLog [data-sign]')],told=new Set();if(sg.length!==__signs.length||sg.length<5)out.push('signs are missing: '+sg.length);
              for(const b of sg){b.click();await W(70);const t=document.querySelector('#askLog .signsays').textContent.trim(),r=b.getBoundingClientRect(),z=$('askLog').getBoundingClientRect();told.add(t);if(t.length<12||/[a-z]{3}/.test(t+b.textContent)||b.getAttribute('aria-pressed')!=='true'||document.querySelectorAll('[data-sign][aria-pressed=true]').length!==1||r.width<60||r.left<z.left||r.right>z.right||b.scrollWidth>b.clientWidth+1)out.push('the sign “'+b.textContent+'” is not explained properly')}if(told.size!==sg.length)out.push('two signs say the same');
              $('askX').click();$('snow').click();document.querySelector('#askLog [data-ask=all]').click();await W(100);document.querySelector('[data-ask=accident]').click();await W(300);if(!last().querySelector('.btn[data-go=btnSos]'))out.push('no way to the emergency page from the accident rules');
              const sb=document.querySelector('#askForm button');if(!sb||sb.offsetWidth)out.push('the send button is missing, or there before anything is written');$('askIn').value='תודה';if(!sb.offsetWidth)out.push('no send button after writing');$('askIn').focus();sb.click();await W(400);if(document.activeElement===$('askIn')||[...document.querySelectorAll('#askLog .q')].pop()?.textContent!=='תודה')out.push('the send button does not send');
              await say('שלום');await say('תודה');if(document.querySelectorAll('#askLog .q').length!==1||document.querySelectorAll('#askLog .a').length!==1)out.push('old questions stay in the panel after a new one');
              const V=visualViewport,H=innerHeight,ob=$('askIn'),t0=$('askBox').getBoundingClientRect().top;ob.focus();for(const [top,ih] of [[0,H],[180,H],[180,H-330]]){Object.defineProperty(V,'height',{value:H-330,configurable:true});Object.defineProperty(V,'offsetTop',{value:top,configurable:true});Object.defineProperty(window,'innerHeight',{value:ih,configurable:true,writable:true});V.dispatchEvent(new Event('resize'));await W(60);
                const r=$('askBox').getBoundingClientRect(),i=ob.getBoundingClientRect();if(Math.abs(r.top-t0)>1||r.bottom>H-329||i.bottom>H*.4)out.push('the keyboard hides a part of the panel (page moved by '+top+')')}
              delete V.height;delete V.offsetTop;window.innerHeight=H;ob.blur();await W(150);
              if(getComputedStyle($('sheetHead')).userSelect!=='none')out.push('dragging a window marks its words');
              const h=await say('<img src=x onerror=window.HACK=1>');if(document.querySelector('#askLog img')||window.HACK)out.push('a question can run as a program');
              const s=await say('נפצעתי'),g=s.querySelector('[data-go=btnSos]');if(!g)out.push('an injury does not lead to the emergency page');else{g.click();await W(700);if($('ask')||!$('sheet').classList.contains('open')||!document.querySelector('#sheetBody a[href="tel:144"]'))out.push('the emergency page did not open')}
              $('sheetClose').click();$('snow').click();await W(300);$('btnWx').onclick();await W(600);if($('ask'))out.push('the panel stays above a sheet that opens');return out}"""); await p.context.close()
            c = await b.new_context(viewport={'width': 375, 'height': 667}); p = await c.new_page(); await p.goto(url)
            try: await p.wait_for_function("()=>{const k=document.querySelector('#sheet.open>.peeker');if(!k)return false;const r=k.getBoundingClientRect();return r.top>=0&&r.width>50&&r.bottom<innerHeight}", timeout=30000)
            except Exception: o.append('a new user is not welcomed by the snowman')
            await c.close(); lst('ask.snowman', 'The snowman answers correctly, and says when he doesn’t know', o, 0, None, cfg)
        # after an upload the phone shows the new version at the first opening, and the update button brings it at the first press
        async def updating():
            now = {'v': 901}
            class V(Q):
                def do_GET(s):
                    f = s.path.split('?')[0].split('#')[0]; f = 'index.html' if f == '/' else f[1:]
                    if s.path.startswith('/index.html'): s.send_response(308); s.send_header('location', '/'); s.send_header('content-length', '0'); s.end_headers(); return   # like Cloudflare
                    if f not in ('index.html', 'app.js'): return super().do_GET()
                    t = open(os.path.join(site, f), encoding='utf-8').read(); t = re.sub(r'app\.js\?v=\d+', f"app.js?v={now['v']}", t) if f == 'index.html' else re.sub(r'''&&\s*(?:location\.protocol\s*===\s*["']https:["']|["']https:["']\s*===\s*location\.protocol)''', '', t, count=1)   # saved copies are normally kept only on https
                    d = t.encode(); s.send_response(200); s.send_header('content-type', 'text/html; charset=utf-8' if f == 'index.html' else 'text/javascript'); s.send_header('content-length', str(len(d))); s.end_headers(); s.wfile.write(d)
            sv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), V); threading.Thread(target=sv.serve_forever, daemon=True).start(); u = f'http://localhost:{sv.server_port}/'; o = []
            c = await b.new_context(viewport={'width': 390, 'height': 300}); await c.add_init_script("localStorage.setItem('fv4_welcomed2','true');localStorage.setItem('fv4_toured','true')")
            ver = "+[...document.scripts].map(s=>s.src).find(s=>/app\\.js/.test(s)).split('v=')[1]"
            async def reach(p, v):   # gives a slow computer time, stops as soon as it is there
                for _ in range(60):
                    try:
                        if await p.evaluate(ver) == v: return True
                    except Exception: pass   # the page is just opening again
                    await p.wait_for_timeout(500)
                return False
            p = await c.new_page(); await p.goto(u); await p.wait_for_function('navigator.serviceWorker.controller', timeout=60000); await p.wait_for_timeout(1500); await p.close()
            now['v'] = 902; p = await c.new_page(); await p.goto(u)
            if not await reach(p, 902): o.append('the first opening after an upload still shows the old version')
            await p.wait_for_timeout(1500); now['v'] = 903; await p.evaluate("()=>{document.getElementById('btnSet').click();document.getElementById('stCheck').click()}")
            if not await reach(p, 903): o.append('the update button brings back the old version')
            # a saved page that came through a detour must still open (an iPhone showed "Response served by service worker has redirections")
            for name, js in (('after the page was fetched as index.html', "async()=>{await (await fetch('index.html')).text();await new Promise(r=>setTimeout(r,1500))}"),
                             ('with a broken copy left by version 88-90', "async()=>{const r=await fetch('index.html?fresh=1');if(!r.redirected)throw 'no detour';for(const k of await caches.keys())if(k.startsWith('fv4-app'))await (await caches.open(k)).put(location.origin+'/',r)}")):
                try:
                    await p.evaluate(js); await p.close(); p = await c.new_page(); await p.goto(u); await p.wait_for_function('navigator.serviceWorker.controller&&document.getElementById("map")', timeout=30000); await p.wait_for_timeout(1500)
                except Exception as e: o.append('the app does not open ' + name + ': ' + str(e).splitlines()[0][:90]); p = await c.new_page(); await p.goto(u.replace('localhost', '127.0.0.1'))
            await c.close(); sv.shutdown(); lst('screen.update', 'A new version is there at the first opening', o, 0, None, cfg)
        async def joining():   # a friend's invite on an Android phone, opened twice as from a saved icon
            c = await b.new_context(viewport={'width': 390, 'height': 604}, has_touch=True, is_mobile=True, service_workers='block', user_agent='Mozilla/5.0 (Linux; Android 15; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36'); o = []
            await c.add_init_script("localStorage.setItem('fv4_welcomed2','true');localStorage.setItem('fv4_toured','true')"); link = url.split('#')[0] + '#j=' + 'a' * 22 + '.' + 'B' * 87
            has = lambda p, i: p.evaluate("i=>!!document.getElementById(i)&&document.getElementById('sheet').classList.contains('open')", i)
            async def until(p, js):
                try: await p.wait_for_function(js, timeout=60000); return True
                except Exception: return False
            p = await c.new_page(); await p.goto(link)
            if not await until(p, "document.getElementById('noJoin')&&document.getElementById('sheet').classList.contains('open')"): o.append('an invite does not open the joining screen')
            if await p.evaluate("location.hash"): o.append('the invite stays in the address, so a saved icon opens it every time')
            if not await until(p, "document.getElementById('a2hs')"): o.append('Android is not offered to install the app')
            await p.close(); p = await c.new_page(); await p.goto(link); await until(p, "window.__fv4&&__fv4.map.loaded()&&document.getElementById('a2hs')"); await p.wait_for_timeout(5000)
            if await has(p, 'noJoin'): o.append('the same invite opens by itself again')
            await p.evaluate("document.getElementById('friendsBtn').click()"); await p.wait_for_timeout(600)
            if not await has(p, 'noJoin'): o.append('the invite is lost: Friends does not offer to join')
            else:
                await p.evaluate("document.getElementById('noJoin').click()"); await p.wait_for_timeout(600); await p.evaluate("document.getElementById('friendsBtn').click()"); await p.wait_for_timeout(600)
                if await has(p, 'noJoin') or not await has(p, 'jlink'): o.append('an invite cannot be declined')
            await c.close(); lst('friends.invite', 'An invite opens once, waits behind Friends and can be declined; Android is offered to install', o, 0, None, cfg)
        if os.environ.get('RC_TEST_UPDATE'): await {'1': updating, '3': asking, '4': saved_map, '5': joining}.get(os.environ['RC_TEST_UPDATE'], moving)(); await b.close(); srv.shutdown(); return
        if cfg.get('_only_routes') and os.environ.get('RC_TEST_MARKS'): await (heights if os.environ['RC_TEST_MARKS'] == '2' else marks)(); await b.close(); srv.shutdown(); lst('screen.errors', 'No program errors', errs, 0, None, cfg); return   # only for selftest.py
        if part in (0, 1):   # part 1: routes, 3D view, taps, search, tour
            p = await page(300); o = await p.evaluate('(' + open(HERE + '/page.js', encoding='utf-8').read().split('\n', 1)[1].strip() + ')(1)'); await p.context.close(); B = o['bad']; n = o['counts']
            S = o['status']
            if S:
                for k, t in (('lifts', 'lift'), ('runs', 'run')):
                    left = S[k+'Left']; acc = cfg.get('accepted', {}).get('status.'+k, {}); new = [x for x in left if not any(a in x for a in acc)]
                    rec('status.'+k, f'Official {t} list matches the map', len(new) <= S[k]*(1-L[k+'_matched']), f'{S[k]-len(left)} of {S[k]} matched' + (f', {len(left)-len(new)} accepted with a reason' if len(new) != len(left) else ''), new)
            else: rec('status.lifts', 'Official lift list matches the map', None, 'no official status source yet')
            lst('route.places', 'A route between every two places', o['noPair'], 0, o['pairs'], cfg)
            lst('route.gaps', 'Routes have no jumps', B['gap'], 0, None, cfg); lst('route.online', 'Routes stay on mapped runs and lifts', B['off'], 0, None, cfg)
            lst('route.level', 'Never a harder run without saying so', B['level'], 0, None, cfg); lst('route.numbers', 'Lengths are real numbers', B['number'], 0, None, cfg)
            lst('route.end', 'Routes end where the app says', B['end'], 0, None, cfg); lst('route.closed', 'A closed lift is never used', B['closed'], 0, o['closedTried'], cfg)
            if o['elev']: lst('height.uphill', 'Nobody is sent uphill on skis', B['uphill'], 0, None, cfg); lst('height.lifts', 'Lifts go up', o['dir']['L'], 0, o['dir']['n'], cfg)
            else: rec('height.uphill', 'Nobody is sent uphill on skis', None, 'the height data could not be reached from this computer'); rec('height.lifts', 'Lifts go up', None, 'same reason')
            lst('reach.lifts', 'Every lift can be reached', o['liftNo'], 0, n['lifts'], cfg); lst('reach.runs', 'Runs can be reached', o['runNo'], int(n['runs']*L['run_unreachable']), n['runs'], cfg)
            lst('reach.restaurants', 'Mountain restaurants can be reached', o['restoNo'], int(n['restos']*L['resto_unreachable']), n['restos'], cfg)
            lst('reach.home', 'From every lift there is a way back to a village', o['stuck'] if not o['homeless'] else ['no village in the list of places'], 0, n['lifts'], cfg)

            if o['elev']:
                p = await page(700); V = await p.evaluate('''async()=>{const m=__fv4.map,W=t=>new Promise(r=>setTimeout(r,t)),out=[];m.painter.render=()=>{};let seen=0;
                  const clr=()=>{const t=m.transform,g=m.terrain.getElevationForLngLatZoom(t.getCameraLngLat(),t.zoom);if(g>0)seen++;return t.getCameraAltitude()-g};
                  for(const q of __chk.PLACES)for(const [z,pi,b] of [[16.5,70,0],[16,65,120],[16.5,60,240]]){m.jumpTo({center:[q[2],q[3]],zoom:z,pitch:pi,bearing:b});await W(1500);let min=1e9;
                    for(let i=0;i<50;i++){m.panBy([Math.sin(i/9)*12,-28],{duration:0},{originalEvent:{}});min=Math.min(min,clr());if(i%6==0)await W(60)}if(min<25)out.push(q[0]+': '+Math.round(min)+' m above the ground')}
                  return seen>100?out:null}'''); await p.context.close()
                if V is None: rec('view.camera', 'Zoomed in, the view never dives into the mountain', None, 'the 3D terrain did not load')
                else: lst('view.camera', 'Zoomed in, the view never dives into the mountain', V, 0, None, cfg)
                p = await page(700); V = await p.evaluate('''async()=>{const m=__fv4.map,W=t=>new Promise(r=>setTimeout(r,t)),out=[];m.painter.render=()=>{};await W(1500);const cam=()=>{const c=m.transform.getCameraLngLat();return [c.lng*77200,c.lat*111320,m.transform.getCameraAltitude()]};
                  for(const q of __chk.PLACES){m.flyTo({center:[q[2],q[3]],zoom:15,pitch:58,duration:1500,essential:true});await new Promise(r=>m.once('moveend',r));const a=cam();await W(1200);const b=cam(),d=Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);if(d>40)out.push(q[0]+': the view moves '+Math.round(d)+' m after landing')}return out}'''); await p.context.close()
                lst('view.landing', 'Flying to a place ends without a jump', V, 0, None, cfg)
            else: rec('view.landing', 'Flying to a place ends without a jump', None, 'same reason'); rec('view.camera', 'Zoomed in, the view never dives into the mountain', None, 'same reason')
            if cfg.get('_only_routes') and os.environ.get('RC_TEST_HEBREW'): await hebrew(o['at'])
            if cfg.get('_only_routes') and os.environ.get('RC_TEST_SOS'): await sos_tour()
            if cfg.get('_only_routes') and os.environ.get('RC_TEST_PLACES'): await places(); await opening()
            if cfg.get('_only_routes'): await b.close(); srv.shutdown(); return
        p = await page()
        T = await p.evaluate("""(()=>{const o=[];for(const [id,f] of __DB.byId){const n=f.tags['piste:name']||f.tags.name;if(!n)continue;if(f.kind==='resto'&&f.ski)o.push(['resto',n,f.coords[0]]);
          if(f.kind==='piste'&&!f.area&&f.coords.length>4&&f.tags['piste:type']==='downhill')o.push(['run',n,f.coords[f.coords.length>>1]]);if(f.kind==='lift'&&__chk.NAV_LIFTS.has(f.ltype))o.push(['lift',n,f.coords[f.coords.length>>1]])}return o})()""")
        rnd = random.Random(7); pick = [x for k, c in (('lift', 7), ('run', 8), ('resto', 5)) for x in rnd.sample([t for t in T if t[0] == k], min(c, sum(t[0] == k for t in T)))]
        if part in (0, 1):
            await p.evaluate("(()=>{const b=document.getElementById('btn3d');if(b.textContent.includes('3D'))b.click()})()"); await p.wait_for_timeout(900); miss = []
            for kind, name, ll in pick:
                await p.evaluate("l=>{document.getElementById('sheetClose').click();__fv4.map.jumpTo({center:l,zoom:15.5,pitch:0,bearing:0})}", ll); await p.wait_for_timeout(1600)
                near = [t[1].lower() for t in T if DIST(t[2], ll) < 40 and t[0] == kind]; xy = await p.evaluate("l=>{const q=__fv4.map.project(l);return [q.x,q.y]}", ll); await p.touchscreen.tap(*xy); await p.wait_for_timeout(600)
                t = (await p.inner_text('#sheetTitle')).lower() if await p.evaluate("document.getElementById('sheet').classList.contains('open')") else ''
                if not t or not any(x[:8] in t or t[:8] in x for x in near): miss.append(f'{kind} “{name}” → {t or "nothing opened"}')
            lst('screen.taps', 'A tap opens exactly what was tapped', miss, int(len(pick)*(1-L['taps'])), len(pick), cfg)
            miss = []; await p.evaluate("document.getElementById('sheetClose').click()"); await p.click('#btnSearch'); await p.wait_for_timeout(500)
            for kind, name, _ in pick:
                await p.click(f'#stabs [data-tab={kind if kind != "run" else "piste"}]') if await p.locator(f'#stabs [data-tab={kind if kind != "run" else "piste"}]').count() else None
                await p.fill('#search', name); await p.wait_for_timeout(350)
                if name.lower()[:8] not in (await p.inner_text('#sres')).lower(): miss.append(f'{kind} “{name}”')
            lst('screen.search', 'Search finds what exists', miss, int(len(pick)*(1-L['search'])), len(pick), cfg)
            # the search always opens on Areas and finds runs and lifts from there too; SOS can be pressed on the map and while navigating
            o = await p.evaluate('''async name=>{const W=t=>new Promise(r=>setTimeout(r,t)),$=i=>document.getElementById(i),out=[];$('sheetClose').click();await W(500);$('btnSearch').click();await W(400);const s=document.querySelector('#stabs .sel');if(!s||s.dataset.tab!=='areas')out.push('the search does not open on Areas');
              $('search').value=name;$('search').dispatchEvent(new Event('input'));await W(400);if(!$('sres').textContent.toLowerCase().includes(name.toLowerCase()))out.push('from Areas, “'+name+'” is not found');$('sheetClose').click();await W(600);
              const top=async n=>{let h,b;for(let i=0;i<20;i++){b=$('btnSos').getBoundingClientRect();h=document.elementFromPoint(b.left+b.width/2,b.top+b.height/2);if(b.width&&h&&h.closest('#btnSos'))return;await W(100)}out.push('SOS is hidden or covered '+n+' for 2 seconds, by '+(h?(h.closest('[id]')||h).id||h.tagName:'nothing'))};await top('on the map');
              const N=['navTop','navBar'],was=N.map(i=>$(i).hidden);document.body.classList.add('navigating');for(const i of N)$(i).hidden=false;for(const c of [false,true]){$('navBar').classList.toggle('sim',c);await W(200);await top(c?'in a simulation':'while navigating')}
              document.body.classList.remove('navigating');$('navBar').classList.remove('sim');N.forEach((i,k)=>$(i).hidden=was[k]);return out}''', pick[0][1]); lst('screen.home', 'Search opens on Areas; SOS always within reach', o, 0, None, cfg); await p.context.close()
            p = await page(h=667); left = await p.evaluate('''async()=>{const W=t=>new Promise(r=>setTimeout(r,t)),out=[];document.getElementById('btnSet').click();await W(400);document.getElementById('stTour').click();await W(600);
              for(let i=0;i<30&&document.getElementById('tour');i++){const c=document.getElementById('tourCard').getBoundingClientRect(),h=document.getElementById('tourHole'),b=h.getBoundingClientRect(),n=document.getElementById('tourT').textContent;await W(350);const q=h.getBoundingClientRect();
                if(c.left<0||c.top<0||c.right>innerWidth||c.bottom>innerHeight)out.push(n+': the text leaves the screen');if(!h.className&&(q.width<30||q.top<c.bottom&&q.bottom>c.top&&q.left<c.right&&q.right>c.left))out.push(n+': the text covers the button');const s=document.querySelector('#tourCard .peeker'),k=s&&s.getBoundingClientRect();if(!s&&n!=='Ask me'||s&&(document.querySelectorAll('#'+s.querySelector('clipPath').id).length!==1))out.push(n+': the snowman is missing');if(k&&(k.width<50||k.top<0||!h.className&&q.top<k.bottom&&q.bottom>k.top&&q.left<k.right&&q.right>k.left))out.push(n+': the snowman leaves the screen or covers the button');document.getElementById('tourNext').click();await W(50)}
              if(document.getElementById('tour'))out.push('the tour does not end');return out}'''); await p.context.close(); lst('screen.tour', 'The tour points at real buttons and fits a small phone', left, 0, None, cfg)
        else: await p.context.close()
        if part in (0, 2): await hebrew(T[0][2]); await sos_tour(); await places(); await marks(); await heights()   # part 2: Hebrew, SOS, places, signs, hazards
        if part in (0, 4): await opening(); await updating(); await joining(); await moving(); await asking(); await saved_map()   # part 4: opening, updating, moving, the snowman, the saved map
        if part in (0, 3):   # part 3: bars, tidy map, first aid, smoothness, measuring
            p = await page(667); o = await p.evaluate("""async()=>{const $=i=>document.getElementById(i),I=['backBar','meetBar','speedo'];$('backTxt').textContent='A long text that needs several lines in the bar. '.repeat(3);$('meetTxt').textContent='Meet at a place with a rather long name · 14:30';for(const i of I)$(i).hidden=false;document.body.classList.add('two-bars');
              await new Promise(r=>setTimeout(r,500));const b=I.map(i=>$(i).getBoundingClientRect()),out=[];for(let i=0;i<2;i++)if(b[i+1].top<b[i].bottom)out.push(I[i]+' covers '+I[i+1]);return out}"""); await p.context.close(); lst('screen.bars', 'The bars at the top never cover each other or the speed', o, 0, None, cfg)
            # tidy map: stairs and loose nameless bits aren't drawn as runs, joining bits have no direction arrows of their own; names aren't placed anew in every frame
            p = await page(700); o = await p.evaluate("""()=>{const m=__fv4.map,f=m.getSource('osm')._data,F=(f.geojson||f).features,N=t=>t['piste:name']||t.name||t['piste:ref']||t.ref,out=[];for(const x of F){const p=x.properties,g=__DB.byId.get(p.fid);if(p.kind!=='piste'||p.down!==1||!g||N(g.tags))continue;if(g.tags.highway==='steps')out.push('stairs drawn as a run: '+p.fid);if(g.stub)out.push('loose end drawn as a run: '+p.fid)}return {out,lean:!!m.style.__lean&&m._fadeDuration===0,st:[...__DB.byId.values()].filter(g=>g.stairs).length,li:F.filter(x=>x.properties.link===1).length}}"""); await p.context.close()
            lst('screen.tidy', 'No stairs or loose bits drawn as runs', o['out'], 0, None, cfg); print('       ', o['st'], 'stairs,', o['li'], 'joining bits')
            rec('smooth.names', 'Names are not placed anew in every frame', o['lean'], 'five times a second while moving' if o['lean'] else 'the library changed – look at _updatePlacement in b.js')
            # first aid: every place in aid.json lies in the ski area, and the emergency page offers the rescue numbers
            p = await page(700); o = await p.evaluate("""async()=>{let A=[];try{const r=await fetch('aid.json');if(r.ok)A=(await r.json()).places}catch{}const out=[],OUT=['n10944507838','n10976347858','n12469084000'],gone=A.filter(a=>OUT.includes(a.id));A=A.filter(a=>!OUT.includes(a.id));let S;for(let i=0;A.length&&i<60&&!(S=__fv4.map.getSource('aid'));i++)await new Promise(r=>setTimeout(r,500));if(S){const d=S._data,F=(d.geojson||d).features;if(F.length!==A.length)out.push('on the map: '+F.length+' places instead of '+A.length);for(const a of gone)if(F.some(f=>f.geometry.coordinates[0]===a.x&&f.geometry.coordinates[1]===a.y))out.push('outside the ski area but shown: '+a.id)}else if(A.length)out.push('first-aid places are not on the map');for(const a of A){let d=1e9;for(const g of __DB.byId.values())for(const c of g.coords||[])d=Math.min(d,Math.hypot((c[0]-a.x)*77200,(c[1]-a.y)*111320));if(d>3000)out.push((a.n||a.k)+' '+a.id+': '+Math.round(d)+' m from the nearest run or lift')}
              document.getElementById('btnSos').click();await new Promise(r=>setTimeout(r,500));const t=[...document.querySelectorAll('#sheetBody a[href^="tel:"]')].map(e=>e.getAttribute('href').slice(4));if(t[0]!=='144'&&t[0]!=='112')out.push('the first number is '+t[0]);for(const x of t)if(!/^(\\+\\d{8,14}|\\d{3,4}|0900\\d{6})$/.test(x))out.push('strange number '+x);for(const e of document.querySelectorAll('#sheetBody [data-aid]')){const b=e.closest('.row').querySelector('b').textContent;if(!b.includes(' · ')&&!(A[+e.dataset.aid]||{}).n)out.push('no place name: '+(A[+e.dataset.aid]||{}).id)}return {out,n:A.length,t:t.length}}"""); await p.context.close()
            lst('sos.first-aid', 'First-aid places lie in the ski area and have a place name, rescue numbers are complete', o['out'], 0, None, cfg); print('       ', o['n'], 'first-aid places,', o['t'], 'numbers')
            # graphics memory: an iPhone stops drawing the map when it needs too much; and if that happens anyway, the map must come back by itself
            p = await page(700); o = await p.evaluate("""async()=>{const m=__fv4.map,W=t=>new Promise(r=>setTimeout(r,t)),R=m.painter.renderToTexture,out=[];if(!R)return null;m.painter.render=()=>{};
              const q=R.pool,n=q._size,mk=[];const a=q._createObject(0),b=q._createObject(1);const one=a.fbo.depthAttachment.get()===b.fbo.depthAttachment.get();const mb=Math.round((n+(one?1:n))*q._tileSize**2*4/1048576);
              const cache=Math.max(...Object.values(m.style.tileManagers).map(t=>t._maxTileCacheSize??999));return {mb,cache}}"""); await p.context.close()
            if o is None: rec('smooth.memory', 'The map stays small enough for a phone', None, 'no 3D terrain here')
            else: rec('smooth.memory', 'The map stays small enough for a phone', o['mb'] <= 320 and o['cache'] <= 20, f"terrain pictures at most {o['mb']} MB (limit 320), {o['cache']} spare tiles per layer")
            p = await page(700); bad = await p.evaluate("async()=>{const m=__fv4.map;m.jumpTo({center:[m.getCenter().lng+.01,m.getCenter().lat],zoom:14,pitch:50});window.OLD=1;window.C=m.getCenter().lng;m.getCanvas().getContext('webgl2').getExtension('WEBGL_lose_context').loseContext();await new Promise(r=>setTimeout(r,400));try{__cab.signsClear();__cab.closedSigns()}catch(e){return e.message}return ''}"); await p.wait_for_timeout(15000)
            o = await p.evaluate("()=>({old:!!window.OLD,lost:__fv4.map.getCanvas().getContext('webgl2').isContextLost(),z:__fv4.map.getZoom()})"); await p.context.close()
            rec('smooth.comes-back', 'If the phone takes the graphics away, the map returns to the same place', not o['old'] and not o['lost'] and abs(o['z']-14) < .3 and not bad, f"zoom {o['z']:.1f}, " + (bad + ', ' if bad else '') + ('still blank' if o['lost'] else 'map is back'))
            # smoothness: while fingers move the map, nothing may stop to ask the graphics chip a question
            p = await page(700); cd = await p.context.new_cdp_session(p)
            await p.evaluate('''()=>{const m=__fv4.map;window.RP=0;window.MV=0;m.on('move',()=>MV++);for(const G of [WebGLRenderingContext,WebGL2RenderingContext]){const o=G.prototype.readPixels;G.prototype.readPixels=function(...a){if(m.isMoving())RP++;return o.apply(this,a)}}
              const e=document.createElement('div');new maplibregl.Marker({element:e}).setLngLat(m.getCenter()).addTo(m)}''')
            await cd.send('Input.synthesizePinchGesture', {'x': 180, 'y': 350, 'scaleFactor': 2.5, 'relativeSpeed': 400, 'gestureSourceType': 'touch'}); n1 = await p.evaluate('RP')
            await p.evaluate('''()=>{const m=__fv4.map;for(let i=0;i<30;i++)m.panBy([6,4],{duration:0},{originalEvent:{}})}'''); mv, rpx = await p.evaluate('[MV,RP]'); await p.context.close()
            rec('smooth.no-waiting', 'Moving the map never waits for the graphics chip', mv > 25 and rpx <= 4, f'{rpx} waits in {mv} movements')
            # a car far from the resort must not count as riding; the same movement down a run must
            line = await (P0 := await page()).evaluate("(()=>{let b=null;for(const f of __DB.byId.values())if(f.kind==='piste'&&!f.area&&f.tags['piste:type']==='downhill'&&(!b||f.coords.length>b.length))b=f.coords;return b})()"); await P0.context.close()
            async def ride(shift, start=True):
                p = await page(geo={'longitude': line[0][0]+shift, 'latitude': line[0][1], 'accuracy': 5}); tap = lambda i: p.evaluate("i=>document.getElementById(i).click()", i); await tap('btnMe'); await p.wait_for_timeout(2500)
                if start: await tap('btnStats'); await p.wait_for_selector('#bMeasure', state='attached', timeout=60000); await p.wait_for_timeout(500); await tap('bMeasure'); await p.wait_for_timeout(500); await tap('sheetClose')
                a = list(line[0]); k = 0
                for _ in range(9):   # about 12 m every second along the line
                    left = 12
                    while left > 0 and k < len(line)-1:
                        d = DIST(a, line[k+1]); f = min(1, left/d) if d else 1; a = [a[0]+(line[k+1][0]-a[0])*f, a[1]+(line[k+1][1]-a[1])*f]; left -= min(left, d) if d else 0; k += f >= 1
                    await p.context.set_geolocation({'longitude': a[0]+shift, 'latitude': a[1], 'accuracy': 5}); await p.wait_for_timeout(1000)
                for i in range(30):   # a busy computer handles the last positions seconds late: wait for them, and where nothing may be counted look 6 s longer
                    if (await p.evaluate("__chk.stats.dist") > 40) if start and not shift else i >= 6: break
                    await p.wait_for_timeout(1000)
                r = await p.evaluate("[__chk.stats.dist, __chk.stats.max, document.getElementById('speedo').hidden]"); await p.context.close(); return r
            car, ski, idle = await ride(1.5), await ride(0), await ride(0, False)
            rec('stats.only-riding', 'Measured only after Start and on the mountain, not in the car', car[0] == 0 and car[1] == 0 and idle[0] == 0 and idle[2] and ski[0] > 40 and not ski[2], f'without Start {idle[0]:.0f} m, far away {car[0]:.0f} m, on a run {ski[0]:.0f} m, top {ski[1]} km/h')
            run = next(t for t in pick if t[0] == 'run'); q = [run[2][0]+0.0011, run[2][1]+0.0006]   # about 100 m beside a run
            p = await page(geo={'longitude': q[0], 'latitude': q[1], 'accuracy': 8}); await p.click('#btnMe'); await p.wait_for_timeout(1500); await p.click('#btnSos'); await p.wait_for_timeout(1500)
            try: la, lo = [float(x) for x in (await p.inner_text('#sosPos')).split(', ')]; e = DIST([lo, la], q); rec('sos.position', 'Emergency shows the real position, also off-piste', e <= L['sos_m'], f'{e:.1f} m off')
            except Exception as x: rec('sos.position', 'Emergency shows the real position, also off-piste', False, 'no position shown: ' + str(x)[:80])
        await b.close()
    srv.shutdown(); lst('screen.errors', 'No program errors', errs, 0, None, cfg)

# ---------- 4. what belongs to one resort only ----------
def resort_checks(cfg, app):
    s = open(app + '/app.js', encoding='utf-8').read(); h = open(app + '/index.html', encoding='utf-8').read(); v = int(re.search(r'app\.js\?v=(\d+)', h).group(1))
    rec('rule.up-to-date', 'This list of checks covers the newest app version', v <= REVIEWED_APP, f'app {v}, checks complete up to {REVIEWED_APP}')
    if os.path.basename(os.path.abspath(app)) != 'app': lst('own.packed', 'What is online is compressed, without explanations of the code', [n for n, t in (('app.js', s), ('sw.js', open(app + '/sw.js', encoding='utf-8').read()), ('index.html', h)) if re.search(r'^\s*(//|/\*|<!--)', t, re.M) or n == 'app.js' and t.count('\n') > 2500], 0, None, cfg)   # app/ is the readable source
    lst('own.address', 'The app does not need the old address, which will be closed', sorted(set(re.findall(r'[\w.]*github(?:usercontent)?\.(?:io|com)/[\w/.-]*4vallees[\w/.-]*', s + h))), 0, None, cfg)
    if cfg['app'] == 'patched':
        code = re.sub(r"const PLACES = \[.*?\n\];", '', s, flags=re.S); left = collections.Counter(re.findall(r'4 Vallées|Nendaz|Verbier|Veysonnaz|CH-4115|46\.13&longitude', code + h))
        lst('own.leftovers', 'Nothing in the app still belongs to another resort', [f'{k}: {n} places in the code' for k, n in left.items()], 0, None, cfg)
    if cfg['id'] == '4vallees': return
    for k, t in (('emergency', 'Rescue and clinic phone numbers'), ('avalanche', 'Avalanche bulletin region'), ('webcams', 'Webcam links'), ('weather', 'Weather point and heights'), ('signs', 'Signs on the runs (SIGNS in the app), from the resort’s own map or page'), ('licence', 'Permission to use the status data')):
        c = cfg.get('confirmed_by_hand', {}).get(k); rec('hand.'+k, t + ' checked against the official source', True if c else None, c or 'needs a look by hand')

def main():
    a = argparse.ArgumentParser(); a.add_argument('resort'); a.add_argument('--app', default=os.path.join(HERE, '..') if os.path.exists(os.path.join(HERE, '..', 'app.js')) else os.path.join(HERE, '..', '4vallees')); a.add_argument('--part', type=int, default=0, choices=[0, 1, 2, 3, 4], help='only a quarter of the screen checks, so that three computers can share them'); a.add_argument('--only-routes', action='store_true', help='skip the slower screen checks (never enough for a verdict)'); a.add_argument('--report', default=os.path.join(HERE, 'reports')); a = a.parse_args()
    cfg = json.load(open(a.resort, encoding='utf-8')); base = os.path.dirname(os.path.dirname(os.path.abspath(a.resort))); here = os.path.dirname(os.path.abspath(a.resort)); L = dict(DEFAULT, **cfg.get('limits', {}))
    rd = lambda p: json.load(open(p if os.path.isabs(p) else next(q for q in (os.path.join(here, p), os.path.join(base, p), os.path.join(a.app, p)) if os.path.exists(q)), encoding='utf-8'))
    cfg['_osm'] = rd(cfg['data']); cfg['_status'] = rd(cfg['status']) if cfg.get('status') else None
    cfg['_only_routes'] = a.only_routes; cfg['_part'] = a.part
    data_checks(cfg, L, cfg['_osm']['elements']); site = make_site(cfg, a.app)
    try: asyncio.run(app_checks(cfg, L, site))
    except Exception as e: rec('run.crash', 'The check ran to the end', False, repr(e)[:300])
    finally: shutil.rmtree(site, ignore_errors=True)
    resort_checks(cfg, a.app)
    if a.only_routes: rec('screen.skipped', 'Screen checks', None, 'skipped')
    f = [r for r in RES if r['ok'] is False]; u = [r for r in RES if r['ok'] is None]; verdict = 'FAIL' if f else 'NOT COMPLETE' if u else 'PASS'
    os.makedirs(a.report, exist_ok=True); json.dump(dict(resort=cfg['name'], when=datetime.datetime.now().isoformat(timespec='minutes'), verdict=verdict, results=RES), open(os.path.join(a.report, cfg['id'] + '.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(f"\n{cfg['name']}{', part ' + str(a.part) + ' of 4' if a.part else ''}: {verdict} – {len(RES)-len(f)-len(u)} passed, {len(f)} failed, {len(u)} not checked"); sys.exit(0 if verdict == 'PASS' else 1 if f else 2)
if __name__ == '__main__': main()
