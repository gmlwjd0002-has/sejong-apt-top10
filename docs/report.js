'use strict';
/* 인쇄·PDF 용 A4 자료 (3쪽): 1 순위, 2 단지 정보와 시세, 3 생활 인프라와 상권
   화면에 불러온 데이터를 그대로 쓴다. Ctrl+P 로 인쇄해도 같은 자료가 나온다. */
(() => {
  const box = document.createElement('div');
  box.id = 'report';
  box.setAttribute('aria-hidden', 'true');
  document.body.append(box);

  const ceo = `<div class="r-ceo"><img src="ceo.jpg" width="92" height="92" alt=""><div><b>심플부동산공인중개사</b><span>대표 노희정, 중개사무소 등록번호 36110-2025-00015</span><strong>010-8270-5700</strong><span>세종시 한누리대로 2016, 타임빌딩 107호</span></div></div>`;
  const sheet = (title, sub, body, no) => `<section class="sheet"><header><div><h1>${title}</h1><p>${sub}</p></div>
    <div class="r-brand"><img src="logo.svg?v=3" width="30" height="30" alt=""><span><b>심플부동산</b><br>010-8270-5700</span></div></header>
    ${body}<footer>자료: 국토교통부, 소상공인시장진흥공단, © OpenStreetMap 기여자. ${dot(TODAY)} 출력, 참고용이며 법적 효력이 없습니다.<span>${no} / 3</span></footer></section>`;
  const copy = sel => { const e = document.querySelector(sel); return e ? e.outerHTML.replace(/ id="[^"]*"/g, '') : ''; };

  function build() {
    if (!APT || !TOP) return false;
    const a = APT.apt, r = range(), period = r.from === r.to ? dot(TOP.from) : `${dot(TOP.from)} ~ ${dot(TOP.to)}`;
    const place = esc(S.dong || '세종시 전체'), by = { price: '최고가', ppa: '평당가', count: '거래량' }[S.sort];
    const rows = TOP.items.map(i => `<tr${i.k === a.k ? ' class="me"' : ''}><td>${i.rank}</td><td><b>${esc(i.name)}</b></td><td>${esc(i.dong)}</td><td class="r">${i.area}㎡</td><td class="r">${i.floor}층</td><td>${dot(i.date)}</td><td class="r"><b>${priceText(i)}</b></td>${S.type === 'wolse' ? '' : `<td class="r">${n0(i.ppa)}만</td>`}<td class="r">${n0(i.count)}건</td></tr>`).join('');
    const p1 = `<table><thead><tr><th>순위</th><th>아파트</th><th>동</th><th class="r">전용면적</th><th class="r">층</th><th>계약일</th><th class="r">${S.type === 'wolse' ? '보증금 / 월세' : '금액'}</th>${S.type === 'wolse' ? '' : '<th class="r">평당가</th>'}<th class="r">거래량</th></tr></thead><tbody>${rows || '<tr><td colspan="9">이 기간에 신고된 거래가 없습니다.</td></tr>'}</tbody></table><p class="r-note r-foot">금액은 단지별 대표 거래 1건, 거래량은 기간 안에 신고된 건수입니다.${S.type === 'wolse' ? '' : ' 평당가는 전용면적 3.3㎡당 가격입니다.'}</p>
      <h2>동별 시세 비교</h2><p class="r-note">${esc($('#dongnote').textContent.split('. ')[0])}</p><div class="r-dongs">${$('#dongs').innerHTML}</div>${ceo}`;

    const ar = +$('#area').value, list = APT.deals.filter(x => Math.floor(x.area) === ar);
    const deals = list.slice(0, 8).map(x => `<tr><td>${dot(x.date)}</td><td>${TYPE[x.type]}</td><td class="r">${x.floor}층</td><td class="r"><b>${priceText(x)}</b></td></tr>`).join('');
    const p2 = `<h2>단지 정보</h2>${copy('#info .facts')}<h2>시세 추이 <small>전용 ${ar}㎡, 최근 ${APT.months}개월</small></h2>
      <div class="legend"><span><i style="background:#a87c1a"></i>매매</span><span><i style="background:#3d5a80"></i>전세 보증금</span><span>선은 월평균</span></div><div class="chart r-chart"></div>
      <h2>최근 거래 <small>전용 ${ar}㎡</small></h2><table><thead><tr><th>계약일</th><th>유형</th><th class="r">층</th><th class="r">금액</th></tr></thead><tbody>${deals || '<tr><td colspan="4">신고된 거래가 없습니다.</td></tr>'}</tbody></table>`;

    const inf = INFRA && INFRA.k === a.k ? INFRA.groups.filter(g => g.items.length).map(g => `<div><h3>${g.title}</h3>${g.items.slice(0, 3).map(i => `<p><span>${esc(i.name)}</span><b>${distText(i.d)}</b></p>`).join('')}</div>`).join('') : '';
    const shop = SHOP && SHOP.k === a.k && SHOP.total ? `${copy('#shops .quick')}<div class="r-shops">${[...document.querySelectorAll('#shops .shopgrid > .panel')].slice(0, 2).map(e => e.outerHTML).join('')}</div>
      ${SHOP.brands.length ? `<h3>주변 브랜드 매장</h3><div class="chips">${SHOP.brands.slice(0, 14).map(([n, , m]) => `<span class="chip">${esc(n)} ${distText(m)}</span>`).join('')}</div>` : ''}` : (SHOP && SHOP.k === a.k ? '<p>반경 안에 등록된 점포가 없습니다.</p>' : '<p>상권 정보를 불러오지 못했습니다. 잠시 후 다시 인쇄해 주세요.</p>');
    const p3 = `<h2>생활 인프라 <small>단지 중심에서 잰 직선거리</small></h2><div class="r-infra">${inf || (INFRA && INFRA.k === a.k ? '<p>주변 시설 정보가 없습니다.</p>' : '<p>주변 시설을 불러오지 못했습니다. 잠시 후 다시 인쇄해 주세요.</p>')}</div>
      <h2>주변 상권 <small>반경 ${distText(+S.radius)}</small></h2>${shop}${ceo}`;

    const addr = esc(`세종시 ${a.road || `${a.dong} ${a.jibun}`}`);
    box.innerHTML = sheet(`${place} 아파트 ${TYPE[S.type]} TOP 10`, `${period}, ${by} 순`, p1, 1) +
      sheet(esc(a.name), `${addr} (${esc(a.dong)})`, p2, 2) + sheet(`${esc(a.name)} 주변 정보`, addr, p3, 3);
    const c = box.querySelector('.r-chart');
    chart(c, list.filter(x => x.type === 'sale'), list.filter(x => x.type === 'jeonse'));
    c.querySelectorAll('text').forEach(t => t.setAttribute('style', 'font:12px sans-serif;fill:#6a5d48'));
    // 항목이 많은 단지는 2쪽이 넘치지 않도록 거래 행을 줄인다
    const s2 = box.children[1], foot = s2.querySelector('footer'), t = s2.querySelector('table');
    while (t.getBoundingClientRect().bottom > foot.getBoundingClientRect().top - 6 && t.tBodies[0].rows.length > 2) t.tBodies[0].lastElementChild.remove();
    return true;
  }

  // 사진·로고가 그려진 뒤에 출력한다
  const ready = async () => {
    await S.loading;
    if (!build()) throw new Error('아직 데이터를 불러오는 중입니다. 잠시 후 다시 눌러주세요.');
    await Promise.all([...box.querySelectorAll('img')].map(i => i.decode().catch(() => {})));
  };
  const lib = (src, integrity) => new Promise((ok, no) => {
    const s = Object.assign(document.createElement('script'), { src, integrity, crossOrigin: 'anonymous', onload: ok });
    s.onerror = () => { s.remove(); no(new Error('PDF 도구를 불러오지 못했습니다. 인쇄 버튼을 누른 뒤 대상에서 "PDF로 저장"을 선택하세요.')); };
    document.head.append(s);
  });
  async function pdf() {
    await ready();
    if (!window.html2canvas) await lib('https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js', 'sha384-ZZ1pncU3bQe8y31yfZdMFdSpttDoPmOZg2wguVK9almUodir1PghgT0eY7Mrty8H');
    if (!window.jspdf) await lib('https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js', 'sha384-en/ztfPSRkGfME4KIm05joYXynqzUgbsG5nMrj/xEFAHXkeZfO3yMK8QQ+mP7p1/');
    const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
    for (const [i, el] of [...box.querySelectorAll('.sheet')].entries()) {
      const c = await window.html2canvas(el, { scale: 2, backgroundColor: '#ffffff', logging: false, windowWidth: 1360 });
      if (i) doc.addPage();
      doc.addImage(c.toDataURL('image/jpeg', .92), 'JPEG', 0, 0, 210, 297);
    }
    return doc;
  }
  window.makePdf = pdf;

  const run = (btn, busy, fn) => async () => {
    const label = btn.textContent, msg = $('#outmsg');
    btn.disabled = true; btn.textContent = busy; msg.textContent = '';
    try { await fn(); } catch (e) { console.error(e); msg.textContent = e.message; }
    btn.disabled = false; btn.textContent = label;
  };
  $('#print').onclick = run($('#print'), '준비 중', async () => { await ready(); window.print(); });
  $('#pdf').onclick = run($('#pdf'), 'PDF 만드는 중', async () => { (await pdf()).save(`${APT.apt.name.replace(/[\\/:*?"<>|]/g, '')}_심플부동산.pdf`); });
  addEventListener('beforeprint', () => { build(); });
})();
