"""세종시 아파트 TOP 10 - 데이터 서버 (Python 표준 라이브러리만 사용)

API 키는 .env 에서만 읽고 브라우저로 보내지 않습니다.
실행: python server.py  ->  http://localhost:8000
"""
import calendar
import hashlib
import json
import math
import mimetypes
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / 'docs'
CACHE = ROOT / 'cache'
CACHE.mkdir(exist_ok=True)

LAWD = '36110'          # 세종특별자치시
PYEONG = 3.305785
HISTORY_MONTHS = 24     # 단지 상세의 시세 추이 기간
MAX_MONTHS = 24         # 기간선택 최대 길이
OFFICE = (36.4850399, 127.2996146)   # 한누리대로 2016
HOUR, DAY = 3600, 86400


def load_env():
    env = {}
    p = ROOT / '.env'
    if p.exists():
        for line in p.read_text(encoding='utf-8-sig').splitlines():
            if '=' in line and not line.lstrip().startswith('#'):
                k, v = line.split('=', 1)
                env[k.strip()] = v.strip()
    return env


ENV = load_env()
KEY = os.environ.get('DATA_GO_KR_KEY') or ENV.get('DATA_GO_KR_KEY', '')
PORT = int(os.environ.get('PORT') or ENV.get('PORT') or 8000)


class ApiError(Exception):
    """사용자에게 보여도 되는 오류 (키가 든 URL은 절대 담지 않는다)"""


class NotApproved(ApiError):
    """공공데이터포털 활용신청이 안 된 서비스"""


# ---------------------------------------------------------------- 캐시
_mem = {}
_locks = defaultdict(threading.Lock)
_guard = threading.Lock()


def cached(key, ttl, fn):
    """메모리+파일 캐시. 갱신에 실패하면 이전 값을 그대로 쓴다."""
    with _guard:
        lock = _locks[key]
    with lock:
        now = time.time()
        hit = _mem.get(key)
        path = CACHE / (re.sub(r'[^0-9A-Za-z_-]', '_', key)[:60] + '_' +
                        hashlib.md5(key.encode()).hexdigest()[:8] + '.json')
        if hit is None and path.exists():
            try:
                hit = json.loads(path.read_text(encoding='utf-8'))
                _mem[key] = hit
            except (ValueError, OSError):
                hit = None
        if hit and now - hit['t'] < ttl:
            return hit['v']
        try:
            v = fn()
        except Exception:
            if hit:
                return hit['v']
            raise
        _mem[key] = {'t': now, 'v': v}
        try:
            path.write_text(json.dumps(_mem[key], ensure_ascii=False), encoding='utf-8')
        except OSError:
            pass
        return v


# ---------------------------------------------------------------- 외부 호출
def http(url, data=None, timeout=40, tries=3):
    last = '연결 실패'
    for n in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers={'User-Agent': 'apt-dashboard/1.0'})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode('utf-8', 'replace')
        except urllib.error.HTTPError as e:
            body = e.read().decode('utf-8', 'replace')
            if 'NOT_REGISTERED' in body or 'NO_OPENAPI_SERVICE' in body or 'ACCESS_DENIED' in body:
                raise NotApproved('활용신청이 필요한 API입니다')
            if 'LIMITED_NUMBER' in body:
                raise ApiError('공공데이터 API 일일 호출 한도를 넘었습니다')
            last = f'HTTP {e.code}'
        except Exception as e:
            last = type(e).__name__
        time.sleep(1 + 2 * n)
    raise ApiError(f'외부 데이터 호출에 실패했습니다 ({last})')


def gov(path, **params):
    q = urllib.parse.urlencode({'serviceKey': KEY, **params})
    return http(f'https://apis.data.go.kr/{path}?{q}')


def gov_json(path, **params):
    text = gov(path, **params)
    try:
        j = json.loads(text)
    except ValueError:
        raise ApiError('공공데이터 응답을 읽을 수 없습니다')
    return j.get('response', j)


def as_list(body):
    items = (body or {}).get('items') or []
    if isinstance(items, dict):
        items = items.get('item') or []
    return items if isinstance(items, list) else [items]


def num(s):
    try:
        return float(str(s).replace(',', '').strip())
    except (ValueError, AttributeError):
        return 0.0


# ---------------------------------------------------------------- 실거래가
def fetch_month(kind, ym):
    path = ('1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev' if kind == 'trade'
            else '1613000/RTMSDataSvcAptRent/getRTMSDataSvcAptRent')
    out, page = [], 1
    while True:
        root = ET.fromstring(gov(path, LAWD_CD=LAWD, DEAL_YMD=ym, numOfRows=1000, pageNo=page))
        if (root.findtext('.//resultCode') or '') not in ('000', '00'):
            raise ApiError('실거래가 API 오류: ' + (root.findtext('.//resultMsg') or '알 수 없음'))
        items = root.findall('.//item')
        for it in items:
            g = lambda k: (it.findtext(k) or '').strip()
            if kind == 'trade' and g('cdealType') == 'O':
                continue        # 계약 해제된 거래 제외
            if kind == 'trade':
                bon, bu = g('roadNmBonbun').lstrip('0'), g('roadNmBubun').lstrip('0')
                road = f"{g('roadNm')} {bon}{'-' + bu if bu else ''}" if g('roadNm') and bon else ''
                price, rent = int(num(g('dealAmount'))), 0
            else:
                road, price, rent = g('roadnm'), int(num(g('deposit'))), int(num(g('monthlyRent')))
            out.append({
                'k': g('aptSeq') or f"{g('umdNm')}|{g('jibun')}",
                'type': 'sale' if kind == 'trade' else ('wolse' if rent else 'jeonse'),
                'name': g('aptNm'), 'dong': g('umdNm'), 'jibun': g('jibun'), 'road': road,
                'umdCd': g('umdCd'), 'built': int(num(g('buildYear'))),
                'area': round(num(g('excluUseAr')), 2), 'floor': int(num(g('floor'))),
                'date': f"{int(num(g('dealYear'))):04d}-{int(num(g('dealMonth'))):02d}-{int(num(g('dealDay'))):02d}",
                'price': price, 'rent': rent,
                'how': g('dealingGbn') if kind == 'trade' else g('contractType'),
            })
        total = int(num(root.findtext('.//totalCount')))
        if page * 1000 >= total or not items:
            return out
        page += 1


def month_list(d1, d2):
    y, m, out = d1.year, d1.month, []
    while (y, m) <= (d2.year, d2.month):
        out.append(f'{y}{m:02d}')
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def add_months(d, n):
    y, m = divmod(d.year * 12 + d.month - 1 + n, 12)
    return date(y, m + 1, min(d.day, calendar.monthrange(y, m + 1)[1]))


def deals(kinds, d1, d2):
    """기간 내 거래. 최근 달은 신고가 계속 들어오므로 짧게 캐시한다."""
    today = date.today()
    fresh = set(month_list(add_months(today, -2), today))
    jobs = [(k, ym) for k in kinds for ym in month_list(d1, d2)]
    with ThreadPoolExecutor(8) as ex:
        parts = list(ex.map(lambda j: cached(f'deal_{j[0]}_{j[1]}', HOUR if j[1] in fresh else 7 * DAY,
                                             lambda: fetch_month(*j)), jobs))
    a, b = d1.isoformat(), d2.isoformat()
    return [r for p in parts for r in p if a <= r['date'] <= b]


def history():
    today = date.today()
    return deals(('trade', 'rent'), add_months(today.replace(day=1), -(HISTORY_MONTHS - 1)), today)


# ---------------------------------------------------------------- 단지 목록
_reg = {'t': 0, 'v': {}}
_reg_lock = threading.Lock()


def registry():
    with _reg_lock:
        if time.time() - _reg['t'] < HOUR:
            return _reg['v']
        apts, codes = {}, {}
        for r in sorted(history(), key=lambda r: r['date']):
            a = apts.setdefault(r['k'], {'k': r['k'], 'road': '', 'built': 0})
            a.update(name=r['name'], dong=r['dong'], jibun=r['jibun'])
            a['road'] = r['road'] or a['road']
            a['built'] = r['built'] or a['built']
            if r['umdCd']:
                codes[r['dong']] = r['umdCd']
        for a in apts.values():
            a['umdCd'] = codes.get(a['dong'], '')
        _reg.update(t=time.time(), v=apts)
        return apts


def find_apt(k):
    a = registry().get(k)
    if not a:
        # 24개월보다 오래된 기간에서 고른 단지
        for p in list(_mem):
            if p.startswith('deal_'):
                for r in _mem[p]['v']:
                    if r['k'] == k:
                        code = r['umdCd'] or next((x['umdCd'] for x in registry().values()
                                                  if x['dong'] == r['dong'] and x['umdCd']), '')
                        return {f: r[f] for f in ('k', 'name', 'dong', 'jibun', 'road', 'built')} | {'umdCd': code}
        raise ApiError('단지를 찾을 수 없습니다')
    return a


def lot(a):
    """지번 -> (산 여부, 본번, 부번)"""
    m = re.match(r'(산)?\s*(\d+)(?:-(\d+))?', a['jibun'])
    if not m:
        return None
    return ('1' if m[1] else '0', m[2].zfill(4), (m[3] or '0').zfill(4))


# ---------------------------------------------------------------- 지도 데이터 (OpenStreetMap)
OVERPASS = ['https://overpass-api.de', 'https://overpass.private.coffee', 'https://overpass.kumi.systems']


def overpass(q):
    body = urllib.parse.urlencode({'data': q}).encode()
    for host in OVERPASS:
        try:
            j = json.loads(http(host + '/api/interpreter', body, timeout=120, tries=1))
        except (ApiError, ValueError):
            continue
        if 'elements' in j and 'remark' not in j:    # remark: 시간 초과 등으로 잘린 응답
            return j['elements']
    raise ApiError('지도 데이터 서버가 응답하지 않습니다')


def el_pos(e):
    c = e.get('center') or e
    return round(c['lat'], 6), round(c['lon'], 6)


BBOX = '(36.40,127.12,36.74,127.42)'


def osm_apts():
    def load():
        out = []
        for e in overpass(f'[out:json][timeout:140];(wr["landuse"="residential"]["name"]{BBOX};'
                          f'wr["building"="apartments"]{BBOX};);out center tags;'):
            t = e['tags']
            if not str(t.get('addr:postcode', '30')).startswith('30'):
                continue
            lat, lon = el_pos(e)
            out.append({'name': t.get('name', ''), 'site': 'landuse' in t, 'lat': lat, 'lon': lon,
                        'addr': f"{t['addr:street']} {t['addr:housenumber']}"
                        if 'addr:street' in t and 'addr:housenumber' in t else ''})
        return out
    return cached('osm_apts', 30 * DAY, load)


def poi_type(t):
    a, s, l, n = t.get('amenity'), t.get('shop'), t.get('leisure'), t.get('name', '')
    if t.get('railway') in ('station', 'halt'):
        return 'station'
    if t.get('highway') == 'bus_stop':
        return 'bus'
    if a == 'bus_station':
        return 'terminal'
    if a == 'school':
        if '초등' in n or n.endswith('초'):
            return 'elem'
        if '고등' in n or n.endswith('고') or '과학고' in n or '국제고' in n:
            return 'high'
        if '중학' in n or n.endswith('중'):
            return 'mid'
        return 'school'
    simple = {'kindergarten': 'kinder', 'childcare': 'kinder', 'college': 'univ', 'university': 'univ',
              'library': 'library', 'hospital': 'hospital', 'clinic': 'clinic', 'doctors': 'clinic',
              'dentist': 'clinic', 'pharmacy': 'pharmacy', 'bank': 'bank', 'post_office': 'post',
              'police': 'police', 'fire_station': 'fire', 'townhall': 'office', 'community_centre': 'center',
              'theatre': 'culture', 'cinema': 'culture', 'arts_centre': 'culture', 'fuel': 'fuel',
              'charging_station': 'ev'}
    if a in simple:
        return simple[a]
    if s in ('supermarket', 'mall', 'department_store', 'wholesale'):
        return 'mart'
    if s == 'convenience':
        return 'cvs'
    if l == 'park':
        return 'park'
    if l in ('sports_centre', 'swimming_pool', 'fitness_centre', 'stadium'):
        return 'sports'
    if t.get('tourism') in ('museum', 'gallery'):
        return 'culture'
    return None


# 무료 서버 부담을 줄이려고 종류별로 나눠 받고 30일간 저장한다
POI_PARTS = {
    'edu': f'(nwr["amenity"~"^(bus_station|school|kindergarten|childcare|college|university|library)$"]{BBOX};);',
    'bus': f'(node["highway"="bus_stop"]{BBOX};);',
    'rail': '(nwr["railway"~"^(station|halt)$"](36.33,127.10,36.78,127.48););',
    'leisure': f'(nwr["leisure"~"^(park|sports_centre|swimming_pool|fitness_centre|stadium)$"]["name"]{BBOX};);',
    'med': f'(nwr["amenity"~"^(hospital|clinic|doctors|dentist|pharmacy)$"]{BBOX};);',
    'shop': f'(nwr["shop"~"^(supermarket|mall|department_store|wholesale|convenience)$"]{BBOX};);',
    'civic': f'(nwr["amenity"~"^(bank|post_office|police|fire_station|townhall|community_centre|theatre|cinema|'
             f'arts_centre|fuel|charging_station)$"]{BBOX};nwr["tourism"~"^(museum|gallery)$"]{BBOX};);',
}
KIND_PART = {'station': 'rail', 'terminal': 'edu', 'bus': 'bus', 'elem': 'edu', 'mid': 'edu', 'high': 'edu', 'kinder': 'edu',
             'univ': 'edu', 'library': 'edu', 'mart': 'shop', 'cvs': 'shop', 'hospital': 'med', 'clinic': 'med',
             'pharmacy': 'med', 'park': 'leisure', 'sports': 'leisure', 'culture': 'civic', 'bank': 'civic', 'post': 'civic',
             'office': 'civic', 'center': 'civic', 'police': 'civic', 'fire': 'civic', 'fuel': 'civic', 'ev': 'civic'}
_poi = {}       # 조각 이름 -> 시설 목록 (준비된 것만)


def load_part(part):
    def load():
        out = []
        for e in overpass(f'[out:json][timeout:90];{POI_PARTS[part]}out center tags;'):
            t = e.get('tags', {})
            k, name = poi_type(t), t.get('name:ko') or t.get('name') or ''
            if not k or t.get('disused') == 'yes' or t.get('abandoned') == 'yes':
                continue
            if not name:
                if k != 'ev':
                    continue
                name = '전기차 충전소'
            lat, lon = el_pos(e)
            out.append([k, name, lat, lon, 'subway' if t.get('station') == 'subway' or t.get('subway') == 'yes' else ''])
        if not out:
            raise ApiError('지도 데이터가 비어 있습니다')
        return out
    _poi[part] = cached('poi_' + part, 30 * DAY, load)


def poi_loop():
    """아직 없는 조각을 받을 때까지 10분 간격으로 조용히 재시도"""
    while True:
        for part in POI_PARTS:
            if part not in _poi:
                try:
                    load_part(part)
                    time.sleep(3)
                except Exception as e:
                    print('지도 데이터 대기 중:', part, e, file=sys.stderr, flush=True)
                    break
        if len(_poi) == len(POI_PARTS):
            print('주변 시설 데이터 준비 완료', flush=True)
            return
        time.sleep(600)


def pois():
    return [p for part in list(_poi.values()) for p in part]


def dist(a, b, c, d):
    p = math.pi / 180
    h = (math.sin((c - a) * p / 2) ** 2 +
         math.cos(a * p) * math.cos(c * p) * math.sin((d - b) * p / 2) ** 2)
    return 12742000 * math.asin(math.sqrt(h))


def norm(s):
    return re.sub(r'[\s()\[\]·,.\-]|아파트|마을', '', s).lower()


def stores_in_lot(a):
    n = lot(a)
    if not n or not a['umdCd']:
        return []
    pnu = f"{LAWD}{a['umdCd']}{'2' if n[0] == '1' else '1'}{n[1]}{n[2]}"
    try:
        j = gov_json('B553077/api/open/sdsc2/storeListInPnu', key=pnu, numOfRows=50, pageNo=1, type='json')
    except ApiError:
        return []
    return [(s['lat'], s['lon']) for s in as_list(j.get('body')) if s.get('lat')]


def locate(a):
    """단지 좌표: 도로명주소 -> 단지명 -> 같은 지번 상가 -> 지오코딩 순서"""
    def mean(ps):
        return round(sum(p[0] for p in ps) / len(ps), 6), round(sum(p[1] for p in ps) / len(ps), 6)

    def load():
        oa = osm_apts()
        if a['road']:
            hit = [o for o in oa if o['addr'] == a['road']]
            use = [o for o in hit if o['site']] or hit
            if use:
                return [*mean([(o['lat'], o['lon']) for o in use]), 'exact']
        me = norm(re.sub(r'\(.*?\)', '', a['name']))
        full = norm(a['name'])
        sites = [o for o in oa if o['site']]
        hit = [o for o in sites if norm(o['name']) in (me, full)]
        if not hit and re.search(r'\d단지$', me):
            hit = [o for o in sites if norm(o['name']).startswith(me)]
        if len(hit) == 1:
            return [hit[0]['lat'], hit[0]['lon'], 'exact']
        st = stores_in_lot(a)
        if st:
            return [*mean(st), 'exact']
        for q, how in ((f"세종 {a['road']}", 'exact'), (f"세종특별자치시 {a['dong'].split()[-1]}", 'dong')):
            if how == 'exact' and not a['road']:
                continue
            time.sleep(1.1)     # Nominatim 이용 정책: 초당 1회 이하
            j = json.loads(http('https://nominatim.openstreetmap.org/search?format=json&limit=1&viewbox=127.12,36.74,127.42,36.40'
                                '&bounded=1&q=' + urllib.parse.quote(q)))
            if j:
                good = how == 'exact' and j[0].get('class') != 'highway'
                return [round(float(j[0]['lat']), 6), round(float(j[0]['lon']), 6), 'exact' if good else 'approx']
        raise ApiError('위치를 찾지 못했습니다')
    return cached('geo_' + a['k'], 90 * DAY, load)


def safe_locate(a):
    try:
        lat, lon, how = locate(a)
        return {'lat': lat, 'lon': lon, 'approx': how != 'exact'}
    except Exception:
        return {'lat': None, 'lon': None, 'approx': True}


# ---------------------------------------------------------------- TOP 10
def town(r):
    """'조치원읍 서창리' -> '조치원읍' (읍·면은 리를 묶어서 본다)"""
    return r['dong'].split()[0] if r['dong'] else ''


def api_top(q):
    kind = q.get('type', 'sale')
    if kind not in ('sale', 'jeonse', 'wolse'):
        raise ApiError('거래 유형이 올바르지 않습니다')
    sort, dong = q.get('sort', 'price'), q.get('dong', '')
    src = ('trade',) if kind == 'sale' else ('rent',)
    today = date.today()
    if q.get('from') and q.get('to'):
        try:
            d1, d2 = date.fromisoformat(q['from']), date.fromisoformat(q['to'])
        except ValueError:
            raise ApiError('날짜 형식이 올바르지 않습니다')
        d2 = min(d2, today)
        if d1 > d2:
            raise ApiError('시작일이 종료일보다 늦습니다')
        if len(month_list(d1, d2)) > MAX_MONTHS + 1:
            raise ApiError(f'기간은 최대 {MAX_MONTHS}개월까지 선택할 수 있습니다')
        rows = [r for r in deals(src, d1, d2) if r['type'] == kind]
    else:   # 일간 기본값: 신고된 거래가 있는 가장 최근 날짜
        rows = [r for r in deals(src, add_months(today, -2), today) if r['type'] == kind]
        last = max((r['date'] for r in rows if not dong or town(r) == dong), default=today.isoformat())
        rows = [r for r in rows if r['date'] == last]
        d1 = d2 = date.fromisoformat(last)

    ppa = lambda r: r['price'] / (r['area'] / PYEONG) if r['area'] else 0
    rank = {'price': (lambda r: (r['rent'], r['price'])) if kind == 'wolse' else (lambda r: (r['price'], r['area'])),
            'ppa': ppa}
    best = rank.get(sort, rank['price'])
    dongs = []
    for name, rs in _group(rows, town).items():
        dongs.append({'name': name, 'count': len(rs), 'ppa': round(sum(map(ppa, rs)) / len(rs)),
                      'price': round(sum(r['price'] for r in rs) / len(rs)), 'rent': round(sum(r['rent'] for r in rs) / len(rs))})
    dongs.sort(key=lambda d: d['rent'] if kind == 'wolse' else d['ppa'], reverse=True)
    if dong:
        rows = [r for r in rows if town(r) == dong]
    groups = defaultdict(list)
    for r in rows:
        groups[r['k']].append(r)
    top = [(max(g, key=best), len(g)) for g in groups.values()]
    top.sort(key=(lambda x: (x[1], best(x[0]))) if sort == 'count' else (lambda x: best(x[0])), reverse=True)
    top = top[:10]
    reg = registry()
    with ThreadPoolExecutor(5) as ex:
        geo = list(ex.map(lambda x: safe_locate(reg.get(x[0]['k']) or find_apt(x[0]['k'])), top))
    return {'from': d1.isoformat(), 'to': d2.isoformat(), 'total': len(rows), 'complexes': len(groups), 'dongs': dongs,
            'allDongs': sorted({town(a) for a in reg.values()}),
            'items': [{**r, 'rank': i + 1, 'count': n, 'ppa': round(ppa(r)), **g}
                      for i, ((r, n), g) in enumerate(zip(top, geo))]}


# ---------------------------------------------------------------- 건축물대장
COMMUNITY = [('어린이집', r'보육|어린이집'), ('경로당', r'경로|노인정'), ('작은도서관', r'도서관|도서실'),
             ('독서실', r'독서|열람'), ('피트니스·체육시설', r'체육|운동|헬스|피트니스|휘트니스|GX|체련'),
             ('수영장', r'수영'), ('골프연습장', r'골프'), ('사우나', r'사우나|목욕'),
             ('주민공동시설', r'주민공동|커뮤니티|주민회의|입주자'), ('다목적실', r'다목적|문화|취미|연회'),
             ('게스트하우스', r'게스트'), ('카페', r'카페'), ('유치원', r'유치원'), ('돌봄시설', r'돌봄|맘스|키즈'),
             ('상가', r'근린생활|판매|상가'), ('관리사무소', r'관리사무|관리실'), ('경비실', r'경비')]


def building(a):
    n = lot(a)
    if not n or not a['umdCd']:
        return None

    def load():
        base = dict(sigunguCd=LAWD, bjdongCd=a['umdCd'], platGbCd=n[0], bun=n[1], ji=n[2], _type='json')

        def pages(op):
            out, p = [], 1
            while True:
                b = gov_json('1613000/BldRgstHubService/' + op, numOfRows=100, pageNo=p, **base).get('body') or {}
                out += as_list(b)
                if p * 100 >= num(b.get('totalCount')) or p >= 5:
                    return out
                p += 1
        rec, tit = pages('getBrRecapTitleInfo'), pages('getBrTitleInfo')
        if not rec and not tit:
            return {}
        r = max(rec, key=lambda x: num(x.get('hhldCnt')), default={})
        homes = [t for t in tit if num(t.get('hhldCnt')) > 0]
        one = max(tit, key=lambda x: num(x.get('totArea')), default={})
        pick = lambda f: num(r.get(f)) or num(one.get(f))
        park = num(r.get('totPkngCnt')) or sum(
            num(t.get(f)) for t in ([r] if r else tit)
            for f in ('indrMechUtcnt', 'oudrMechUtcnt', 'indrAutoUtcnt', 'oudrAutoUtcnt'))
        uses = ','.join(f"{t.get('etcPurps', '')},{t.get('dongNm', '')},{t.get('mainPurpsCdNm', '')}" for t in tit)
        addr = next((t['newPlatPlc'].strip() for t in homes if str(t.get('newPlatPlc', '')).strip()), '')
        day = lambda f: str(r.get(f) or '').strip() or max((str(t.get(f) or '').strip() for t in homes), default='')
        quake = [t for t in homes if str(t.get('rserthqkDsgnApplyYn')) == '1']
        return {
            'households': int(num(r.get('hhldCnt')) or sum(num(t['hhldCnt']) for t in homes)),
            'parking': int(park), 'parkIn': int(num(r.get('indrAutoUtcnt')) + num(r.get('indrMechUtcnt'))),
            'parkOut': int(num(r.get('oudrAutoUtcnt')) + num(r.get('oudrMechUtcnt'))),
            'dongs': len(homes), 'floors': int(max((num(t.get('grndFlrCnt')) for t in homes), default=0)),
            'minFloors': int(min((num(t.get('grndFlrCnt')) for t in homes), default=0)),
            'under': int(max((num(t.get('ugrndFlrCnt')) for t in tit), default=0)),
            'height': max((num(t.get('heit')) for t in homes), default=0),
            'lifts': int(sum(num(t.get('rideUseElvtCnt')) + num(t.get('emgenUseElvtCnt')) for t in homes)),
            'permit': day('pmsDay'), 'start': day('stcnsDay'), 'done': day('useAprDay'),
            'land': pick('platArea'), 'floorArea': pick('totArea'), 'far': pick('vlRat'), 'bcr': pick('bcRat'),
            'structure': next((t.get('strctCdNm', '').strip() for t in homes), ''), 'addr': addr,
            'quake': bool(quake), 'energy': str(r.get('engrGrade') or '').strip(),
            'green': str(r.get('gnBldGrade') or '').strip(),
            'community': [label for label, pat in COMMUNITY if re.search(pat, uses)],
        }
    return cached('bld_' + a['k'], 30 * DAY, load) or None


# ---------------------------------------------------------------- K-apt (활용신청 승인 시 자동으로 채워짐)
def kapt_code(a):
    def load():
        out, p = [], 1
        while True:
            b = gov_json('1613000/AptListService4/getSigunguAptList4', sigunguCode=LAWD, numOfRows=500, pageNo=p).get('body') or {}
            got = as_list(b)
            out += [{'code': x.get('kaptCode'), 'name': x.get('kaptName', ''), 'bjd': str(x.get('bjdCode', ''))} for x in got]
            if not got or p * 500 >= num(b.get('totalCount')):
                return out
            p += 1
    items = [x for x in cached('kapt_list', 7 * DAY, load) if x['code'] and x['bjd'].endswith(a['umdCd'])]
    me, core = norm(a['name']), norm(re.sub(r'\(.*?\)', '', a['name']))
    hit = [x for x in items if norm(x['name']) == me] or [x for x in items if norm(x['name']).startswith(core)]
    return hit[0]['code'] if len(hit) == 1 else None


COMMON_FEES = ['LaborCost', 'OfcrkCost', 'Taxdue', 'ClothingCost', 'EduTraingCost', 'VhcleMntncCost', 'EtcCost',
               'CleaningCost', 'GuardCost', 'DisinfectionCost', 'ElevatorMntncCost', 'HomeNetworkMntncCost',
               'RepairsCost', 'FacilityMntncCost', 'SafetyCheckUpCost', 'DisasterPreventionCost', 'ConsignManageFee']


def kapt(a, households):
    out = {'approved': True, 'feeApproved': True, 'info': None, 'fee': None}
    try:
        code = kapt_code(a)
    except NotApproved:
        return {**out, 'approved': False, 'feeApproved': False}
    except ApiError:
        return out
    if not code:
        return out

    def info():
        for v in ('V6', 'V5'):
            try:
                got = {}
                for op in ('Bass', 'Dtl'):
                    b = gov_json(f'1613000/AptBasisInfoService{v}/getAphus{op}Info{v}', kaptCode=code).get('body') or {}
                    got.update(b.get('item') or {})
                return got
            except NotApproved:
                continue
        raise NotApproved()
    try:
        out['info'] = cached('kinfo_' + code, 7 * DAY, info)
    except NotApproved:
        out['approved'] = False
    except ApiError:
        pass

    def fee(ym):
        total = 0
        for name in COMMON_FEES:    # 한 항목이라도 실패하면 합계를 만들지 않는다
            b = gov_json(f'1613000/AptCmnuseManageCostServiceV3/getHsmp{name}InfoV3', kaptCode=code, searchDate=ym).get('body') or {}
            total += sum(num(v) for k, v in (b.get('item') or {}).items() if k not in ('kaptCode', 'kaptName'))
        return total
    for back in (2, 3):
        ym = add_months(date.today(), -back).strftime('%Y%m')
        try:
            t = cached(f'kfee_{code}_{ym}', 30 * DAY, lambda: fee(ym))
        except NotApproved:
            out['feeApproved'] = False
            break
        except ApiError:
            break
        if t and households:
            out['fee'] = {'month': ym, 'perHome': round(t / households)}
            break
    return out


# ---------------------------------------------------------------- 단지 상세
def api_apt(q):
    a = find_apt(q.get('k', ''))
    err = None
    try:
        b = building(a)
    except ApiError as e:
        b, err = None, str(e)
    mine = sorted((r for r in history() if r['k'] == a['k']), key=lambda r: r['date'], reverse=True)
    areas = []
    for area, rows in sorted(_group(mine, lambda r: int(r['area'])).items()):
        s = [r for r in rows if r['type'] == 'sale']
        j = [r for r in rows if r['type'] == 'jeonse']
        w = [r for r in rows if r['type'] == 'wolse']
        areas.append({'area': area, 'sale': len(s), 'jeonse': len(j), 'wolse': len(w),
                      'lastSale': s[0] if s else None, 'lastJeonse': j[0] if j else None, 'lastWolse': w[0] if w else None,
                      'maxSale': max(s, key=lambda r: r['price']) if s else None})
    return {'apt': {**a, **safe_locate(a)}, 'building': b, 'buildingError': err,
            'kapt': kapt(a, (b or {}).get('households', 0)), 'areas': areas,
            'deals': [{f: r[f] for f in ('type', 'area', 'floor', 'date', 'price', 'rent', 'how')} for r in mine],
            'months': HISTORY_MONTHS}


def _group(rows, fn):
    g = defaultdict(list)
    for r in rows:
        g[fn(r)].append(r)
    return g


# ---------------------------------------------------------------- 생활 인프라
def near(lat, lon, kinds, limit=5, within=None, extra=()):
    """가까운 순 시설. (목록, 1km 안 개수)"""
    found = sorted((round(dist(lat, lon, p[2], p[3])), p) for p in [*pois(), *extra] if p[0] in kinds)
    out, seen, km1 = [], set(), 0
    for d, p in found:
        key = p[1].replace(' ', '')
        if (within and d > within) or (key in seen and p[0] != 'ev'):
            continue
        seen.add(key)
        km1 += d <= 1000
        if len(out) < limit:
            out.append({'t': p[0], 'name': p[1], 'lat': p[2], 'lon': p[3], 'd': d, 'sub': p[4]})
    return out, km1


def store_pois(k):
    """상권정보로 마트·편의점·병의원·약국을 보완"""
    out = []
    for r in api_shops({'k': k, 'r': 1000})['rows']:
        t = ('cvs' if r[3] == '편의점' else 'pharmacy' if r[3] == '약국' else
             'mart' if r[3] in ('슈퍼마켓', '대형마트', '백화점', '대형 할인점') else
             'clinic' if r[1] == '보건의료' and ('의원' in r[2] or '병원' in r[2]) else None)
        if t and '업소명없음' not in r[0]:
            out.append([t, r[0], r[6], r[7], ''])
    return out


def api_infra(q):
    g = safe_locate(find_apt(q.get('k', '')))
    if g['lat'] is None:
        raise ApiError('이 단지의 위치를 찾지 못해 주변 정보를 계산할 수 없습니다')
    la, lo = g['lat'], g['lon']
    groups = [('station', '철도역·터미널', ['station', 'terminal'], 4), ('bus', '버스정류장', ['bus'], 5),
              ('elem', '초등학교', ['elem'], 3), ('mid', '중학교', ['mid'], 3), ('high', '고등학교', ['high'], 3),
              ('kinder', '유치원·어린이집', ['kinder'], 4), ('mart', '마트·쇼핑', ['mart'], 5), ('cvs', '편의점', ['cvs'], 3),
              ('hospital', '병원·의원', ['hospital', 'clinic'], 5), ('pharmacy', '약국', ['pharmacy'], 3),
              ('park', '공원', ['park'], 4), ('library', '도서관', ['library'], 3), ('culture', '문화시설', ['culture'], 3),
              ('sports', '체육시설', ['sports'], 3), ('bank', '은행·우체국', ['bank', 'post'], 4),
              ('public', '관공서·치안', ['office', 'center', 'police', 'fire'], 5), ('univ', '대학교', ['univ'], 2),
              ('car', '주유·전기차 충전', ['fuel', 'ev'], 4)]
    try:
        extra = store_pois(q['k'])
    except ApiError:
        extra = []
    got = {p[0] for p in extra}
    out = []
    for i, t, ks, n in groups:
        items, km1 = near(la, lo, ks, n, extra=extra)
        wait = not items and not got & set(ks) and any(KIND_PART[k] not in _poi for k in ks)
        out.append({'id': i, 'title': t, 'km1': km1, 'items': items, 'wait': wait})
    return {'approx': g['approx'], 'pending': len(_poi) < len(POI_PARTS), 'groups': out}


# ---------------------------------------------------------------- 상권
BRANDS = ['스타벅스', '투썸플레이스', '이디야', '메가엠지씨', '메가커피', '컴포즈', '빽다방', '파리바게뜨', '뚜레쥬르', '배스킨라빈스',
          '던킨', '맥도날드', '버거킹', '롯데리아', '맘스터치', '써브웨이', 'KFC', '다이소', '올리브영', '이마트', '홈플러스', '코스트코',
          '롯데슈퍼', '노브랜드', '하나로마트', '본죽', '교촌', 'BBQ', '비비큐', 'BHC', '도미노', 'CU', '씨유', 'GS25', '지에스25',
          '세븐일레븐', '이마트24', '크린토피아', '공차', '설빙', '아웃백', 'CGV', '메가박스']
ALIAS = {'메가엠지씨': '메가커피', '비비큐': 'BBQ', '씨유': 'CU', '지에스25': 'GS25'}


def api_shops(q):
    a = find_apt(q.get('k', ''))
    radius = int(q.get('r') or 500)
    if radius not in (300, 500, 1000):
        raise ApiError('반경은 300, 500, 1000m 중에서 선택하세요')
    g = safe_locate(a)
    if g['lat'] is None:
        raise ApiError('이 단지의 위치를 찾지 못해 상권을 조회할 수 없습니다')

    def load():
        rows, p, ym = [], 1, ''
        while True:
            j = gov_json('B553077/api/open/sdsc2/storeListInRadius', radius=radius, cx=g['lon'], cy=g['lat'],
                         numOfRows=1000, pageNo=p, type='json')
            code = str((j.get('header') or {}).get('resultCode', ''))
            if code == '03':        # 데이터 없음
                break
            if code != '00':
                raise ApiError('상권 API 오류')
            ym = j['header'].get('stdrYm', ym)
            b = j.get('body') or {}
            for s in as_list(b):
                name = ' '.join(x for x in (s.get('bizesNm', ''), s.get('brchNm', '')) if x)
                rows.append([name, s['indsLclsNm'].strip(), s['indsMclsNm'].strip(), s['indsSclsNm'].strip(),
                             s.get('bldNm') or s.get('rdnmAdr', '').replace('세종특별자치시 세종특별자치시 ', ''),
                             str(s.get('flrNo') or ''), round(s['lat'], 6), round(s['lon'], 6),
                             round(dist(g['lat'], g['lon'], s['lat'], s['lon']))])
            if p * 1000 >= num(b.get('totalCount')) or p >= 10:
                break
            p += 1
        rows.sort(key=lambda r: r[8])
        return {'ym': ym, 'rows': rows}
    d = cached(f"shop_{a['k']}_{radius}", 14 * DAY, load)
    rows = d['rows']
    brands = {}
    for r in rows:
        flat = r[0].replace(' ', '').upper()
        for b in BRANDS:
            if b.upper() in flat and not (b == '이마트' and '이마트24' in flat):
                x = brands.setdefault(ALIAS.get(b, b), {'n': 0, 'd': r[8]})
                x['n'] += 1
                break
    blds = Counter(r[4] for r in rows if r[4])
    first = {}
    for r in rows:
        first.setdefault(r[4], r[8])
    return {'ym': d['ym'], 'radius': radius, 'total': len(rows),
            'major': Counter(r[1] for r in rows).most_common(),
            'minor': Counter(r[3] for r in rows).most_common(15),
            'brands': sorted(([k, v['n'], v['d']] for k, v in brands.items()), key=lambda x: x[2]),
            'buildings': [[b, n, first[b]] for b, n in blds.most_common(8)], 'rows': rows}


def api_apts(q):
    return {'apts': [{'k': a['k'], 'name': a['name'], 'dong': a['dong']} for a in registry().values()]}


def api_office(q):
    return {'lat': OFFICE[0], 'lon': OFFICE[1], 'bus': near(*OFFICE, ['bus'], 4, 500)[0]}


ROUTES = {'/api/top': api_top, '/api/apt': api_apt, '/api/infra': api_infra, '/api/shops': api_shops, '/api/office': api_office,
          '/api/apts': api_apts}


# ---------------------------------------------------------------- 웹 서버
class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def send(self, code, body, ctype, cache='no-store'):
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', cache)
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        try:
            self.wfile.write(body)
        except (ConnectionError, OSError):
            pass

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        if u.path in ROUTES:
            q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
            try:
                code, out = 200, ROUTES[u.path](q)
            except ApiError as e:
                code, out = 502, {'error': str(e)}
            except Exception as e:
                print('오류', u.path, type(e).__name__, e, file=sys.stderr)
                code, out = 500, {'error': '서버에서 데이터를 처리하지 못했습니다'}
            return self.send(code, json.dumps(out, ensure_ascii=False).encode(), 'application/json; charset=utf-8')
        rel = urllib.parse.unquote(u.path).lstrip('/') or 'index.html'
        f = (PUBLIC / rel).resolve()
        if not f.is_relative_to(PUBLIC) or not f.is_file():     # docs 폴더 밖(.env 등)은 제공하지 않음
            return self.send(404, b'Not found', 'text/plain')
        ctype = mimetypes.guess_type(f.name)[0] or 'application/octet-stream'
        if f.suffix == '.js':
            ctype = 'text/javascript'
        self.send(200, f.read_bytes(), ctype + ('; charset=utf-8' if f.suffix in ('.html', '.css', '.js', '.svg') else ''), 'no-cache')

    def log_message(self, *a):
        pass


def warm():
    for part in POI_PARTS:      # 저장된 조각은 바로 사용
        if list(CACHE.glob(f'poi_{part}_*.json')):
            try:
                load_part(part)
            except Exception:
                pass
    for fn in (registry, osm_apts):
        try:
            fn()
        except Exception as e:
            print('미리 불러오기 실패:', fn.__name__, type(e).__name__, file=sys.stderr, flush=True)
    print('실거래 데이터 준비 완료', flush=True)
    poi_loop()


if __name__ == '__main__':
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
        sys.stderr.reconfigure(encoding='utf-8')
    if not KEY:
        sys.exit('.env 파일에 DATA_GO_KR_KEY 를 넣어주세요.')
    srv = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    threading.Thread(target=warm, daemon=True).start()
    print(f'세종시 아파트 TOP 10  ->  http://localhost:{PORT}', flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
