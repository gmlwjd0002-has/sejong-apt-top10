'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n0 = x => Math.round(x).toLocaleString('ko-KR');
const TYPE = { sale: '매매', jeonse: '전세', wolse: '월세' };

// 만원 단위 -> "13억 6,000"
function won(m) {
  const e = Math.floor(m / 10000), r = Math.round(m % 10000);
  return e ? `${e}억${r ? ' ' + n0(r) : ''}` : `${n0(r)}만`;
}
const priceText = r => r.type === 'wolse' ? `${won(r.price)} / ${n0(r.rent)}만` : won(r.price);
const distText = d => d < 1000 ? `${n0(d)}m` : `${(d / 1000).toFixed(1)}km`;
// 도보: 직선거리에 우회 1.3배, 분속 67m로 환산한 추정
const walk = d => d <= 2000 ? `도보 약 ${Math.max(1, Math.round(d * 1.3 / 67))}분` : `직선 ${distText(d)}`;

const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const dot = s => s.replaceAll('-', '.');
const TODAY = iso(new Date());

async function api(path, params) {
  if (window.STATIC_API) return window.STATIC_API(path, params);
  const r = await fetch(`/api/${path}?${new URLSearchParams(params)}`).catch(() => { throw new Error('서버에 연결할 수 없습니다. server.py가 실행 중인지 확인하세요.'); });
  const j = await r.json().catch(() => ({ error: '응답을 읽지 못했습니다' }));
  if (!r.ok) throw new Error(j.error || '데이터를 불러오지 못했습니다');
  return j;
}
const fail = (el, e, retry) => {
  console.error(e);
  el.innerHTML = `<div class="panel msg"><p>${esc(e instanceof TypeError ? '화면을 그리는 중 오류가 발생했습니다.' : e.message)}</p><button class="btn more">다시 시도</button></div>`;
  el.querySelector('button').onclick = retry;
};
const pressed = (root, v) => root.querySelectorAll('button[data-v]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === v)));

/* ---------- 상태 ---------- */
const S = { dong: '', type: 'sale', sort: 'price', period: 'month', base: TODAY, from: '', to: '', radius: '500', key: null };
let topSeq = 0, aptSeq = 0;

function range() {
  if (S.period === 'range') return { from: S.from, to: S.to };
  if (S.period === 'day') return S.base ? { from: S.base, to: S.base } : {};
  const d = parse(S.base || TODAY);
  if (S.period === 'week') d.setDate(d.getDate() - 6);
  else {
    const day = d.getDate();
    d.setDate(1); d.setMonth(d.getMonth() - 1);
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
    d.setDate(d.getDate() + 1);
  }
  return { from: iso(d), to: S.base || TODAY };
}

/* ---------- 지도 ---------- */
const hasMap = typeof L !== 'undefined';
const tiles = m => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(m);
let map, pins = {}, shopMap, shopLayer;
if (hasMap) {
  map = L.map('map', { scrollWheelZoom: false }).setView([36.49, 127.265], 14);
  tiles(map);
  new ResizeObserver(() => map.invalidateSize()).observe($('#map'));
} else $('#map').innerHTML = '<p class="msg">지도를 불러오지 못했습니다. 인터넷 연결을 확인하세요.</p>';

const pinIcon = (n, on) => L.divIcon({ className: '', html: `<span class="pin${on ? ' on' : ''}">${n}</span>`, iconSize: [28, 28], iconAnchor: [14, 14] });
function drawPins(items) {
  if (!hasMap) return;
  Object.values(pins).forEach(p => p.m.remove());
  pins = {};
  items.filter(i => i.lat).forEach(i => {
    const m = L.marker([i.lat, i.lon], { icon: pinIcon(i.rank, false), title: i.name, alt: `${i.rank}위 ${i.name}` }).addTo(map);
    m.bindTooltip(`${esc(i.name)}<br>${esc(priceText(i))}`, { direction: 'top', offset: [0, -16] });
    m.on('click', () => select(i.k));
    pins[i.k] = { m, rank: i.rank };
  });
}
function focusPin(k) {
  if (!hasMap) return;
  for (const [id, p] of Object.entries(pins)) {
    p.m.setIcon(pinIcon(p.rank, id === k)).setZIndexOffset(id === k ? 1000 : 0);
    p.m.closeTooltip();
  }
  if (pins[k]) { map.setView(pins[k].m.getLatLng(), 16); pins[k].m.openTooltip(); }
}

/* ---------- TOP 10 ---------- */
async function loadTop() {
  const seq = ++topSeq, ol = $('#top');
  closeCal();
  const r = range();
  $('#datelabel').textContent = r.from ? (r.from === r.to ? dot(r.from) : `${dot(r.from)} ~ ${dot(r.to)}`) : '최근 거래일 찾는 중';
  ol.children.length ? ol.classList.add('busy') : ol.innerHTML = '<li class="load" style="height:570px"></li>';
  try {
    const d = await api('top', { type: S.type, sort: S.sort, dong: S.dong, ...r });
    if (seq !== topSeq) return;
    ol.classList.remove('busy');
    if (S.period === 'day') { S.base = d.from; $('#datelabel').textContent = dot(d.from); }
    renderDongs(d);
    $('#topnote').textContent = d.total
      ? `${S.dong || '세종시 전체'} ${TYPE[S.type]} 신고 ${n0(d.total)}건, ${n0(d.complexes)}개 단지 중 ${S.sort === 'count' ? '거래가 많은' : S.type === 'wolse' && S.sort === 'price' ? '월세가 높은' : S.sort === 'ppa' ? '3.3㎡당 가격이 높은' : '가격이 높은'} 순. 단지마다 대표 거래 1건`
      : '';
    drawPins(d.items);
    if (!d.items.length) {
      ol.innerHTML = `<li class="msg">이 기간에 신고된 ${esc(S.dong)} ${TYPE[S.type]} 거래가 없습니다.<br>더 긴 기간이나 다른 날짜를 선택해 보세요.</li>`;
      return;
    }
    ol.innerHTML = d.items.map(i => `<li><button data-k="${esc(i.k)}" aria-pressed="false"><span class="rk">${i.rank}</span>
      <span><span class="nm">${esc(i.name)}</span><span class="meta">${esc(i.dong)} · 전용 ${i.area}㎡ · ${i.floor}층 · ${dot(i.date)}</span></span>
      <span class="pr"><b>${priceText(i)}</b><small>${i.type === 'wolse' ? '보증금 / 월세' : `3.3㎡당 ${n0(i.ppa)}만`} · ${i.count}건</small></span></button></li>`).join('');
    select(d.items[0].k);
  } catch (e) {
    if (seq !== topSeq) return;
    ol.classList.remove('busy'); $('#topnote').textContent = '';
    ol.innerHTML = '<li></li>'; fail(ol.firstChild, e, loadTop);
  }
}
/* ---------- 동별 ---------- */
function renderDongs(d) {
  $('#dong').innerHTML = `<option value="">세종시 전체</option>${d.allDongs.map(n => `<option${n === S.dong ? ' selected' : ''}>${esc(n)}</option>`).join('')}`;
  const w = S.type === 'wolse', val = x => w ? x.rent : x.ppa, m = Math.max(1, ...d.dongs.map(val));
  $('#dongnote').textContent = `${w ? '평균 월세' : `${TYPE[S.type]} 3.3㎡당 평균가`} (전용면적 기준). 동을 누르면 그 동의 TOP 10을 보여줍니다.`;
  $('#dongs').innerHTML = d.dongs.map(x => `<button class="bar" data-dong="${esc(x.name)}" aria-pressed="${x.name === S.dong}"><span>${esc(x.name)}</span>
    <span class="track"><i style="width:${val(x) / m * 45}%"></i><b>${n0(val(x))}만</b><small>${w ? `보증금 ${won(x.price)} · ` : ''}${n0(x.count)}건</small></span></button>`).join('') || '<p class="hint">이 기간에 신고된 거래가 없습니다.</p>';
}
function setDong(v) { S.dong = v; if (S.period === 'day' && !S.picked) S.base = ''; loadTop(); }
$('#dong').onchange = e => setDong(e.target.value);
$('#dongs').onclick = e => {
  const b = e.target.closest('[data-dong]');
  if (!b) return;
  setDong(b.dataset.dong === S.dong ? '' : b.dataset.dong);
  $('.rank').scrollIntoView({ block: 'start' });
};

$('#top').onclick = e => { const b = e.target.closest('button[data-k]'); if (b) select(b.dataset.k); };

function select(k) {
  document.querySelectorAll('#top button[data-k]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.k === k)));
  focusPin(k);
  if (S.key === k) return;
  S.key = k;
  const seq = ++aptSeq;
  loadApt(k, seq); loadInfra(k, seq); loadShops(k, seq);
}

/* ---------- 단지 상세 ---------- */
let APT = null;
async function loadApt(k, seq) {
  $('#aptTitle').classList.add('busy'); $('#info').classList.add('busy'); $('#price').classList.add('busy');
  if (!$('#info').innerHTML) { $('#info').innerHTML = $('#price').innerHTML = '<div class="load"></div>'; }
  try {
    const d = await api('apt', { k });
    if (seq !== aptSeq) return;
    APT = d; renderApt(d);
  } catch (e) {
    if (seq !== aptSeq) return;
    $('#aptTitle').innerHTML = ''; $('#price').innerHTML = '';
    fail($('#info'), e, () => loadApt(k, seq));
  }
  for (const s of ['#aptTitle', '#info', '#price']) $(s).classList.remove('busy');
}

const ymd = s => /^\d{8}$/.test(s || '') ? `${s.slice(0, 4)}년 ${+s.slice(4, 6)}월 ${+s.slice(6)}일` : '';
function renderApt(d) {
  const a = d.apt, b = d.building || {}, K = d.kapt.info || {}, deals = d.deals;
  const last = t => deals.find(x => x.type === t);
  const s = last('sale'), j = last('jeonse'), w = last('wolse');
  const road = b.addr ? b.addr.replace('세종특별자치시', '세종시').replace(/\s*\(.*\)$/, '') : `세종시 ${a.road || a.dong + ' ' + a.jibun}`;
  const kpi = (l, r) => r ? `<div><span>${l}</span><b>${priceText(r)}</b><span>전용 ${Math.floor(r.area)}㎡ · ${dot(r.date)}</span></div>` : '';
  $('#aptTitle').innerHTML = `<div><h2>${esc(a.name)}</h2><p>${esc(road)} <span>(${esc(a.dong)} ${esc(a.jibun)})</span></p></div>
    <div class="kpis">${kpi('최근 매매', s)}${kpi('최근 전세', j)}${kpi('최근 월세', w)}</div>`;

  const age = y => { const n = new Date().getFullYear() - y; return n > 0 ? `${n}년차` : '올해 준공'; };
  const parkGap = b.parking && b.households ? b.parking / b.households : 0;
  const f = [];
  const add = (t, v, sub, c = '') => v && f.push(`<div class="${c}"><dt>${t}</dt><dd>${v}${sub ? `<small>${sub}</small>` : ''}</dd></div>`);
  const done = ymd(b.done);
  add('준공일 (사용승인)', done || (a.built ? `${a.built}년` : ''), a.built ? age(a.built) : '');
  add('입주 시기', done ? `${b.done.slice(0, 4)}년 ${+b.done.slice(4, 6)}월 무렵` : '', '사용승인일 기준 추정');
  add('세대수', b.households && `${n0(b.households)}세대`, b.dongs && `${b.dongs}개 동`);
  add('주차대수', b.parking && `${n0(b.parking)}대`, parkGap && `세대당 ${parkGap.toFixed(2)}대${b.parkIn && !b.parkOut ? ', 모두 실내' : ''}`);
  const fee = d.kapt.fee;
  add('관리비', fee ? `${n0(fee.perHome)}원` : '<a href="https://www.k-apt.go.kr" target="_blank" rel="noopener">K-apt에서 확인</a>',
    fee ? `세대당 공용관리비, ${fee.month.slice(0, 4)}년 ${+fee.month.slice(4)}월` : '단지별 관리비 공개 사이트');
  add('층수', b.floors && (b.minFloors && b.minFloors !== b.floors ? `${b.minFloors}~${b.floors}층` : `${b.floors}층`), b.under && `지하 ${b.under}층${b.height ? `, 최고 ${b.height}m` : ''}`);
  add('용적률 / 건폐율', b.far && `${Math.round(b.far)}% / ${Math.round(b.bcr)}%`, b.land && `대지 ${n0(b.land)}㎡`);
  add('승강기', b.lifts && `${b.lifts}대`, b.lifts && b.households && `${Math.round(b.households / b.lifts)}세대당 1대`);
  add('건물 구조', b.structure, b.quake && '내진설계 적용');
  add('착공일', ymd(b.start), ymd(b.permit) && `사업승인 ${ymd(b.permit)}`);
  const cnt = t => deals.filter(x => x.type === t).length;
  add(`최근 ${d.months}개월 거래`, `${n0(deals.length)}건`, `매매 ${cnt('sale')} · 전세 ${cnt('jeonse')} · 월세 ${cnt('wolse')}`);
  add('전용면적 종류', d.areas.length && `${d.areas.length}종`, d.areas.length && `거래 기준 ${d.areas[0].area}~${d.areas.at(-1).area}㎡`);
  add('시공사', esc(K.kaptBcompany)); add('시행사', esc(K.kaptAcompany));
  add('난방 방식', esc(K.codeHeatNm)); add('복도 유형', esc(K.codeHallNm));
  add('관리 방식', esc(K.codeMgrNm)); add('관리사무소', esc(K.kaptTel));
  add('CCTV', +K.kaptdCccnt && `${n0(K.kaptdCccnt)}대`);
  const ev = (+K.groundElChargerCnt || 0) + (+K.undergroundElChargerCnt || 0);
  add('전기차 충전기', ev && `${ev}대`);
  const com = [...new Set([...(b.community || []), ...String(K.welfareFacility || '').split(/[,/]/).map(x => x.trim()).filter(Boolean)])];
  const fill = f.length % 4;
  if (fill) f[f.length - 1] = f.at(-1).replace('class="', `style="grid-column:auto / -1" class="`);
  f.push(`<div class="full"><dt>커뮤니티·부대시설</dt><dd>${com.length ? `<span class="chips">${com.map(c => `<span class="chip">${esc(c)}</span>`).join('')}</span>` : '건축물대장에 등록된 시설 정보가 없습니다'}</dd></div>`);
  $('#info').innerHTML = (d.buildingError ? `<p class="warn">건축물대장을 불러오지 못해 일부 항목이 빠졌습니다. ${esc(d.buildingError)}</p>` : '') + `<dl class="facts">${f.join('')}</dl>`;

  const most = d.areas.reduce((m, x) => (x.sale + x.jeonse) > (m.sale + m.jeonse) ? x : m, d.areas[0] || { area: 0, sale: 0, jeonse: 0 });
  $('#area').innerHTML = d.areas.map(x => `<option value="${x.area}"${x === most ? ' selected' : ''}>${x.area}㎡ (${Math.round(x.area / 3.3058)}평)</option>`).join('');
  renderPrice();
}

$('#area').onchange = renderPrice;
function renderPrice() {
  const ar = +$('#area').value, all = APT.deals.filter(x => Math.floor(x.area) === ar), box = $('#price');
  if (!all.length) { box.innerHTML = `<div class="panel msg">최근 ${APT.months}개월 동안 신고된 거래가 없습니다.</div>`; return; }
  const sale = all.filter(x => x.type === 'sale'), je = all.filter(x => x.type === 'jeonse');
  const max = sale.length ? sale.reduce((m, x) => x.price > m.price ? x : m) : null;
  const avg = l => l.reduce((t, x) => t + x.price, 0) / l.length;
  const note = [];
  if (max) note.push(`최고 매매가 ${won(max.price)} (${dot(max.date)}, ${max.floor}층)`);
  if (sale.length >= 3 && je.length >= 3) note.push(`최근 거래 기준 전세가율 ${Math.round(avg(je.slice(0, 5)) / avg(sale.slice(0, 5)) * 100)}%`);
  box.innerHTML = `<div class="pricewrap"><div class="panel pad">
      <div class="legend"><span><i style="background:var(--sale)"></i>매매</span><span><i style="background:var(--jeonse)"></i>전세 보증금</span><span>선은 월평균</span></div>
      <div class="chart" id="chart"></div><p class="hint">${note.join(' · ')}</p></div>
    <div class="panel scroll" tabindex="0" aria-label="거래 내역"><table><thead><tr><th>계약일</th><th>유형</th><th class="r">층</th><th class="r">금액</th></tr></thead><tbody>${
      all.map(x => `<tr><td>${dot(x.date)}</td><td>${TYPE[x.type]} <small>${esc(x.how === '중개거래' ? '' : x.how)}</small></td><td class="r">${x.floor}</td><td class="r"><b>${priceText(x)}</b></td></tr>`).join('')}</tbody></table></div></div>`;
  chart($('#chart'), sale, je);
}

function chart(el, sale, je) {
  const pts = [...sale, ...je];
  if (!pts.length) { el.innerHTML = '<p class="msg">이 면적은 월세 거래만 있습니다. 오른쪽 목록에서 확인하세요.</p>'; return; }
  const W = Math.max(320, el.clientWidth), H = 290, l = 46, r = 12, t = 12, b = 26;
  const now = new Date(), x0 = new Date(now.getFullYear(), now.getMonth() - APT.months + 1, 1).getTime(), x1 = now.getTime();
  const lo = Math.min(...pts.map(p => p.price)), hi = Math.max(...pts.map(p => p.price));
  const raw = Math.max(hi - lo, hi * .1) / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(v => v >= raw);
  const y0 = Math.max(0, Math.floor(lo / step) * step), y1 = Math.max(y0 + step, Math.ceil(hi / step) * step);
  const X = d => l + (parse(d).getTime() - x0) / (x1 - x0) * (W - l - r), Y = v => t + (y1 - v) / (y1 - y0) * (H - t - b);
  let g = '';
  for (let v = y0; v <= y1 + 1; v += step) g += `<line x1="${l}" x2="${W - r}" y1="${Y(v)}" y2="${Y(v)}" stroke="#e7e7e7"/><text x="${l - 8}" y="${Y(v) + 4}" text-anchor="end">${+(v / 10000).toFixed(2)}억</text>`;
  const every = W < 480 ? 6 : 3;
  for (let i = 0; i < APT.months; i += every) {
    const d = new Date(now.getFullYear(), now.getMonth() - APT.months + 1 + i, 1);
    g += `<text x="${X(iso(d))}" y="${H - 6}" text-anchor="${i ? 'middle' : 'start'}">${String(d.getFullYear()).slice(2)}.${String(d.getMonth() + 1).padStart(2, '0')}</text>`;
  }
  const series = (list, c) => {
    const m = {};
    list.forEach(p => (m[p.date.slice(0, 7)] ??= []).push(p.price));
    const line = Object.keys(m).sort().map(k => `${Math.min(X(k + '-15'), W - r)},${Y(m[k].reduce((a, v) => a + v, 0) / m[k].length)}`);
    return `<polyline points="${line.join(' ')}" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>` +
      list.map(p => `<circle cx="${X(p.date)}" cy="${Y(p.price)}" r="4" fill="${c}" fill-opacity=".55" stroke="#fff"/>`).join('');
  };
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="매매와 전세 실거래가 추이. 값은 옆 거래 내역 표에 있습니다.">${g}${series(je, '#f47230')}${series(sale, '#257de0')}<circle id="hot" r="6" fill="none" stroke="#18211e" stroke-width="2" visibility="hidden"/></svg><div class="tip" hidden></div>`;
  const tip = el.querySelector('.tip'), hot = el.querySelector('#hot'), svg = el.querySelector('svg');
  svg.onpointermove = e => {
    const q = svg.getBoundingClientRect(), k = W / q.width, mx = (e.clientX - q.left) * k, my = (e.clientY - q.top) * k;
    let best = null, bd = 900;
    for (const p of pts) { const d = (X(p.date) - mx) ** 2 + (Y(p.price) - my) ** 2; if (d < bd) { bd = d; best = p; } }
    tip.hidden = !best; hot.setAttribute('visibility', best ? 'visible' : 'hidden');
    if (!best) return;
    const cx = X(best.date), cy = Y(best.price);
    hot.setAttribute('cx', cx); hot.setAttribute('cy', cy);
    tip.innerHTML = `<b>${TYPE[best.type]} ${won(best.price)}</b><br>${dot(best.date)} · ${best.floor}층 · ${best.area}㎡`;
    tip.style.left = Math.min(Math.max(cx / k, 80), q.width - 80) + 'px'; tip.style.top = Math.max(cy / k, 62) + 'px';
  };
  svg.onpointerleave = () => { tip.hidden = true; hot.setAttribute('visibility', 'hidden'); };
}

/* ---------- 생활 인프라 ---------- */
let infraTimer;
async function loadInfra(k, seq) {
  const box = $('#infra');
  box.innerHTML ? box.classList.add('busy') : box.innerHTML = '<div class="load"></div>';
  try {
    const d = await api('infra', { k });
    if (seq !== aptSeq) return;
    const label = i => i.t === 'station' ? `${i.name}${/역$/.test(i.name) ? '' : '역'}${i.sub ? ' (지하철)' : ''}` : i.name;
    box.innerHTML = (d.approx ? '<p class="warn">이 단지는 정확한 좌표를 찾지 못해 동네 중심을 기준으로 계산했습니다.</p>' : '') +
      (d.groups.some(g => g.wait) ? '<p class="warn">일부 시설은 무료 지도 데이터 서버(OpenStreetMap)의 응답을 기다리고 있습니다. ' + (d.static ? '다음 데이터 갱신 때' : '받는 대로 이 화면에') + ' 채워집니다.</p>' : '') +
      `<div class="infra">${d.groups.filter(g => g.items.length || g.wait).map(g => `<div class="panel"><h3>${g.title}<small>${g.wait ? '' : g.km1 ? `1km 안 ${g.km1}곳` : '1km 안에 없음'}</small></h3>${
        g.wait ? `<p class="hint"><a target="_blank" rel="noopener" href="https://map.naver.com/p/search/${encodeURIComponent(`${APT?.apt.k === k ? APT.apt.name : document.querySelector('#top [aria-pressed=true] .nm')?.textContent || '세종시'} ${g.title.split('·')[0]}`)}">네이버 지도에서 찾기</a></p>` : `<ul>${g.items.map(i => `<li><span>${esc(label(i))}</span><span><b>${distText(i.d)}</b>${i.d <= 2000 ? ' · ' + walk(i.d) : ''}</span></li>`).join('')}</ul>`}</div>`).join('')}</div>
      <p class="hint">도보 시간은 직선거리로 추정한 값입니다. 가까운 학교가 배정 학교와 다를 수 있으니 통학구역은 교육청에서 확인하세요. 세종시 안에는 지하철역이 없어 철도역을 함께 표시합니다.</p>`;
    clearTimeout(infraTimer);
    if (!d.static && d.groups.some(g => g.wait)) infraTimer = setTimeout(() => S.key === k && loadInfra(k, aptSeq), 60000);
  } catch (e) { if (seq === aptSeq) fail(box, e, () => loadInfra(k, seq)); }
  if (seq === aptSeq) box.classList.remove('busy');
}

/* ---------- 상권 ---------- */
let SHOP = null, F = { q: '', major: '', n: 30 };
const QUICK = [['음식점', r => r[1] === '음식' && !/카페|주점/.test(r[3])], ['카페', r => r[3] === '카페'], ['편의점', r => r[3] === '편의점'],
  ['학원', r => r[1] === '교육' && /학원/.test(r[3])], ['병의원', r => r[1] === '보건의료' && /의원|병원/.test(r[2])], ['약국', r => r[3] === '약국'],
  ['미용실', r => r[3] === '미용실'], ['빵집', r => /빵|도넛|제과/.test(r[3])], ['세탁소', r => /세탁/.test(r[3])], ['부동산', r => /부동산 중개/.test(r[3])]];

async function loadShops(k, seq) {
  const box = $('#shops');
  box.innerHTML ? box.classList.add('busy') : box.innerHTML = '<div class="load"></div>';
  const rad = S.radius;
  try {
    const d = await api('shops', { k, r: rad });
    if (seq !== aptSeq || rad !== S.radius) return;
    SHOP = d; F = { q: '', major: '', n: 30 };
    renderShops(d);
  } catch (e) { if (seq === aptSeq) { shopMap = null; fail(box, e, () => loadShops(k, seq)); } }
  if (seq === aptSeq) box.classList.remove('busy');
}

function renderShops(d) {
  const box = $('#shops');
  if (shopMap) { shopMap.remove(); shopMap = null; }
  if (!d.total) { box.innerHTML = `<div class="panel msg">반경 ${distText(d.radius)} 안에 등록된 상가가 없습니다. 반경을 넓혀 보세요.</div>`; return; }
  const bars = (list, btn) => { const m = Math.max(...list.map(x => x[1])); return list.map(([n, c]) => `<${btn ? 'button' : 'div'} class="bar" ${btn ? `data-major="${esc(n)}"` : ''}><span>${esc(n)}</span><span class="track"><i style="width:${c / m * 78}%"></i>${n0(c)}</span></${btn ? 'button' : 'div'}>`).join(''); };
  box.innerHTML = `<div class="quick"><div><span>전체 점포</span><b>${n0(d.total)}</b></div>${QUICK.map(([n, f]) => `<div><span>${n}</span><b>${n0(d.rows.filter(f).length)}</b></div>`).join('')}</div>
    <div class="shopgrid">
      <div class="panel pad"><h3>업종별 점포 수</h3>${bars(d.major, true)}</div>
      <div class="panel pad"><h3>많은 세부 업종</h3>${bars(d.minor.slice(0, 10))}</div>
      <div class="panel pad"><h3>상가가 많은 건물</h3><ul class="plain">${d.buildings.map(([n, c, m]) => `<li><span>${esc(n)}</span><span>${n0(c)}곳 · ${distText(m)}</span></li>`).join('')}</ul></div>
      ${d.brands.length ? `<div class="panel pad span"><h3>주변 브랜드 매장</h3><div class="chips">${d.brands.map(([n, c, m]) => `<span class="chip">${esc(n)}${c > 1 ? ` ${c}곳` : ''} · ${distText(m)}</span>`).join('')}</div></div>` : ''}
      <div class="panel pad span"><h3>점포 찾기</h3>
        <div class="filters"><input class="search" id="sq" type="search" placeholder="상호나 업종 검색 (예: 소아과, 스타벅스)" aria-label="상호나 업종 검색">
          <select id="sm" aria-label="업종"><option value="">전체 업종</option>${d.major.map(([n]) => `<option>${esc(n)}</option>`).join('')}</select><span class="hint" id="sc"></span></div>
        <div id="smap"></div>
        <div style="overflow-x:auto"><table><thead><tr><th>상호</th><th>업종</th><th>건물·주소</th><th class="r">층</th><th class="r">거리</th></tr></thead><tbody id="sb"></tbody></table></div>
        <button class="btn more" id="smore">더 보기</button></div></div>
    <p class="hint" style="margin-top:10px">소상공인시장진흥공단 ${d.ym ? `${d.ym.slice(0, 4)}년 ${+d.ym.slice(4)}월` : ''} 기준. 은행·관공서 등은 이 자료에 없으며, 폐업이나 신규 개업이 늦게 반영될 수 있습니다.</p>`;
  box.querySelectorAll('[data-major]').forEach(b => b.onclick = () => { F.major = $('#sm').value = b.dataset.major; F.n = 30; listShops(); $('#sq').scrollIntoView({ block: 'center' }); });
  $('#sq').oninput = e => { F.q = e.target.value.trim().toLowerCase(); F.n = 30; listShops(); };
  $('#sm').onchange = e => { F.major = e.target.value; F.n = 30; listShops(); };
  $('#smore').onclick = () => { F.n += 50; listShops(); };
  const g = APT && APT.apt.k === S.key && APT.apt.lat ? APT.apt : pins[S.key] && { lat: pins[S.key].m.getLatLng().lat, lon: pins[S.key].m.getLatLng().lng };
  if (hasMap && g) {
    shopMap = L.map('smap', { scrollWheelZoom: false, preferCanvas: true }).setView([g.lat, g.lon], 15);
    tiles(shopMap);
    const c = L.circle([g.lat, g.lon], { radius: d.radius, color: '#0e5a4a', weight: 1.5, fillOpacity: .05 }).addTo(shopMap);
    shopMap.fitBounds(c.getBounds());
    L.marker([g.lat, g.lon], { icon: pinIcon('집', true), interactive: false }).addTo(shopMap);
    shopLayer = L.layerGroup().addTo(shopMap);
  }
  listShops();
}

function listShops() {
  const rows = SHOP.rows.filter(r => (!F.major || r[1] === F.major) && (!F.q || (r[0] + r[2] + r[3] + r[4]).toLowerCase().includes(F.q)));
  $('#sc').textContent = `${n0(rows.length)}곳`;
  $('#sb').innerHTML = rows.slice(0, F.n).map(r => `<tr><td><b>${esc(r[0])}</b></td><td>${esc(r[3])}</td><td>${esc(r[4])}</td><td class="r">${esc(r[5])}</td><td class="r">${distText(r[8])}</td></tr>`).join('') || '<tr><td colspan="5" class="msg">조건에 맞는 점포가 없습니다.</td></tr>';
  $('#smore').hidden = rows.length <= F.n;
  if (!shopMap) return;
  shopLayer.clearLayers();
  const spot = {};
  rows.forEach(r => (spot[r[6] + ',' + r[7]] ??= []).push(r));
  Object.values(spot).forEach(v => L.circleMarker([v[0][6], v[0][7]], { radius: Math.min(4 + Math.sqrt(v.length) * 1.4, 18), color: '#fff', weight: 1.5, fillColor: '#257de0', fillOpacity: .75 })
    .bindPopup(`<b>${esc(v[0][4])}</b> ${v.length}곳<br>${v.slice(0, 12).map(r => esc(r[0])).join('<br>')}${v.length > 12 ? `<br>외 ${v.length - 12}곳` : ''}`).addTo(shopLayer));
}

/* ---------- 달력 ---------- */
let calMonth, pickStart = null;
const cal = $('#cal');
function openCal() {
  const r = range(), d = parse(r.to || S.base || TODAY);
  calMonth = new Date(d.getFullYear(), d.getMonth(), 1); pickStart = null;
  cal.hidden = false; $('#datebtn').setAttribute('aria-expanded', 'true'); drawCal();
}
function closeCal() { cal.hidden = true; $('#datebtn').setAttribute('aria-expanded', 'false'); }
function drawCal(hover) {
  const y = calMonth.getFullYear(), m = calMonth.getMonth(), r = range();
  let a = r.from, b = r.to;
  if (S.period === 'range' && pickStart) { a = pickStart; b = hover || pickStart; if (a > b) [a, b] = [b, a]; }
  const first = new Date(y, m, 1).getDay(), days = new Date(y, m + 1, 0).getDate();
  const help = S.period === 'range' ? (pickStart ? `시작일 ${dot(pickStart)}. 종료일을 선택하세요.` : '시작일을 선택하세요. 최대 24개월까지 볼 수 있습니다.')
    : S.period === 'day' ? '조회할 날짜를 선택하세요.' : `선택한 날짜까지 최근 ${S.period === 'week' ? '7일' : '한 달'}을 조회합니다.`;
  cal.innerHTML = `<div class="calhead"><button data-m="-12" aria-label="이전 해">«</button><button data-m="-1" aria-label="이전 달">‹</button><span aria-live="polite">${y}년 ${m + 1}월</span>
    <button data-m="1" aria-label="다음 달" ${iso(new Date(y, m + 1, 1)) > TODAY ? 'disabled' : ''}>›</button><button data-m="12" aria-label="다음 해" ${iso(new Date(y + 1, m, 1)) > TODAY ? 'disabled' : ''}>»</button></div>
    <div class="calgrid">${[...'일월화수목금토'].map(x => `<span>${x}</span>`).join('')}${'<span></span>'.repeat(first)}${Array.from({ length: days }, (_, i) => {
      const s = iso(new Date(y, m, i + 1)), on = s === a || s === b;
      return `<button data-d="${s}" aria-label="${m + 1}월 ${i + 1}일" ${on ? 'aria-current="date"' : ''} class="${on ? 'on' : s > a && s < b ? 'in' : ''}" ${s > TODAY ? 'disabled' : ''}>${i + 1}</button>`;
    }).join('')}</div><p class="calhelp">${help}</p>`;
}
cal.onclick = e => {
  e.stopPropagation();
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.m) { calMonth.setMonth(calMonth.getMonth() + +b.dataset.m); drawCal(); cal.querySelector(`[data-m="${b.dataset.m}"]`)?.focus(); return; }
  const d = b.dataset.d;
  if (S.period !== 'range') { S.base = d; S.picked = true; loadTop(); $('#datebtn').focus(); return; }
  if (!pickStart) { pickStart = d; drawCal(); cal.querySelector(`[data-d="${d}"]`)?.focus(); return; }
  [S.from, S.to] = pickStart < d ? [pickStart, d] : [d, pickStart];
  pickStart = null; loadTop(); $('#datebtn').focus();
};
$('#datebtn').onclick = e => { e.stopPropagation(); cal.hidden ? openCal() : closeCal(); };
document.addEventListener('click', e => { if (!cal.hidden && !e.target.closest('.datewrap')) closeCal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !cal.hidden) { closeCal(); $('#datebtn').focus(); } });

/* ---------- 조작 ---------- */
$('#period').onclick = e => {
  const v = e.target.dataset.v;
  if (!v) return;
  e.stopPropagation();
  if (v === 'range') {
    if (S.period !== 'range') { const r = range(); S.from = r.from || TODAY; S.to = r.to || TODAY; S.period = 'range'; pressed($('#period'), v); }
    openCal(); return;
  }
  S.period = v; S.picked = false; S.base = v === 'day' ? '' : TODAY;   // 일간은 신고가 있는 가장 최근 날짜
  pressed($('#period'), v); loadTop();
};
$('#type').onclick = e => { const v = e.target.dataset.v; if (!v || v === S.type) return; S.type = v; pressed($('#type'), v); if (S.period === 'day' && !S.picked) S.base = ''; loadTop(); };
$('#sort').onchange = e => { S.sort = e.target.value; loadTop(); };
$('#radius').onclick = e => { const v = e.target.dataset.v; if (!v || !S.key) return; S.radius = v; pressed($('#radius'), v); loadShops(S.key, aptSeq); };
let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => APT && $('#chart') && renderPrice(), 200); });

/* ---------- 약도 ---------- */
(async () => {
  if (!hasMap) return;
  const at = [36.4850399, 127.2996146];
  const m = L.map('officemap', { scrollWheelZoom: false }).setView([at[0] + .0004, at[1]], 17);
  tiles(m);
  L.marker(at, { interactive: false, zIndexOffset: 1000, icon: L.divIcon({ className: '', html: '<div class="opin"><img src="logo.svg" alt="">심플부동산 107호</div>', iconSize: [0, 0] }) }).addTo(m);
  try {
    const { bus } = await api('office', {});
    bus.forEach(b => L.circleMarker([b.lat, b.lon], { radius: 6, color: '#fff', weight: 2, fillColor: '#257de0', fillOpacity: 1 }).bindTooltip(`${esc(b.name)} 정류장`).addTo(m));
    if (bus.length) $('#officebus').textContent = `가까운 버스정류장: ${bus.slice(0, 2).map(b => `${b.name} (${distText(b.d)})`).join(', ')}`;
  } catch { /* 정류장 표시는 부가 정보 */ }
})();

loadTop();
