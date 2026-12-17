'use strict';
/* 공개용(GitHub Pages): 서버 대신 data/*.json 을 읽어 브라우저에서 계산한다.
   계산 방식은 server.py 와 같다. 로컬에서는 ?static=1 로 시험할 수 있다. */
window.STATIC_API = (() => {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  if (local && !new URLSearchParams(location.search).has('static')) return null;

  const files = {};
  const load = name => files[name] ??= fetch(`data/${name}.json`).then(r => {
    if (!r.ok) throw new Error();
    return r.json();
  }).catch(() => { delete files[name]; throw new Error('데이터 파일을 불러오지 못했습니다. 잠시 후 다시 시도하세요.'); });

  const TYPES = ['sale', 'jeonse', 'wolse'], PY = 3.305785;
  const ppa = r => r.area ? r.price / (r.area / PY) : 0;
  const avg = (l, f) => Math.round(l.reduce((t, x) => t + f(x), 0) / l.length);
  const town = d => d.split(' ')[0];
  const group = (l, f) => { const m = new Map(); l.forEach(x => { const k = f(x); m.has(k) ? m.get(k).push(x) : m.set(k, [x]); }); return m; };
  const count = (l, f) => [...group(l, f)].map(([k, v]) => [k, v.length]).sort((a, b) => b[1] - a[1]);
  const desc = keys => (a, b) => { const x = keys(a), y = keys(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return y[i] - x[i]; return 0; };
  const dist = (a, b, c, d) => {
    const p = Math.PI / 180;
    const h = Math.sin((c - a) * p / 2) ** 2 + Math.cos(a * p) * Math.cos(c * p) * Math.sin((d - b) * p / 2) ** 2;
    return 12742000 * Math.asin(Math.sqrt(h));
  };

  let dealCache;
  async function deals() {
    if (dealCache) return dealCache;
    const [d, a] = await Promise.all([load('deals'), load('apts')]);
    return dealCache = d.rows.map(r => {
      const k = d.keys[r[0]], p = a.apts[k], s = String(r[4]);
      return { k, type: TYPES[r[1]], name: p.name, dong: p.dong, area: r[2], floor: r[3],
        date: `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}`, price: r[5], rent: r[6], how: d.hows[r[7]] };
    });
  }
  async function apt(k) {
    const a = (await load('apts')).apts[k];
    if (!a) throw new Error('단지를 찾을 수 없습니다');
    return a;
  }

  async function top(q) {
    const all = (await deals()).filter(r => r.type === q.type), { apts } = await load('apts'), w = q.type === 'wolse';
    let { from, to } = q;
    if (!from) from = to = all.filter(r => !q.dong || town(r.dong) === q.dong).reduce((m, r) => r.date > m ? r.date : m, '') || TODAY;
    const first = all.reduce((m, r) => r.date < m ? r.date : m, '9999');
    if (to < first) throw new Error(`${first.replaceAll('-', '.')} 이후의 거래만 볼 수 있습니다`);
    let rows = all.filter(r => r.date >= from && r.date <= to);
    const dongs = [...group(rows, r => town(r.dong))].map(([name, l]) => ({ name, count: l.length, ppa: avg(l, ppa), price: avg(l, r => r.price), rent: avg(l, r => r.rent) }))
      .sort((a, b) => w ? b.rent - a.rent : b.ppa - a.ppa);
    if (q.dong) rows = rows.filter(r => town(r.dong) === q.dong);
    const keys = q.sort === 'ppa' ? r => [ppa(r)] : w ? r => [r.rent, r.price] : r => [r.price, r.area];
    const g = [...group(rows, r => r.k).values()].map(l => [[...l].sort(desc(keys))[0], l.length]);
    g.sort(desc(q.sort === 'count' ? x => [x[1], ...keys(x[0])] : x => keys(x[0])));
    return { from, to, total: rows.length, complexes: g.length, dongs, allDongs: [...new Set(Object.values(apts).map(a => town(a.dong)))].sort(),
      items: g.slice(0, 10).map(([r, n], i) => ({ ...r, rank: i + 1, count: n, ppa: Math.round(ppa(r)), lat: apts[r.k].lat, lon: apts[r.k].lon })) };
  }

  async function detail({ k }) {
    const a = await apt(k), { months } = await load('apts');
    const mine = (await deals()).filter(r => r.k === k).sort((x, y) => x.date < y.date ? 1 : x.date > y.date ? -1 : 0);
    const n = (l, t) => l.filter(r => r.type === t).length;
    const areas = [...group(mine, r => Math.floor(r.area))].sort((x, y) => x[0] - y[0])
      .map(([area, l]) => ({ area, sale: n(l, 'sale'), jeonse: n(l, 'jeonse'), wolse: n(l, 'wolse') }));
    return { apt: a, building: a.building, buildingError: null, kapt: a.kapt, areas, deals: mine, months };
  }

  async function shopsNear(a, radius) {
    if (!a.lat) throw new Error('이 단지의 위치를 찾지 못해 주변 정보를 계산할 수 없습니다');
    const d = await load('shops'), dLat = radius / 110000, dLon = radius / 88000;
    return d.rows.filter(r => Math.abs(r[4] - a.lat) < dLat && Math.abs(r[5] - a.lon) < dLon)
      .map(r => [r[0], ...d.cats[r[1]], d.blds[r[2]], r[3], r[4], r[5], Math.round(dist(a.lat, a.lon, r[4], r[5]))])
      .filter(r => r[8] <= radius).sort((x, y) => x[8] - y[8]);
  }

  const BRANDS = ['스타벅스', '투썸플레이스', '이디야', '메가엠지씨', '메가커피', '컴포즈', '빽다방', '파리바게뜨', '뚜레쥬르', '배스킨라빈스',
    '던킨', '맥도날드', '버거킹', '롯데리아', '맘스터치', '써브웨이', 'KFC', '다이소', '올리브영', '이마트', '홈플러스', '코스트코',
    '롯데슈퍼', '노브랜드', '하나로마트', '본죽', '교촌', 'BBQ', '비비큐', 'BHC', '도미노', 'CU', '씨유', 'GS25', '지에스25',
    '세븐일레븐', '이마트24', '크린토피아', '공차', '설빙', '아웃백', 'CGV', '메가박스'];
  const ALIAS = { 메가엠지씨: '메가커피', 비비큐: 'BBQ', 씨유: 'CU', 지에스25: 'GS25' };
  async function shops({ k, r }) {
    const rows = await shopsNear(await apt(k), +r), brands = {}, first = {};
    for (const x of rows) {
      first[x[4]] ??= x[8];
      const flat = x[0].replaceAll(' ', '').toUpperCase();
      const b = BRANDS.find(n => flat.includes(n) && !(n === '이마트' && flat.includes('이마트24')));
      if (b) (brands[ALIAS[b] || b] ??= { n: 0, d: x[8] }).n++;
    }
    return { ym: (await load('shops')).ym, radius: +r, total: rows.length, major: count(rows, x => x[1]), minor: count(rows, x => x[3]).slice(0, 15),
      brands: Object.entries(brands).map(([n, v]) => [n, v.n, v.d]).sort((a, b) => a[2] - b[2]),
      buildings: count(rows.filter(x => x[4]), x => x[4]).slice(0, 8).map(([b, n]) => [b, n, first[b]]), rows };
  }

  function near(list, lat, lon, kinds, limit, within) {
    const seen = new Set(), items = [];
    let km1 = 0;
    list.filter(p => kinds.includes(p[0])).map(p => [Math.round(dist(lat, lon, p[2], p[3])), p]).sort((a, b) => a[0] - b[0]).forEach(([d, p]) => {
      const key = p[1].replaceAll(' ', '');
      if ((within && d > within) || (seen.has(key) && p[0] !== 'ev')) return;
      seen.add(key);
      if (d <= 1000) km1++;
      if (items.length < limit) items.push({ t: p[0], name: p[1], lat: p[2], lon: p[3], d, sub: p[4] });
    });
    return { items, km1 };
  }
  const GROUPS = [['station', '철도역·터미널', ['station', 'terminal'], 4], ['bus', '버스정류장', ['bus'], 5], ['elem', '초등학교', ['elem'], 3],
    ['mid', '중학교', ['mid'], 3], ['high', '고등학교', ['high'], 3], ['kinder', '유치원·어린이집', ['kinder'], 4], ['mart', '마트·쇼핑', ['mart'], 5],
    ['cvs', '편의점', ['cvs'], 3], ['hospital', '병원·의원', ['hospital', 'clinic'], 5], ['pharmacy', '약국', ['pharmacy'], 3], ['park', '공원', ['park'], 4],
    ['library', '도서관', ['library'], 3], ['culture', '문화시설', ['culture'], 3], ['sports', '체육시설', ['sports'], 3], ['bank', '은행·우체국', ['bank', 'post'], 4],
    ['public', '관공서·치안', ['office', 'center', 'police', 'fire'], 5], ['univ', '대학교', ['univ'], 2], ['car', '주유·전기차 충전', ['fuel', 'ev'], 4]];
  async function infra({ k }) {
    const a = await apt(k), rows = await shopsNear(a, 1000), P = await load('pois');
    const extra = rows.filter(r => !r[0].includes('업소명없음')).map(r => {
      const t = r[3] === '편의점' ? 'cvs' : r[3] === '약국' ? 'pharmacy' : ['슈퍼마켓', '대형마트', '백화점', '대형 할인점'].includes(r[3]) ? 'mart'
        : r[1] === '보건의료' && /의원|병원/.test(r[2]) ? 'clinic' : null;
      return t && [t, r[0], r[6], r[7], ''];
    }).filter(Boolean);
    const all = [...Object.values(P.parts).flat(), ...extra], got = new Set(extra.map(p => p[0]));
    return { approx: a.approx, static: true, groups: GROUPS.map(([id, title, ks, n]) => {
      const r = near(all, a.lat, a.lon, ks, n);
      return { id, title, ...r, wait: !r.items.length && !ks.some(x => got.has(x)) && ks.some(x => !P.parts[P.kindPart[x]]) };
    }) };
  }
  async function apts() {
    return { apts: Object.values((await load('apts')).apts).map(({ k, name, dong }) => ({ k, name, dong })) };
  }
  async function office() {
    const P = await load('pois');
    return { bus: near(P.parts.bus || [], 36.4850399, 127.2996146, ['bus'], 4, 500).items };
  }

  load('apts').then(d => {
    document.querySelector('.src').insertAdjacentText('afterbegin', `데이터 갱신일 ${d.built.replaceAll('-', '.')}. `);
  }).catch(() => {});
  return (path, q) => ({ top, apts, apt: detail, infra, shops, office }[path](q));
})();
