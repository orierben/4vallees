# Reads the official Verbier 4Vallées live page (saved by the workflow) and writes status/status.json
import re, html, json, datetime, os, sys
src = 'status/raw/verbier.html'
if not os.path.exists(src) or os.path.getsize(src) < 50000:
    print('page missing or too small – keeping the previous status.json'); sys.exit(0)
h = open(src, encoding='utf-8', errors='ignore').read()
clean = lambda s: re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', s or ''))).strip()
heads = [(m.start(), clean(m.group(1))) for m in re.finditer(r'<h2[^>]*>(.*?)</h2>', h, re.S) if re.search(r'(Lifts|Slopes) in', m.group(1))]
lifts, slopes = [], []
for m in re.finditer(r'<section class="facility-item(.*?)</section>', h, re.S):
    s = m.group(1)
    g = lambda pat: (lambda x: clean(x.group(1)) if x else '')(re.search(pat, s, re.S))
    sec = [x for x in heads if x[0] < m.start()]
    if not sec: continue
    kind, sector = re.match(r'(Lifts|Slopes) in (.*)', sec[-1][1]).groups()
    name = g(r'facility-item__title">(.*?)</h3>')
    sub = g(r'facility-item__subtitle">(.*?)</div>')
    status = g(r'facility-item__status-text">(.*?)</span>').lower()
    hours = re.match(r'\s*([0-9]{1,2}:[0-9]{2}\s*-\s*[0-9]{1,2}:[0-9]{2})', g(r'class="col-md-4 col-5 times">(.*?)</div>') or '')
    if not name or status not in ('open', 'closed', 'in preparation'): continue
    item = {'name': name, 'sector': sector, 'status': status}
    if kind == 'Lifts': item.update(type=sub, hours=hours.group(1).replace(' ', '') if hours else ''); lifts.append(item)
    else: item.update(diff=sub); slopes.append(item)
last = re.search(r'Last status change\s*(?:<[^>]+>\s*)*([0-9]{2}\.[0-9]{2}\.[0-9]{4}\s+[0-9]{1,2}:[0-9]{2})', h)
if len(lifts) < 20 or len(slopes) < 20:
    print('page layout changed? only', len(lifts), 'lifts /', len(slopes), 'slopes – keeping the previous status.json'); sys.exit(0)
out = {'fetched': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'), 'changed': last.group(1) if last else '',
       'source': 'https://verbier4vallees.ch/en/useful-information/live-information-winter', 'lifts': lifts, 'slopes': slopes}
json.dump(out, open('status/status.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print('status.json:', len(lifts), 'lifts,', len(slopes), 'slopes, changed', out['changed'])
