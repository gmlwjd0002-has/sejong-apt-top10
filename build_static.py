"""공개용(GitHub Pages) 데이터 만들기: docs/data/*.json

실행: python build_static.py
API 키는 호출할 때만 쓰고 결과 파일에는 남기지 않습니다.
이미 있는 파일의 단지 위치·건축물대장 정보는 재사용해서 호출을 줄입니다.
"""
import json
import sys
import time
from datetime import date, datetime, timedelta, timezone

import server as s

OUT = s.PUBLIC / 'data'
OUT.mkdir(parents=True, exist_ok=True)
TYPES = ['sale', 'jeonse', 'wolse']


def read(name):
    p = OUT / name
    return json.loads(p.read_text(encoding='utf-8')) if p.exists() else None


def write(name, data):
    text = json.dumps(data, ensure_ascii=False, separators=(',', ':'))
    if s.KEY in text:
        sys.exit('중단: 결과에 API 키가 포함되어 있습니다.')
    (OUT / name).write_text(text, encoding='utf-8', newline='\n')
    print(f'{name}: {len(text.encode()) / 1e6:.2f} MB', flush=True)


def build_apts():
    old = (read('apts.json') or {}).get('apts', {})
    apts, kapt_ok = {}, True
    for k, a in s.registry().items():
        o = old.get(k, {})
        a = dict(a)
        if o.get('lat') and not o.get('approx'):
            a.update(lat=o['lat'], lon=o['lon'], approx=False)
        else:
            a.update(s.safe_locate(a))
        try:
            a['building'] = o.get('building') or s.building(a)
        except s.ApiError:
            a['building'] = None
        a['kapt'] = {'info': None, 'fee': None}
        if kapt_ok:
            r = s.kapt(a, (a['building'] or {}).get('households', 0))
            kapt_ok = r['approved'] or r['feeApproved']
            a['kapt'] = {'info': r['info'], 'fee': r['fee']}
        apts[k] = a
    return apts


def build_deals(keys):
    idx, hows, rows = {k: i for i, k in enumerate(keys)}, [], []
    for r in s.history():
        if r['how'] not in hows:
            hows.append(r['how'])
        rows.append([idx[r['k']], TYPES.index(r['type']), r['area'], r['floor'], int(r['date'].replace('-', '')),
                     r['price'], r['rent'], hows.index(r['how'])])
    return {'keys': keys, 'hows': hows, 'rows': rows}


def build_shops():
    rows, cats, blds, ym, p = [], {}, {}, '', 1
    while True:
        j = s.gov_json('B553077/api/open/sdsc2/storeListInDong', divId='signguCd', key=s.LAWD, numOfRows=1000,
                       pageNo=p, type='json')
        if str((j.get('header') or {}).get('resultCode')) != '00':
            raise s.ApiError('상권 API 오류')
        ym = j['header'].get('stdrYm', ym)
        got = s.as_list(j.get('body'))
        for x in got:
            if not x.get('lat'):
                continue
            c = (x['indsLclsNm'].strip(), x['indsMclsNm'].strip(), x['indsSclsNm'].strip())
            b = x.get('bldNm') or x.get('rdnmAdr', '').replace('세종특별자치시 세종특별자치시 ', '')
            rows.append([' '.join(n for n in (x.get('bizesNm', ''), x.get('brchNm', '')) if n), cats.setdefault(c, len(cats)),
                         blds.setdefault(b, len(blds)), str(x.get('flrNo') or ''), round(x['lat'], 6), round(x['lon'], 6)])
        if not got or p * 1000 >= s.num(j['body'].get('totalCount')):
            return {'ym': ym, 'cats': list(cats), 'blds': list(blds), 'rows': rows}
        p += 1


def build_pois():
    """받은 종류만 저장. 이번에 못 받은 종류는 이전 파일 것을 쓴다."""
    parts = (read('pois.json') or {}).get('parts', {})
    for part in s.POI_PARTS:
        try:
            s.load_part(part)
            parts[part] = s._poi[part]
            time.sleep(3)
        except s.ApiError as e:
            print('주변 시설 건너뜀:', part, e, flush=True)
            if part not in parts:
                break       # 서버가 내려가 있으면 다음 실행 때 다시 시도
    return {'parts': parts, 'kindPart': s.KIND_PART}


def main():
    if not s.KEY:
        sys.exit('DATA_GO_KR_KEY 가 필요합니다.')
    apts = build_apts()
    deals = build_deals(list(apts))
    if len(deals['rows']) < 1000:
        sys.exit('중단: 실거래 데이터가 비정상적으로 적어 기존 파일을 유지합니다.')
    kst = datetime.now(timezone(timedelta(hours=9)))
    write('deals.json', deals)
    write('apts.json', {'built': kst.strftime('%Y-%m-%d'), 'months': s.HISTORY_MONTHS, 'apts': apts})
    try:
        write('shops.json', build_shops())
    except s.ApiError as e:
        print('상권은 이전 파일 유지:', e)
    write('pois.json', build_pois())


if __name__ == '__main__':
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    main()
