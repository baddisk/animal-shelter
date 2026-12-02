const API_BASE = '/api';
const ITEMS_PER_PAGE = 20;
const MAX_GALLERY_IMAGES = 16;

let allAnimals = [];
let currentStatsFilter = 'all';
let currentStatusFilter = 'all';   // all | foster | adopting | confirmed | news
let currentPage = 1;
let pendingDetailId = null;
let isModalOpen = false;

let modalImages = [];
let modalImageIndex = 0;
let extraImagesCache = new Map();
let activeAnimal = null; // 목록이 재정렬되어도 열린 모달은 같은 개체를 참조한다.
let currentLogs = null;            // 상세 모달의 케어 로그 (null = 로딩중)
const logsCache = new Map(), logsInflight = new Map();
let detailRevision = 0; // 같은 개체를 닫았다 다시 열거나, 더 새 스냅샷이 도착한 경우도 구별한다.

let pointerStartX = 0;
let pointerStartY = 0;
let pointerDeltaX = 0;
let pointerDeltaY = 0;
let pointerStartAt = 0;
let pointerActive = false;
let pointerId = null;
let pointerType = '';
let swipeLocked = null;

// 갤러리 전환 상태. 선택 즉시 작은 미리보기를 표시하고, 큰 이미지는
// 백그라운드에서 디코딩한 뒤 같은 <img>에 교체한다.
let modalImageLoadToken = 0;
let modalQualityFrame = 0;
let isModalGalleryLoading = false;
const modalFullImageLoads = new Map(); // url → Promise (브라우저 중복 다운로드 방지)
const extraImagesInflight = new Map();

const PLACEHOLDER_SVG = 'data:image/svg+xml,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
    <rect width="400" height="300" fill="#e2e8f0"/>
    <text x="50%" y="45%" dominant-baseline="middle" text-anchor="middle" font-size="36">🐾</text>
    <text x="50%" y="65%" dominant-baseline="middle" text-anchor="middle" fill="#64748b" font-size="14" font-weight="bold" font-family="sans-serif">사진 준비중</text>
  </svg>`
);

// /a/:id 같은 경로형 공유 페이지에서도 /logo.svg를 가리켜야 한다.
const SHELTER_LOGO_SRC = '/logo.svg';

// ==============================================================
// 🆕 상태 오버레이 + 케어 타임라인
// ==============================================================
function isCustomStatus(value) {
  return careStatusKey(value) !== 'none';
}

const LOG_TYPES = {
  notice:   { label: '공고',      icon: '📢', color: '#F59E0B' },
  intake:   { label: '입소',      icon: '📍', color: '#0EA5E9' },
  medical:  { label: '치료',      icon: '💉', color: '#EF4444' },
  surgery:  { label: '수술',      icon: '🏥', color: '#8B5CF6' },
  vaccine:  { label: '접종·예방', icon: '🛡️', color: '#10B981' },
  care:     { label: '케어·일상', icon: '🐾', color: '#64748B' },
  foster:   { label: '임시보호',  icon: '🏡', color: '#F97316' },
  adopting: { label: '입양 진행', icon: '🤝', color: '#EC4899' }, // 과거 기록의 종류는 그대로 보존
  confirmed: { label: CUSTOM_STATUS.confirmed.label, icon: '✅', color: CUSTOM_STATUS.confirmed.color },
  note:     { label: '소식',      icon: '📝', color: '#14B8A6' }
};

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ==============================================================
// 📊 이용 집계 (P1-1) — 개인정보 없이 집계값만 전송
//    sendBeacon 은 페이지를 닫아도 전송을 보장한다.
// ==============================================================
const TRACK_ENDPOINT = `${API_BASE}/track`;
function track(event, id, meta = {}) {
  try {
    const payload = JSON.stringify({ event, id: id || null, meta });
    if (navigator.sendBeacon &&
        navigator.sendBeacon(TRACK_ENDPOINT, new Blob([payload], { type: 'application/json' }))) return;
    fetch(TRACK_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true
    }).catch(() => {});
  } catch (_) { /* 집계가 화면 동작을 방해하지 않도록 */ }
}

// 머문 시간 — 페이지를 떠날 때(숨김/닫기) 지금까지의 체류 초를 보낸다
let dwellSentAt = Date.now();
function flushDwell() {
  const now = Date.now();
  const sec = Math.round((now - dwellSentAt) / 1000);
  if (sec < 1) return;
  if (activeAnimal) {
    track('detail_close', getDesertionNo(activeAnimal), { seconds: sec });
  }
  dwellSentAt = now;
  const id = activeAnimal
    ? getDesertionNo(activeAnimal) : null;
  track('dwell_time', id, { seconds: sec });
}

// 로컬 경로(/img, /uploads)는 프록시 없이, 절대 URL은 이미지 프록시로.
// w 를 주면 서버가 해당 폭으로 축소·WebP 변환해 내려준다 (P0-4)
function photoSrc(p, w) {
  const s = String(p || '');
  if (!s) return '';
  if (s.startsWith('/')) return s;
  const base = `${API_BASE}/image-proxy?url=${encodeURIComponent(s)}`;
  return w ? `${base}&w=${w}` : base;
}

// 지금 걸려 있는 필터 요약(없으면 null) — filter_used 집계용
let defaultFilterDates = null;
function activeFilterSummary() {
  const f = {};
  const upkind = document.getElementById('upkind')?.value;
  if (upkind) f.upkind = upkind;
  const bgnde = document.getElementById('bgnde')?.value;
  const endde = document.getElementById('endde')?.value;
  if (defaultFilterDates && (bgnde !== defaultFilterDates.bgnde || endde !== defaultFilterDates.endde)) {
    f.bgnde = bgnde; f.endde = endde;
  }
  if (currentStatsFilter !== 'all') f.stats = currentStatsFilter;
  if (currentStatusFilter !== 'all') f.status = currentStatusFilter;
  return Object.keys(f).length ? f : null;
}

// 카드/상세 뱃지: 보호소가 지정한 임시보호·입양 단계가 API 상태보다 우선
function systemStateText(animal) {
  return (animal.processState || '').includes('공고') ? '📢 공고중' : CUSTOM_STATUS.none.label;
}
function badgeFor(animal) {
  const key=careStatusKey(animal.customStatus);
  if(key==='none' && (animal.processState || '').includes('공고')) {
    return {text:systemStateText(animal), cls:'badge-notice', color:'#F59E0B'};
  }
  const {label,cls,color}=CUSTOM_STATUS[key];
  return {text:label,cls,color};
}

window.handleImgError = function (img) {
  if (!img || img.dataset.fallback === '1') return;
  img.dataset.fallback = '1';
  img.onerror = null;
  img.src = PLACEHOLDER_SVG;
};

document.addEventListener('DOMContentLoaded', () => {
  setDefaultListDates();

  // 딥링크: /a/:id 로 진입한 경우 서버가 심어준 __CARELINK_BOOT__ 사용(P0-2),
  //          기존 #detail/... 해시 링크도 그대로 동작한다(호환 유지)
  const bootId = window.__CARELINK_BOOT__ || null;
  pendingDetailId = bootId || parseDetailHash();
  pendingDetailSource = bootId ? 'link' : 'hash';
  setupStatusFilterEvents(); // 캐시된 카드의 수를 표시하기 전에 필터 칩부터 만든다.
  const cached = readListCache();
  if (cached !== null) applyList(cached);
  searchAnimals(false);

  document.getElementById('searchBtn').addEventListener('click', () => {
    searchAnimals(true);
  });
  
  // 축종 목록은 서버에서 전체를 받아 브라우저에서 즉시 필터링한다.
  // 그래야 보호중 개체수는 항상 전체값을 유지하면서 선택 축종 카드만 강조할 수 있다.
  document.getElementById('upkind').addEventListener('change', () => {
    currentStatsFilter = statsFilterFromUpkind(document.getElementById('upkind').value);
    currentPage = 1;
    updateStatsActiveCard();
    renderPage(false);
  });

  ['bgnde', 'endde'].forEach((id) => {
    document.getElementById(id).addEventListener('change', () => {
      customDateRange = true;
      currentPage = 1;
      searchAnimals(false);
    });
  });

  setupStatsFilterEvents();
  setupInfiniteScroll();
  setupTopButton();

  // 모달 닫기 — X·배경 클릭·ESC 모두 같은 경로(requestCloseModal)를 지난다.
  // pushState 로 쌓은 히스토리는 뒤로가기로 정리되고, 브라우저/안드로이드
  // 하드웨어 뒤로가기(popstate)도 같은 코드로 닫힌다 (P0-3)
  document.getElementById('modalClose').addEventListener('click', requestCloseModal);
  document.getElementById('modal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) requestCloseModal();
  });
  
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') requestCloseModal();
    if (isModalOpen && modalImages.length > 1) {
      if (e.key === 'ArrowRight') showModalImageByIndex(modalImageIndex + 1);
      if (e.key === 'ArrowLeft') showModalImageByIndex(modalImageIndex - 1);
    }
  });

  // 뒤로가기/앞으로가기 — 상세가 열려 있으면 닫고, 히스토리 안에서
  // 다른 개체 상세로 이동했으면 그 개체를 보여준다 (P0-3)
  window.addEventListener('popstate', handlePopState);
  // 카드 사진으로 시작한 모달만 회전/창 크기 변경/브라우저 확대 시 화질을 재평가한다.
  window.addEventListener('resize', queueModalQualityCheck, { passive: true });
  window.visualViewport?.addEventListener('resize', queueModalQualityCheck, { passive: true });

  document.getElementById('modalBody').addEventListener('click', onInstaClick);
  window.addEventListener('message', onInstaPlayerMessage);

  // 입양 문의(전화 걸기) 집계 — 위임 처리 (P1-1)
  document.getElementById('modalBody').addEventListener('click', (e) => {
    const tel = e.target && e.target.closest ? e.target.closest('a[href^="tel:"]') : null;
    if (tel && activeAnimal) {
      track('adopt_inquiry', getDesertionNo(activeAnimal));
      track('reserve_click', getDesertionNo(activeAnimal));
    }
  });

  setupResumeEvents();
  window.addEventListener('pagehide', flushDwell);
});

function setSearchBtnLoading(isLoading) {
  const btn = document.getElementById('searchBtn');
  if (!btn) return;
  if (isLoading) {
    btn.disabled = true;
    btn.dataset.prevHtml = btn.innerHTML;
    btn.innerHTML = '<i class="fas fa-sync-alt fa-spin"></i> 새로고침 중...';
  } else {
    btn.disabled = false;
    if (btn.dataset.prevHtml) btn.innerHTML = btn.dataset.prevHtml;
  }
}

// ==============================================================
// 🔗 딥링크 · 히스토리 (P0-2 공유 주소 + P0-3 뒤로가기)
// ==============================================================
let pendingDetailSource = null; // 'link' | 'hash'
let modalHistoryPushed = false; // 상세 열람 항목을 pushState 로 쌓았는가

function getShareId(animalOrNoticeNo) {
  const raw = typeof animalOrNoticeNo === 'string' ? animalOrNoticeNo : String(animalOrNoticeNo?.noticeNo || '');
  let id = raw.trim().replace(/[가-힣]+/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
  const m = id.match(/(\d{4}-\d+)/);
  if (m) return m[1];
  return id;
}

// 링크 복사용 주소 — 우선순위: 짧은 주소 /s/코드 → 경로형 /a/아이디 (P1-3, P0-2)
function getDetailShareUrl(animal) {
  const origin = window.location.origin;
  if (animal?.shortCode) return `${origin}/s/${animal.shortCode}`;
  const id = animal?.shareId || getShareId(animal);
  if (!id) return origin + window.location.pathname;
  return `${origin}/a/${id}`;
}

// 공유 시트·공유용 주소 — 미리보기(OG)가 확실한 경로형 주소 (P0-2)
function getDetailSharePageUrl(animal) {
  const origin = window.location.origin;
  const id = animal?.shareId || getShareId(animal);
  if (!id) return origin + window.location.pathname;
  return `${origin}/a/${id}`;
}

function parseDetailHash() {
  const m = (window.location.hash || '').match(/^#detail\/([^/?#]+)/i);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]).trim();
  } catch {
    return m[1].trim();
  }
}

function setDetailHash(shareId) {
  const next = shareId ? `#detail/${shareId}` : '';
  if ((window.location.hash || '') === next) return;
  if (next) history.replaceState(null, '', next);
  else history.replaceState(null, '', window.location.pathname + window.location.search);
}

function openDetailByShareId(shareId, opts = {}) {
  if (!shareId) return false;
  const target = String(shareId).trim().toLowerCase();
  const idx = allAnimals.findIndex(a => [a.shareId, getShareId(a), a.noticeNo, getDesertionNo(a)]
    .some(id => id && String(id).trim().toLowerCase() === target));
  if (idx < 0) return false;

  const filtered = getFilteredAnimals();
  const filteredIndex = filtered.indexOf(allAnimals[idx]);
  if (filteredIndex >= 0) {
    const neededPage = Math.floor(filteredIndex / ITEMS_PER_PAGE) + 1;
    while (currentPage < neededPage) {
      currentPage++;
      renderPage(true);
    }
  }
  showDetail(idx, opts);
  return true;
}

// 뒤로가기(popstate) — 상세 모달이 열려 있으면 닫고(히스토리는 이미 이동했으므로
// URL 정리 불필요), 다른 상세 해시로 이동했으면 그 개체를 다시 띄운다.
// 안드로이드 하드웨어 뒤로가기도 popstate 를 발생시키므로 함께 해결된다. (P0-3)
function handlePopState() {
  const id = parseDetailHash();
  if (id) {
    // bfcache 복원 직후 같은 상세의 popstate가 연달아 와도 재열람으로 처리하지 않는다.
    if (isModalOpen && activeAnimal && id === (activeAnimal.shareId || getShareId(activeAnimal))) return;
    if (allAnimals.length === 0) {
      pendingDetailId = id;
      pendingDetailSource = 'history';
    } else {
      openDetailByShareId(id, { pushHistory: false, source: 'history' });
    }
  } else if (isModalOpen) {
    closeModal({ skipHashClear: true });
  }
}

function statsFilterFromUpkind(upkind) {
  return ({ '417000': 'dog', '422400': 'cat', '429900': 'etc' })[String(upkind || '')] || 'all';
}

function upkindFromStatsFilter(statsFilter) {
  return ({ dog: '417000', cat: '422400', etc: '429900' })[statsFilter] || '';
}

const LIST_CACHE_KEY = 'gs_list_v1';
const LIST_TTL = 6 * 3600_000;
const REFRESH_AFTER_MS = 2 * 60 * 1000;
let lastListFetchAt = null; // 캐시 선표시·실패는 성공한 네트워크 조회가 아니다.
let listRequest = 0, listPending = false, hasPaintedList = false, customDateRange = false;
let listToastTimer;

function setDefaultListDates() {
  const day = new Date(Date.now() + 9 * 3600_000), from = new Date(day);
  from.setUTCFullYear(from.getUTCFullYear() - 1);
  if (from.getUTCMonth() !== day.getUTCMonth()) from.setUTCDate(0);
  defaultFilterDates = {bgnde:from.toISOString().slice(0, 10), endde:day.toISOString().slice(0, 10)};
  for (const [id, value] of Object.entries(defaultFilterDates)) {
    const input = document.getElementById(id);
    if (input.value !== value) input.value = value;
  }
}
function setupResumeEvents() {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushDwell();
    else if (document.visibilityState === 'visible') refreshIfStale('visible');
  });
  window.addEventListener('pageshow', e => { if (e.persisted) refreshIfStale('bfcache'); });
  window.addEventListener('online', () => refreshIfStale('online'));
}
function listSignature() {
  // 이 비교값은 현재 탭의 메모리에서만 쓴다. 통계로 보내거나 캐시에 기록하지 않는다.
  return JSON.stringify(allAnimals.map(a => [
    getDesertionNo(a), a.customStatus || '', a.updTm || '', a.popfile1 || '', a.logCount || 0
  ]));
}
function showToast(message) {
  const el = document.getElementById('listUpdateToast');
  if (!el) return;
  clearTimeout(listToastTimer);
  el.textContent = message;
  el.classList.add('show');
  listToastTimer = setTimeout(() => {
    el.classList.remove('show');
    el.textContent = '';
  }, 3000);
}
async function refreshIfStale(reason) {
  if (listPending || navigator.onLine === false) return;
  // 숨은 탭에서 연결만 돌아온 경우에는 실제로 화면을 볼 때 한 번 조회한다.
  if (reason === 'online' && document.visibilityState === 'hidden') return;
  if (lastListFetchAt !== null && Date.now() - lastListFetchAt < REFRESH_AFTER_MS) return;
  // 자정 넘게 떠 있던 기본 '최근 1년'만 이동한다. 직접 고른 날짜·축종·상태는 그대로 둔다.
  if (!customDateRange && defaultFilterDates && listScope(listDates()) === 'recent-year') setDefaultListDates();
  const before = listSignature();
  const request = searchAnimals(false), serial = listRequest;
  if (await request && serial === listRequest && before !== listSignature()) {
    showToast('새 정보로 업데이트했어요');
  }
}

function listDates() {
  return { bgnde:document.getElementById('bgnde').value, endde:document.getElementById('endde').value };
}
function listScope(dates) {
  return dates.bgnde === defaultFilterDates.bgnde && dates.endde === defaultFilterDates.endde ? 'recent-year' : `${dates.bgnde}/${dates.endde}`;
}
function readListCache() {
  try {
    const c = JSON.parse(localStorage.getItem(LIST_CACHE_KEY) || 'null');
    const age = Date.now() - c?.t, dates = listDates();
    if (!c || !Number.isFinite(age) || age < 0 || age >= LIST_TTL || !Array.isArray(c.items) ||
        (c.scope || 'recent-year') !== listScope(dates)) return null;
    // 자정이 지나도 어제의 기본 목록을 먼저 쓸 수 있다. 범위를 벗어난 개체는 제외한다.
    const from = dates.bgnde.replace(/-/g,''), to = dates.endde.replace(/-/g,'');
    return c.items.filter(a => a && (!a.happenDt || ((!from || a.happenDt >= from) && (!to || a.happenDt <= to)))).map(cachedCard);
  } catch (_) { return null; }
}
// 서버의 디스크 사본처럼 카드 복원에 필요한 동물 필드만 영속화한다.
// 상담 전화·직원 정보·자유기재 위치/특징·케어 로그 제목을 localStorage에 넣지 않는다.
function cachedCard(a) {
  const contact=window.CarelinkShelterContact?.registered(a);
  const r=contact ? {shelterContactId:contact.id} : {};
  if (a.cardPhotoFit === 'contain') r.cardPhotoFit = 'contain'; // 공개 표지의 표시 방식만 캐시에 남긴다.
  const post=instagramUrlOf(a);if(post)r.instagramUrl=post; // 정규 게시물 주소만, 쿼리/방문자 정보 제외
  const fields='desertionNo noticeNo happenDt noticeSdt noticeEdt processState updTm upKindCd upKindNm kindCd kindNm kindFullNm age weight sexCd neuterYn colorCd customStatus statusUpdatedAt logCount shareId shortCode'.split(' ');
  for(const k of fields) if (typeof a[k]==='number' || (typeof a[k]==='string' && a[k].length<=160 && !/[<>@\r\n]/.test(a[k]) &&
      !/\b\d{1,3}(?:\.\d{1,3}){3}\b|(?:^|\D)0\d{1,2}[- ]\d{3,4}[- ]\d{4}(?:$|\D)/.test(a[k]))) r[k]=a[k];
  for(let i=1;i<=8;i++){
    const k='popfile'+i,v=a[k];if(typeof v!=='string'||v.length>2048||/[<>"'\s\\]/.test(v))continue;
    if(/^\/(img|uploads)\/[\w/.-]+$/i.test(v)&&!v.includes('..')){r[k]=v;continue;}
    try{const u=new URL(v);if(['http:','https:'].includes(u.protocol)&&!u.port&&!u.hash&&!u.username&&!u.password&&!/;|@|%40/i.test(u.pathname)&&
      (u.hostname==='animal.go.kr'||u.hostname.endsWith('.animal.go.kr')||u.hostname==='apis.data.go.kr')&&
      [...u.searchParams].every(([k,x])=>(k==='pid'&&x==='desertion_shelter')||(k==='cmd'&&x==='fileDownload')||(/^(f_id|f_seq|fileNo|fileSn|fileId|atchFileId)$/i.test(k)&&/^\d{1,24}$/.test(x))))r[k]=v;}catch(_){}
  }
  return r;
}
function writeListCache(items, dates = listDates()) {
  try { localStorage.setItem(LIST_CACHE_KEY, JSON.stringify({t:Date.now(), items:items.map(cachedCard), scope:listScope(dates)})); }
  catch (_) { /* 사생활 보호 모드·용량 초과는 화면 동작에 영향 없음 */ }
}
function keepListPosition(paint) {
  const x = window.scrollX, y = window.scrollY;
  paint();
  if (hasPaintedList && (x !== window.scrollX || y !== window.scrollY)) window.scrollTo({left:x, top:y, behavior:'instant'});
}
function applyList(items) {
  keepListPosition(() => {
    document.getElementById('listNotice').hidden = true;
    allAnimals = items;
    currentPage = Math.min(currentPage, Math.max(1, Math.ceil(getFilteredAnimals().length / ITEMS_PER_PAGE)));
    updateStatsActiveCard(); updateStats(); updateStatusChips(); renderPage(false);
    refreshOpenDetail();
  });
  hasPaintedList = true;
  // 오래된 캐시에 QR 개체가 없으면 ID를 지우지 않고 새 목록이 올 때 한 번 더 찾는다.
  if (!isModalOpen && pendingDetailId && openDetailByShareId(pendingDetailId, {pushHistory:false, source:pendingDetailSource || 'link'})) {
    pendingDetailId = null; pendingDetailSource = null;
  }
}
async function searchAnimals(forceRefresh = false) {
  const serial = ++listRequest, dates = listDates();
  listPending = true;
  const notice = document.getElementById('listNotice');
  if (!hasPaintedList) { notice.hidden = true; showLoading(true); }
  if (forceRefresh) setSearchBtnLoading(true);
  try {
    const params = new URLSearchParams(dates);
    const res = await fetch(`${API_BASE}/animals?${params}`, {cache:forceRefresh ? 'no-store' : 'no-cache'});
    if (!res.ok) throw new Error('목록 요청 실패');
    const {items} = await res.json();
    if (serial !== listRequest) return false;
    if (!Array.isArray(items) || items.some(a=>!a || (!getDesertionNo(a) && !a.noticeNo))) throw new Error('목록 응답 오류');
    applyList(items);
    lastListFetchAt = Date.now();
    // 렌더를 먼저 예약하고, 큰 JSON 직렬화·localStorage 쓰기는 그 뒤로 미룬다.
    const save = () => { if (serial === listRequest) writeListCache(items, dates); };
    if ('requestIdleCallback' in window) window.requestIdleCallback(save, {timeout:500}); else setTimeout(save,0);
    return true;
  } catch (_) {
    if (serial !== listRequest) return false;
    keepListPosition(() => {
      notice.classList.toggle('cached-warning', hasPaintedList);
      notice.textContent = hasPaintedList ? '새 목록을 받지 못해 마지막으로 불러온 목록을 표시합니다.' : '목록을 준비 중입니다. 잠시 후 다시 시도해 주세요.';
      notice.hidden = false;
    });
    return false;
  } finally {
    if (serial === listRequest) { listPending=false; showLoading(false); setSearchBtnLoading(false); }
  }
}

function getFilteredAnimals() {
  let list = allAnimals;
  if (currentStatsFilter === 'dog') list = list.filter(a => (a.kindFullNm || a.kindNm || a.kindCd || '').includes('개'));
  else if (currentStatsFilter === 'cat') list = list.filter(a => (a.kindFullNm || a.kindNm || a.kindCd || '').includes('고양이'));
  else if (currentStatsFilter === 'etc') list = list.filter(a => {
    const kind = a.kindFullNm || a.kindNm || a.kindCd || '';
    return !kind.includes('개') && !kind.includes('고양이');
  });
  if (isCustomStatus(currentStatusFilter)) {
    list = list.filter(a => a.customStatus === currentStatusFilter);
  } else if (currentStatusFilter === 'news') {
    list = list.filter(a => (a.logCount || 0) > 0);
  }
  return list;
}

function setupStatsFilterEvents() {
  ['total', 'dog', 'cat', 'etc'].forEach(type => {
    const el = document.querySelector(`.stat-card.${type}`);
    if (el) {
      el.addEventListener('click', () => {
        currentStatsFilter = type === 'total' ? 'all' : type;
        currentPage = 1;
        const upkind = document.getElementById('upkind');
        if (upkind) upkind.value = upkindFromStatsFilter(currentStatsFilter);
        updateStatsActiveCard();
        renderPage(false);
      });
    }
  });
}

function statusCountId(key) { return 'cnt'+key[0].toUpperCase()+key.slice(1); }
function publicCareFiltersHtml() {
  return Object.values(CUSTOM_STATUS).filter(s=>s.value!==null).map(({value,label})=>
    `<button type="button" class="status-chip chip-${value}" data-status="${value}">${label} <em id="${statusCountId(value)}">0</em></button>`).join('');
}
function setupStatusFilterEvents() {
  const wrap = document.getElementById('statusFilter');
  if (!wrap) return;
  const slot=wrap.querySelector('#careFilterSlot');
  if(slot){slot.insertAdjacentHTML('beforebegin',publicCareFiltersHtml());slot.remove();}
  wrap.querySelectorAll('.status-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      currentStatusFilter = chip.dataset.status || 'all';
      currentPage = 1;
      wrap.querySelectorAll('.status-chip').forEach((c) => c.classList.toggle('active', c === chip));
      renderPage(false);
    });
  });
}

function updateStatusChips() {
  const counts = {all:allAnimals.length, news:0};
  for(const {value} of Object.values(CUSTOM_STATUS))if(value!==null)counts[value]=0;
  allAnimals.forEach((a) => {
    if (isCustomStatus(a.customStatus)) counts[a.customStatus]++;
    if ((a.logCount || 0) > 0) counts.news++;
  });
  Object.entries(counts).forEach(([key, count]) => {
    const el = document.getElementById(statusCountId(key));
    if (el) el.textContent = count;
  });
}

function updateStatsActiveCard() {
  document.querySelectorAll('.stat-card').forEach(card => card.classList.remove('active'));
  const sel = currentStatsFilter === 'all' ? '.stat-card.total' : `.stat-card.${currentStatsFilter}`;
  const activeCard = document.querySelector(sel);
  if (activeCard) activeCard.classList.add('active');
}

// ==============================================================
// 🖼️ 이미지 중복 제거 및 수집
// ==============================================================
function getFilenameFromUrl(url) {
  if (!url) return '';
  const s = String(url);
  if (/f_seq=/i.test(s) || /f_id=/i.test(s)) {
    const id = (s.match(/f_id=(\d+)/i) || [])[1] || '';
    const seq = (s.match(/f_seq=(\d+)/i) || [])[1] || '';
    return `fid${id}_seq${seq}`.toLowerCase();
  }
  try {
    return decodeURIComponent(s.split('/').pop().split('?')[0]).toLowerCase();
  } catch {
    return (s.split('/').pop() || '').toLowerCase();
  }
}

function getDesertionNo(animal) {
  if (!animal) return '';
  return String(
    animal.desertionNo || animal.desertionNO || animal.DesertionNo || animal.desertionno || ''
  ).trim();
}

function extractAllImages(animal) {
  if (!animal) return [];
  const list = [];

  const push = (raw, key) => {
    if (!raw || typeof raw !== 'string') return;
    const cleanUrl = raw.trim();

    let url = null;
    if (/^https?:\/\//i.test(cleanUrl)) {
      // 용도별 폭으로 서버에 요청 (P0-4): 상세 큰 사진 1000, 썸네일 160
      url = photoSrc(cleanUrl, 1000);
    } else if (cleanUrl.startsWith('/')) {
      url = cleanUrl; // 데모/로컬 업로드 이미지
    }
    if (!url) return;

    list.push({
      key,
      url,
      // 카드 재사용이 불가능한 진입(QR 등)의 기본 미리보기는 400px이고,
      // 썸네일 선택 시에는 160px 이미지를 먼저 보여 준다.
      previewUrl: /^https?:\/\//i.test(cleanUrl) ? photoSrc(cleanUrl, 400) : url,
      thumbUrl: /^https?:\/\//i.test(cleanUrl) ? photoSrc(cleanUrl, 160) : url,
      rawUrl: cleanUrl,
      filename: getFilenameFromUrl(cleanUrl),
      isExtra: false,
      listLabel: `원본${list.length + 1}`
    });
  };

  for (let i = 1; i <= 10; i++) {
    for (const k of [`popfile${i}`, `popFile${i}`, `POPFILE${i}`]) {
      if (animal[k]) {
        push(animal[k], `popfile${i}`);
        break;
      }
    }
  }

  return list.map((img, i) => ({ ...img, num: i + 1, listLabel: `원본${i + 1}` }));
}

function mergeAllImagesSmart(baseImages, extraRawUrls) {
  const merged = [];
  const seenFilenames = new Set();

  (baseImages || []).forEach((img, idx) => {
    const fn = img.filename || getFilenameFromUrl(img.rawUrl);
    if (fn) seenFilenames.add(fn);
    merged.push({ ...img, num: merged.length + 1, isExtra: false, listLabel: `원본${idx + 1}` });
  });

  let crawlNo = 0;
  (Array.isArray(extraRawUrls) ? extraRawUrls : []).forEach((rawUrl, idx) => {
    let clean = String(rawUrl || '').trim();
    if (!clean) return;

    const fn = getFilenameFromUrl(clean);
    if (fn && seenFilenames.has(fn)) return; // 원본 중복 무시
    if (fn) seenFilenames.add(fn);

    crawlNo++;
    const local = clean.startsWith('/');
    merged.push({
      num: merged.length + 1,
      key: `crawl${idx + 1}`,
      url: local ? clean : photoSrc(clean, 1000),
      previewUrl: local ? clean : photoSrc(clean, 400),
      thumbUrl: local ? clean : photoSrc(clean, 160),
      rawUrl: clean,
      filename: fn,
      isExtra: true,
      listLabel: `크롤링${crawlNo}`
    });
  });

  return merged.slice(0, MAX_GALLERY_IMAGES).map((img, i) => ({ ...img, num: i + 1 }));
}

// 강제 재검증은 브라우저 메모리만 우회한다. 두 API 모두 서버 스냅샷/기록을 읽을 뿐이다.
// 실패(null)와 정상적인 빈 배열을 구분하고 늦은 응답이 더 새 캐시를 덮지 못하게 한다.
function readDetailArray(key, url, field, cache, flights, ttl, fresh) {
  const hit=cache.get(key);
  if (!fresh && flights.has(key)) return flights.get(key);
  if (!fresh && hit && Date.now()-hit.at < ttl) return Promise.resolve(hit.rows);
  const job=Promise.resolve().then(async()=>{
    const res=await fetch(url,{cache:'no-store'});
    if (!res.ok) throw new Error('상세 조회 실패');
    const rows=(await res.json())[field];
    if (!Array.isArray(rows) || rows.some(r=>field==='images' ? typeof r!=='string' : !r || typeof r!=='object')) throw new Error('상세 응답 오류');
    if (flights.get(key)===job) {
      if (field==='images' && !rows.length) cache.delete(key); // 다음 열람에서 추가 사진을 다시 확인
      else cache.set(key,{at:Date.now(),rows});
    }
    return rows;
  }).catch(()=>null).finally(()=>{ if (flights.get(key)===job) flights.delete(key); });
  flights.set(key,job);
  return job;
}
function fetchExtraImages(key, fresh=false) {
  const q=new URLSearchParams({desertionNo:key});
  return readDetailArray(key,`${API_BASE}/detail-images?${q}`,'images',extraImagesCache,extraImagesInflight,60_000,fresh);
}

// 카드 대표 이미지 — w=400(기본) / 800(고해상도) (P0-4)
function getThumbnailUrl(animal, w = 400) {
  const images = extractAllImages(animal);
  if (images.length === 0) return PLACEHOLDER_SVG;
  const raw = images[0].rawUrl;
  if (!/^https?:\/\//i.test(raw)) return images[0].url; // 로컬 데모 이미지
  return photoSrc(raw, w);
}

function setupInfiniteScroll() {
  const target = document.createElement('div');
  target.id = 'scrollAnchor';
  document.getElementById('animalGrid').insertAdjacentElement('afterend', target);
  new IntersectionObserver((entries) => {
    if (entries[0].isIntersecting) loadMoreAnimals();
  }, { rootMargin: '100px' }).observe(target);
}

function loadMoreAnimals() {
  if (currentPage * ITEMS_PER_PAGE < getFilteredAnimals().length) {
    currentPage++; renderPage(true);
  }
}

function setupTopButton() {
  const btn = document.createElement('button');
  btn.id = 'topBtn'; btn.className = 'btn-top hidden'; btn.innerHTML = '<i class="fas fa-arrow-up"></i>';
  document.body.appendChild(btn);
  btn.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
  window.addEventListener('scroll', () => {
    btn.classList.toggle('hidden', window.scrollY <= 300);
  });
}

function renderPage(isAppend = false) {
  const grid = document.getElementById('animalGrid');
  const noData = document.getElementById('noData');
  const filtered = getFilteredAnimals();

  if (filtered.length === 0) {
    grid.innerHTML = ''; noData.style.display = 'block'; return;
  }
  noData.style.display = 'none';

  const startIndex = isAppend ? (currentPage - 1) * ITEMS_PER_PAGE : 0;
  const pageItems = filtered.slice(startIndex, currentPage * ITEMS_PER_PAGE);

  const html = pageItems.map((animal) => {
    const realIndex = allAnimals.indexOf(animal);
    const kindText = formatKind(animal.kindFullNm || animal.kindNm || animal.kindCd);
    const sexNeuter = `${getSexIcon(animal.sexCd)} / ${animal.neuterYn === 'Y' ? '중성화O' : '중성화X'}`;
    const happenDt = formatDate(animal.happenDt);
    const imgSrc = getThumbnailUrl(animal, 400);
    const imgSrc2x = imgSrc.startsWith(`${API_BASE}/image-proxy`)
      ? getThumbnailUrl(animal, 800) : ''; // 고해상도 화면용(필요할 때만 내려받음)
    const badge = badgeFor(animal);
    const logCount = animal.logCount || 0;
    const mngSuffix = getDesertionNo(animal).slice(-5); // 관리번호 뒷자리 5자리
    const whole = animal.cardPhotoFit === 'contain';
    const labels = `<span class="card-badge ${badge.cls}" title="${escapeHtml(animal.processState || '')}">${badge.text}</span>
          <span class="card-kind">${escapeHtml(kindText)}</span>
          ${instagramUrlOf(animal)?'<span class="card-insta-mark" role="img" aria-label="인스타그램 게시물 있음" title="인스타그램 게시물 있음">▶</span>':''}
          ${logCount > 0 ? `<span class="card-news-pill" title="케어 기록 ${logCount}건"><i class="far fa-newspaper"></i> ${logCount}</span>` : ''}`;

    return `
      <div class="animal-card" data-animal-key="${escapeHtml(getDesertionNo(animal) || animal.noticeNo || '')}" onclick="showDetail(${realIndex}, { card: this })">
        <div class="card-image${whole ? ' card-image-whole' : ''}">
          <img src="${imgSrc}"${imgSrc2x ? ` srcset="${imgSrc} 1x, ${imgSrc2x} 2x"` : ''} alt="${escapeHtml(kindText)}" loading="lazy" decoding="async" onerror="handleImgError(this)">
          ${whole ? '' : labels}
        </div>
        ${whole ? `<div class="card-photo-labels">${labels}</div>` : ''}
        <div class="card-body">
          <div class="card-title-row">
            <h3>${escapeHtml(animal.noticeNo || '공고번호 미상')}</h3>
            ${mngSuffix ? `<span class="card-mng-no" title="관리번호 ${escapeHtml(getDesertionNo(animal))}">#${mngSuffix}</span>` : ''}
          </div>
          <div class="card-info">
            <div class="card-info-item"><i class="fas fa-map-marker-alt"></i><span>${escapeHtml(animal.happenPlace || '일대')}</span></div>
            <div class="card-info-item"><i class="fas fa-palette"></i><span>${escapeHtml(animal.colorCd || '미상')} · ${escapeHtml(animal.age || '미상')}</span></div>
            <div class="card-info-item"><i class="fas fa-venus-mars"></i><span>${sexNeuter}</span></div>
            ${animal.lastLog ? `<div class="card-info-item card-lastlog"><i class="fas fa-pen"></i><span>최근: ${escapeHtml(animal.lastLog.title)}</span></div>` : ''}
          </div>
        </div>
        <div class="card-footer">
          <span class="card-date"><i class="far fa-calendar-alt"></i> ${happenDt}</span>
          <button class="btn-detail">상세보기</button>
        </div>
      </div>
    `;
  }).join('');

  if (isAppend) grid.insertAdjacentHTML('beforeend', html);
  else grid.innerHTML = html;
}

function setupModalImageNavigation() {
  const mainBox = document.querySelector('.modal-main-image-box');
  if (!mainBox) return;

  const multiple = modalImages.length > 1;
  mainBox.classList.toggle('has-multiple', multiple);

  // addEventListener를 매 렌더마다 누적하지 않고 프로퍼티를 교체한다. 기존의
  // cloneNode 방식은 메인 이미지를 다시 만들며 디코딩/페인트를 지연시켰다.
  mainBox.onpointerdown = multiple ? onGalleryPointerDown : null;
  mainBox.onpointermove = multiple ? onGalleryPointerMove : null;
  mainBox.onpointerup = multiple ? onGalleryPointerUp : null;
  mainBox.onpointercancel = multiple ? onGalleryPointerCancel : null;

  upgradeModalMainImage(modalImageIndex);
}

function resetGalleryPointer(target) {
  pointerActive = false;
  pointerId = null;
  pointerType = '';
  swipeLocked = null;
  pointerDeltaX = 0;
  pointerDeltaY = 0;
  if (target) target.classList.remove('is-swiping');
  const img = document.getElementById('modalMainImg');
  if (img) {
    img.style.transition = 'transform 100ms ease-out';
    img.style.transform = '';
  }
}

function onGalleryPointerDown(e) {
  if (modalImages.length <= 1 || pointerActive || (e.pointerType === 'mouse' && e.button !== 0)) return;
  pointerActive = true;
  pointerId = e.pointerId;
  pointerType = e.pointerType || 'mouse';
  pointerStartAt = performance.now();
  swipeLocked = null;
  pointerStartX = e.clientX;
  pointerStartY = e.clientY;
  pointerDeltaX = 0;
  pointerDeltaY = 0;
  try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_) {}
  e.currentTarget.classList.add('is-swiping');
}

function onGalleryPointerMove(e) {
  if (!pointerActive || e.pointerId !== pointerId) return;
  pointerDeltaX = e.clientX - pointerStartX;
  pointerDeltaY = e.clientY - pointerStartY;

  if (!swipeLocked && Math.hypot(pointerDeltaX, pointerDeltaY) >= 6) {
    // 대각선에서 세로 스크롤이 사진 넘김으로 오인되지 않도록 약간의 축 편향을 둔다.
    swipeLocked = Math.abs(pointerDeltaX) > Math.abs(pointerDeltaY) * 1.08 ? 'h' : 'v';
  }

  if (swipeLocked === 'h') {
    e.preventDefault();
    const img = document.getElementById('modalMainImg');
    if (img) {
      img.style.transition = 'none';
      img.style.transform = `translate3d(${pointerDeltaX * 0.32}px, 0, 0)`;
    }
  }
}

function onGalleryPointerUp(e) {
  if (!pointerActive || e.pointerId !== pointerId) return;

  const dx = pointerDeltaX;
  const dy = pointerDeltaY;
  const elapsed = Math.max(1, performance.now() - pointerStartAt);
  const releasedType = pointerType;
  const horizontal = swipeLocked === 'h' || (Math.abs(dx) > Math.abs(dy) * 1.08);
  const fastSwipe = Math.abs(dx) >= 16 && Math.abs(dx) / elapsed >= 0.25;
  const distanceSwipe = Math.abs(dx) >= 28;
  const mouseClick = releasedType === 'mouse' && Math.hypot(dx, dy) <= 8 && elapsed < 800;

  try { e.currentTarget.releasePointerCapture(e.pointerId); } catch (_) {}
  resetGalleryPointer(e.currentTarget);

  if (horizontal && (distanceSwipe || fastSwipe)) {
    e.preventDefault();
    showModalImageByIndex(modalImageIndex + (dx < 0 ? 1 : -1));
  } else if (mouseClick) {
    // click 이벤트까지 기다리지 않고 pointerup에서 처리해 PC 반응을 즉시 보이게 한다.
    e.preventDefault();
    showModalImageByIndex(modalImageIndex + 1);
  }
}

function onGalleryPointerCancel(e) {
  if (!pointerActive || e.pointerId !== pointerId) return;
  // 브라우저가 세로 스크롤을 가져간 pointercancel은 사진 이동으로 처리하지 않는다.
  resetGalleryPointer(e.currentTarget);
}

function loadModalFullImage(url, priority = 'auto') {
  if (!url) return Promise.reject(new Error('empty image url'));
  if (modalFullImageLoads.has(url)) return modalFullImageLoads.get(url);

  const job = new Promise((resolve, reject) => {
    const loader = new Image();
    loader.decoding = 'async';
    if ('fetchPriority' in loader) loader.fetchPriority = priority;
    loader.onload = async () => {
      try { if (loader.decode) await loader.decode(); } catch (_) {}
      resolve(url);
    };
    loader.onerror = () => reject(new Error('image load failed'));
    loader.src = url;
  }).catch((error) => {
    modalFullImageLoads.delete(url); // 일시 오류라면 다음 선택 때 재시도
    throw error;
  });

  modalFullImageLoads.set(url, job);
  return job;
}

// 카드의 src 값(항상 400)이 아닌 브라우저가 실제로 고른 currentSrc를 사용한다.
// 같은 개체 + 같은 원본의 고정된 두 프록시 주소만 허용한다. QR·미로딩·대체 그림은 제외.
function readReadyCardPhoto(card, animal, first) {
  const key = getDesertionNo(animal) || animal.noticeNo;
  if (!key || !card || card.dataset.animalKey !== key || !/^https?:\/\//i.test(first?.rawUrl || '')) return null;
  const img = card.querySelector('.card-image img');
  if (!img?.complete || !img.naturalWidth || !img.naturalHeight || !img.currentSrc || img.dataset.fallback === '1') return null;
  for (const width of [400, 800]) {
    const expected = new URL(photoSrc(first.rawUrl, width), window.location.href).href;
    if (img.currentSrc === expected) {
      return { src: img.currentSrc, width, aspect: img.naturalWidth / img.naturalHeight, fullReady: false };
    }
  }
  return null;
}

// object-fit:contain의 실제 표시 폭 × 화면 배율 × 핀치 배율. 큰 사진을 이미 썼으면 되내리지 않는다.
function modalTargetUrl(photo, box) {
  const card = photo.cardPhoto;
  if (!card || card.fullReady || !box?.clientWidth || !box.clientHeight) return photo.url;
  const cssWidth = Math.min(box.clientWidth, box.clientHeight * card.aspect);
  const pixels = Math.ceil(cssWidth * (window.devicePixelRatio || 1) * (window.visualViewport?.scale || 1));
  return pixels <= card.width ? card.src : photo.url;
}

function queueModalQualityCheck() {
  if (!isModalOpen || !modalImages[modalImageIndex]?.cardPhoto || modalQualityFrame) return;
  modalQualityFrame = requestAnimationFrame(() => {
    modalQualityFrame = 0;
    const photo = modalImages[modalImageIndex], img = document.getElementById('modalMainImg');
    if (isModalOpen && photo?.cardPhoto && img && modalTargetUrl(photo, img.parentElement) !== img.dataset.fullSrc) {
      upgradeModalMainImage(modalImageIndex);
    }
  });
}

function preloadAdjacentModalImage(index) {
  if (modalImages.length <= 1) return;
  const owner = activeAnimal;
  const schedule = window.requestIdleCallback || ((fn) => setTimeout(fn, 250));
  schedule(() => {
    if (!isModalOpen || activeAnimal !== owner || modalImageIndex !== index || modalImages.length <= 1) return;
    const next = modalImages[(index + 1) % modalImages.length];
    const url = modalTargetUrl(next, document.getElementById('modalMainImg')?.parentElement);
    // 마지막에서 첫 장으로 돌아갈 때도 이미 충분한 카드 사진의 1000px을 선로딩하지 않는다.
    if (url && url !== next.cardPhoto?.src) loadModalFullImage(url, 'low').catch(() => {});
  }, { timeout: 1200 });
}

async function upgradeModalMainImage(index) {
  const imgData = modalImages[index];
  const mainImg = document.getElementById('modalMainImg');
  if (!isModalOpen || !imgData || !mainImg) return;

  const token = ++modalImageLoadToken;
  const target = modalTargetUrl(imgData, mainImg.parentElement);
  mainImg.dataset.fullSrc = target;
  if (target === imgData.cardPhoto?.src) {
    if (mainImg.src !== target) mainImg.src = target;
    mainImg.classList.remove('is-preview');
    preloadAdjacentModalImage(index);
    return;
  }
  try {
    await loadModalFullImage(target, 'high');
    if (token !== modalImageLoadToken || modalImageIndex !== index || !isModalOpen) return;
    if (document.getElementById('modalMainImg') !== mainImg || mainImg.dataset.fullSrc !== target) return;
    if (imgData.cardPhoto) imgData.cardPhoto.fullReady = true;
    mainImg.dataset.fallback = '';
    mainImg.onerror = function () { handleImgError(mainImg); };
    mainImg.src = target;
    mainImg.classList.remove('is-preview');
    preloadAdjacentModalImage(index);
  } catch (_) {
    // 큰 사진 오류가 나도 현재 카드/미리보기는 유지한다.
  }
}

function keepActiveThumbnailVisible(activeThumb) {
  const strip = activeThumb?.closest('.modal-thumb-strip');
  if (!strip) return;
  const left = activeThumb.offsetLeft;
  const right = left + activeThumb.offsetWidth;
  if (left < strip.scrollLeft) strip.scrollLeft = Math.max(0, left - 8);
  else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth + 8;
}

function showModalImageByIndex(index) {
  if (!modalImages.length) return;
  modalImageIndex = ((index % modalImages.length) + modalImages.length) % modalImages.length;
  const imgData = modalImages[modalImageIndex];
  const mainImg = document.getElementById('modalMainImg');
  const badge = document.getElementById('modalImgBadge');

  // 선택 테두리보다 메인 이미지 요청이 늦게 보이던 문제를 없애기 위해, 이미
  // 로드된 160px 썸네일을 메인 영역에 먼저 즉시 표시한다.
  if (mainImg) {
    modalImageLoadToken++;
    mainImg.dataset.fallback = '';
    mainImg.dataset.fullSrc = imgData.url;
    mainImg.style.transition = 'none';
    mainImg.style.transform = '';
    mainImg.onerror = function () { handleImgError(mainImg); };
    const thumbImg = document.querySelectorAll('.modal-thumb-btn')[modalImageIndex]?.querySelector('img');
    const readyThumb = thumbImg?.complete && thumbImg.naturalWidth > 0 ? thumbImg.currentSrc || thumbImg.src : '';
    const cardSrc = imgData.cardPhoto?.fullReady ? imgData.url : imgData.cardPhoto?.src;
    mainImg.src = cardSrc || readyThumb || imgData.thumbUrl || imgData.previewUrl || imgData.url;
    mainImg.classList.toggle('is-preview', mainImg.getAttribute('src') !== imgData.url);
  }
  if (badge) badge.textContent = `${modalImageIndex + 1} / ${modalImages.length} (${imgData.listLabel || imgData.key})`;

  let activeThumb = null;
  document.querySelectorAll('.modal-thumb-btn').forEach((btn, i) => {
    const active = i === modalImageIndex;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
    btn.tabIndex = active ? 0 : -1;
    if (active) activeThumb = btn;
  });
  keepActiveThumbnailVisible(activeThumb);
  upgradeModalMainImage(modalImageIndex);

  // 페인트를 막지 않도록 집계 전송은 다음 프레임 뒤로 미룬다.
  if (modalImages.length > 1 && activeAnimal) {
    const animalId = getDesertionNo(activeAnimal);
    const photo = modalImageIndex + 1;
    setTimeout(() => track('photo_swipe', animalId, { photo }), 0);
  }
}

// ==============================================================
// 🆕 케어 타임라인
// ==============================================================
function fetchAnimalLogs(key, fresh=false) {
  return readDetailArray(key,`${API_BASE}/animals/${encodeURIComponent(key)}/logs`,'logs',logsCache,logsInflight,30_000,fresh);
}

// API 기본정보(입소·공고)로 자동 항목을 만들고, 관리자 로그와 합쳐 최신순 정렬
function buildTimelineEntries(animal, logs) {
  const entries = [];
  const hasManualIntake = (logs || []).some((l) => l.type === 'intake');

  if (!hasManualIntake && animal.happenDt) {
    entries.push({
      id: 'auto-intake',
      auto: true,
      date: String(animal.happenDt),
      type: 'intake',
      title: '보호소 입소',
      content: [
        animal.happenPlace ? `발견 장소: ${animal.happenPlace}` : '',
        animal.specialMark ? `입소 시 특징: ${animal.specialMark}` : ''
      ].filter(Boolean).join('\n')
    });
  }
  if (animal.noticeSdt) {
    entries.push({
      id: 'auto-notice',
      auto: true,
      date: String(animal.noticeSdt),
      type: 'notice',
      title: '공고 시작',
      content: `공고 기간 ${formatDate(animal.noticeSdt)} ~ ${formatDate(animal.noticeEdt || '')}`
    });
  }
  const manual = (logs || []).map((l) => ({ ...l, manual: true }));
  return window.CareLogDate.ordered([...entries, ...manual]);
}

function timelineHtml(animal, logs) {
  const loading = logs === null;
  const count = logs?.length ?? animal.logCount ?? 0;

  let bodyHtml;
  if (loading) {
    bodyHtml = `<div class="timeline-loading"><i class="fas fa-circle-notch fa-spin"></i> 케어 기록을 불러오는 중...</div>`;
  } else {
    const entries = buildTimelineEntries(animal, logs);
    if (!entries.length) {
      bodyHtml = `<div class="timeline-empty">아직 기록이 없습니다.</div>`;
    } else {
      bodyHtml = `<div class="timeline">${entries.map((e, i) => {
        const meta = LOG_TYPES[e.type] || LOG_TYPES.note;
        return `
          <div class="timeline-item ${e.auto ? 'is-auto' : ''}">
            <div class="tl-marker" style="background:${meta.color}">${meta.icon}</div>
            <div class="tl-body">
              <div class="tl-head">
                <span class="tl-date">${window.CareLogDate.label(e.date)}</span>
                <span class="tl-type" style="color:${meta.color}; border-color:${meta.color}55">${meta.label}</span>
                ${(!e.auto && i === 0 && window.CareLogDate.key(e.date)) ? '<span class="tl-latest">최근</span>' : ''}
                ${e.auto ? '<span class="tl-auto-tag">시스템 자동</span>' : ''}
              </div>
              <div class="tl-title">${escapeHtml(e.title || '')}</div>
              ${e.content ? `<div class="tl-content">${escapeHtml(e.content).replace(/\n/g, '<br>')}</div>` : ''}
            </div>
          </div>`;
      }).join('')}</div>`;
    }
  }

  return `
    <div class="timeline-section">
      <h3 class="timeline-title"><i class="fas fa-book-open"></i> 입소 후 케어 기록${!loading && count ? ` <span class="tl-count-badge">${count}</span>` : ''}</h3>
      ${bodyHtml}
    </div>`;
}

// ==============================================================
// 🎯 상세 모달
//    opts.pushHistory: 히스토리에 쌓을지(기본 true). popstate/딥링크 경로는 false.
//    opts.source: 'list' | 'link' | 'hash' | 'history' — 유입 경로 집계용
// ==============================================================
async function showDetail(index, opts = {}) {
  const animal = allAnimals[index];
  if (!animal) return;

  const revision=++detailRevision;
  activeAnimal = animal;
  if (!opts.source || opts.source === 'list') { pendingDetailId = null; pendingDetailSource = null; }

  const stateText = systemStateText(animal);
  const baseImages = extractAllImages(animal);
  const cardPhoto = readReadyCardPhoto(opts.card, animal, baseImages[0]);
  if (cardPhoto) {
    // 메인과 첫 썸네일이 같은 주소를 쓴다. 추가 사진 병합 뒤에도 이 참조는 유지된다.
    baseImages[0].cardPhoto = cardPhoto;
    baseImages[0].previewUrl = cardPhoto.src;
  }
  const kindTitle = formatKind(animal.kindFullNm || animal.kindNm || animal.kindCd);
  const shareId = animal.shareId || getShareId(animal);
  const desertionNo = getDesertionNo(animal);

  modalImages = mergeAllImagesSmart(baseImages, []);
  modalImageIndex = 0; pointerActive = false; swipeLocked = null; pointerDeltaX = 0;
  currentLogs = null;
  const mayHaveExtras = expectsExtraImages(animal,baseImages);
  isModalGalleryLoading = mayHaveExtras && !extraImagesCache.has(desertionNo);

  const noticePeriod = (animal.noticeSdt && animal.noticeEdt) ? `${formatDate(animal.noticeSdt)} ~ ${formatDate(animal.noticeEdt)}` : '정보 없음';

  // 같은 JS 작업 안에서 먼저 표시 상태를 설정해야 사진 상자의 실제 크기를 읽을 수 있다.
  document.getElementById('modal').style.display = 'flex';
  document.body.style.overflow = 'hidden';
  isModalOpen = true;
  renderModalContent(animal, kindTitle, stateText, noticePeriod);

  // 히스토리에 상세 열람 항목을 쌓는다 — 뒤로가기가 "사이트 밖"이 아니라
  // "상세 열기 이전"으로 돌아가게 된다 (P0-3)
  if (shareId && opts.pushHistory !== false) {
    history.pushState({ carelink: 'detail', id: shareId }, '', `#detail/${shareId}`);
    modalHistoryPushed = true;
  } else if (shareId) {
    setDetailHash(shareId); // 딥링크/팝스테이트 경로 — 주소 동기화만
  }

  // 📊 집계 (P1-1): 개체 열람 + 유입 경로 + 필터로 찾아낸 개체
  const source = opts.source || 'list';
  track('page_view', desertionNo);
  // P1-1: 링크/목록 유입과 상세 열람을 분리해 전환율을 계산한다.
  track('link_open', desertionNo, { path: source === 'list' ? 'list' : 'link' });
  track('detail_open', desertionNo, { path: source === 'list' ? 'list' : 'link' });
  const filters = activeFilterSummary();
  if (filters) track('filter_used', desertionNo, filters);

  loadDetailResources(animal, revision, baseImages, mayHaveExtras, false);
}

function detailKey(a) { return getDesertionNo(a) || String(a?.noticeNo || '').trim(); }
function expectsExtraImages(animal, base) {
  const today=new Date(Date.now()+9*3600_000).toISOString().slice(0,10).replace(/-/g,'');
  return !!getDesertionNo(animal) && base.length<=2 && String(animal.noticeEdt || '').replace(/-/g,'')>=today &&
    (!animal.noticeSdt || String(animal.noticeSdt).replace(/-/g,'')<=today);
}
// 네트워크 요청 전이 아니라 DOM을 바꾸기 직전에 읽는다. 기다리며 스크롤한 위치도 보존한다.
function keepModalPosition(paint) {
  const pane=document.querySelector('#modal .modal-content');
  const detail=document.querySelector('#modalBody > .modal-detail');
  const strip=()=>document.querySelector('#modalBody .modal-thumb-strip');
  const top=pane?.scrollTop, inner=detail?.scrollTop, left=strip()?.scrollLeft;
  paint();
  if (detail && inner!==detail.scrollTop) detail.scrollTop=inner;
  if (pane && top!==pane.scrollTop) pane.scrollTop=top;
  const next=strip(); if (next && left!=null && next.scrollLeft!==left) next.scrollLeft=left;
}
function existingExtras() { return modalImages.filter(p=>p.isExtra).map(p=>p.rawUrl); }
function updateGallery(base, extras, loading=false) {
  const previous=modalImages, selected=previous[modalImageIndex]?.rawUrl;
  const next=mergeAllImagesSmart(base,extras);
  const same=previous.length===next.length && previous.every((p,i)=>p.rawUrl===next[i].rawUrl && p.isExtra===next[i].isExtra);
  if (same && loading===isModalGalleryLoading) return;
  const i=next.findIndex(p=>p.rawUrl===selected);
  modalImages=next; modalImageIndex=i>=0 ? i : Math.max(0,Math.min(modalImageIndex,next.length-1));
  isModalGalleryLoading=loading;
  if (i>=0) { refreshModalGalleryControls(); return; } // 보고 있던 사진/메인 DOM 유지
  // 선택한 사진이 사라지거나 처음 생겼을 때만 갤러리를 교체한다. 영상·상세·히스토리는 건드리지 않는다.
  const gallery=document.querySelector('#modalBody > .modal-gallery-wrapper');
  if (gallery) {
    resetGalleryPointer(); ++modalImageLoadToken;
    gallery.outerHTML=modalGalleryHtml(); setupModalImageNavigation();
  }
}
function loadDetailResources(animal, revision, base, extrasEligible, fresh) {
  const current=()=>isModalOpen && revision===detailRevision && activeAnimal===animal;
  // 추가 사진과 케어 기록은 서로 기다리지 않는다. 새 열람/화면 복귀 이후의 다른 응답은 무시한다.
  if (extrasEligible) fetchExtraImages(getDesertionNo(animal),fresh).then(urls=>{
    if (current()) keepModalPosition(()=>updateGallery(base,urls ?? existingExtras()));
  });
  const key=detailKey(animal);
  if (key) fetchAnimalLogs(key,fresh).then(logs=>{
    if (!current()) return;
    if (logs === null) {
      if (currentLogs===null) {
        const hint=document.querySelector('#modalBody .timeline-loading');
        if (hint) keepModalPosition(() => { hint.textContent='케어 기록을 불러오지 못했습니다.'; });
      }
      return;
    }
    if (JSON.stringify(currentLogs)===JSON.stringify(logs)) return;
    currentLogs=logs;
    const timeline=document.querySelector('#modalBody .timeline-section');
    if (timeline) keepModalPosition(()=>{ timeline.outerHTML=timelineHtml(animal,logs); });
  });
}
function refreshOpenDetail() {
  if (!isModalOpen || !activeAnimal) return;
  const revision=++detailRevision, key=detailKey(activeAnimal);
  const fresh=allAnimals.find(a=>key && detailKey(a)===key);
  const detail=document.querySelector('#modalBody > .modal-detail');
  if (!detail) return;
  if (!fresh) {
    // 조회 범위에서 빠졌다고 입양 등으로 단정하지 않는다. 다른 개체로 전환하지 않고 이전 연락처는 거둔다.
    activeAnimal={...activeAnimal,careTel:null,shelterContactId:null,instagramUrl:null};
    keepModalPosition(()=>{
      detail.querySelector('.detail-list-note').hidden=false;
      const phone=detail.querySelector('[data-shelter-phone]'); if (phone) phone.innerHTML=shelterPhoneHtml(activeAnimal);
      syncInstaSection(activeAnimal);
      isModalGalleryLoading=false; document.querySelector('#modalBody .modal-gallery-loading')?.remove();
      const hint=detail.querySelector('.timeline-loading'); if (hint) hint.textContent='현재 목록에서 케어 기록을 확인할 수 없습니다.';
    });
    return;
  }
  const wasMissing = !detail.querySelector('.detail-list-note').hidden;
  const fieldsChanged = wasMissing || JSON.stringify(activeAnimal) !== JSON.stringify(fresh);
  activeAnimal = fresh;
  const base = extractAllImages(fresh), eligible = expectsExtraImages(fresh, base);
  for (const p of base) {
    const old=modalImages.find(x=>x.rawUrl===p.rawUrl && x.cardPhoto);
    if (old) { p.cardPhoto=old.cardPhoto; p.previewUrl=old.previewUrl; }
  }
  keepModalPosition(()=>{
    // 같은 내용이면 읽던 DOM을 그대로 둔다. 바뀌어도 스크롤 컨테이너·같은 게시물의 플레이어는 유지한다.
    if (fieldsChanged) {
      const kind = formatKind(fresh.kindFullNm || fresh.kindNm || fresh.kindCd);
      const period = fresh.noticeSdt && fresh.noticeEdt ? `${formatDate(fresh.noticeSdt)} ~ ${formatDate(fresh.noticeEdt)}` : '정보 없음';
      detail.innerHTML = modalDetailInnerHtml(fresh, kind, systemStateText(fresh), period);
      syncInstaSection(fresh);
    }
    const selected = modalImages[modalImageIndex];
    // 선택한 원본이 추가 사진으로 옮겨졌을 수도 있다. 이때만 두 목록이 합쳐질 때까지 선택을 유지한다.
    if (!eligible || !selected || selected.isExtra || base.some(p => p.rawUrl === selected.rawUrl)) {
      updateGallery(base, eligible ? existingExtras() : [], eligible && isModalGalleryLoading);
    }
  });
  loadDetailResources(fresh,revision,base,eligible,true);
}

function modalThumbStripHtml(images, safeIndex) {
  if (images.length <= 1) return '';
  return `
    <div class="modal-thumb-strip" role="tablist" aria-label="사진 목록">
      ${images.map((img, i) => `
        <button type="button"
          class="modal-thumb-btn ${i === safeIndex ? 'active' : ''} ${img.isExtra ? 'is-extra' : 'is-origin'}"
          onclick="event.stopPropagation(); selectModalImage(${i})"
          title="${img.listLabel || img.key}"
          role="tab"
          aria-selected="${i === safeIndex ? 'true' : 'false'}"
          tabindex="${i === safeIndex ? '0' : '-1'}"
          aria-label="${i + 1}번째 사진 보기">
          <img src="${i === 0 && !img.isExtra ? (img.previewUrl || img.thumbUrl || img.url) : (img.thumbUrl || img.previewUrl || img.url)}" alt="" loading="${i < 8 ? 'eager' : 'lazy'}" decoding="async" fetchpriority="low" onerror="handleImgError(this)" draggable="false">
          <span class="thumb-num">${i + 1}</span>
          ${img.isExtra ? '<span class="thumb-extra-badge">C</span>' : '<span class="thumb-origin-badge">J</span>'}
        </button>
      `).join('')}
    </div>`;
}

function modalGalleryLoadingHtml() {
  return isModalGalleryLoading
    ? '<div class="modal-gallery-loading" aria-live="polite"><span></span> 추가 사진 확인 중...</div>'
    : '';
}

function modalNavigationHintsHtml() {
  return `
    <div class="modal-nav-hint modal-nav-hint-pc"><i class="fas fa-hand-pointer"></i> 클릭 시 다음 사진</div>
    <div class="modal-nav-hint modal-nav-hint-mobile"><i class="fas fa-arrows-alt-h"></i> 밀어서 사진 넘기기</div>`;
}

function refreshModalGalleryControls() {
  const wrapper = document.querySelector('.modal-gallery-wrapper');
  const mainBox = wrapper?.querySelector('.modal-main-image-box');
  if (!wrapper || !mainBox) return;

  const multiple = modalImages.length > 1;
  if (pointerActive && !multiple) resetGalleryPointer(mainBox);
  mainBox.classList.toggle('has-multiple', multiple);
  mainBox.querySelectorAll('.modal-nav-hint').forEach((hint) => hint.remove());
  if (multiple) mainBox.insertAdjacentHTML('beforeend', modalNavigationHintsHtml());

  const badge = document.getElementById('modalImgBadge');
  const current = modalImages[modalImageIndex];
  if (badge && current) badge.textContent = `${modalImageIndex + 1} / ${modalImages.length} (${current.listLabel || current.key})`;

  wrapper.querySelector('.modal-thumb-strip')?.remove();
  wrapper.querySelector('.modal-gallery-loading')?.remove();
  wrapper.insertAdjacentHTML('beforeend', modalThumbStripHtml(modalImages, modalImageIndex) + modalGalleryLoadingHtml());
  setupModalImageNavigation();
}

// T9: 링크/재생 버튼은 로컬 HTML뿐이다. 인스타그램 자원은 명시적으로 재생을 누른 뒤에만 만든다.
function instagramUrlOf(animal) {
  return window.CarelinkInstagram?.normalize(animal?.instagramUrl) || null;
}
function instaSectionHtml(animal) {
  const url=instagramUrlOf(animal);
  if(!url)return '';
  const safe=escapeHtml(url);
  return `<section class="insta-video" data-url="${safe}" aria-labelledby="instaVideoTitle">
    <h3 id="instaVideoTitle">▶ 영상으로 만나기</h3>
    <div class="insta-embed-box"><button type="button" class="insta-play-btn" data-url="${safe}">▶ 영상 보기</button></div>
    <p class="insta-play-note" role="status">영상을 누르면 인스타그램에 연결됩니다.</p>
    <a class="insta-direct-link" href="${safe}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">인스타그램 앱에서 보기</a>
  </section>`;
}
function syncInstaSection(animal) {
  const gallery=document.querySelector('#modalBody > .modal-gallery-wrapper');
  if(!gallery)return;
  const old=document.querySelector('#modalBody > .insta-video'), url=instagramUrlOf(animal);
  if(old && old.dataset.url===url)return; // 목록이 새로 와도 같은 게시물의 재생/스크롤은 끊지 않는다.
  old?.remove();
  if(url)gallery.insertAdjacentHTML('afterend',instaSectionHtml(animal));
}
function instagramQuote(url) {
  return `<blockquote class="instagram-media" data-instgrm-permalink="${escapeHtml(url)}" data-instgrm-version="14">게시물을 불러오는 중…</blockquote>`;
}
function instagramPlayer(url) {
  // 외부 SDK를 보호소 페이지에 직접 실행하면 같은 탭의 관리자 세션도 읽을 수 있다.
  // data: 문서는 고유 출처이고, 그 안의 실제 Instagram 프레임은 자기 출처로 재생된다.
  const frame=document.createElement('iframe');
  frame.className='insta-player';frame.title='인스타그램 게시물 재생';frame.referrerPolicy='no-referrer';
  frame.allow='fullscreen; picture-in-picture; encrypted-media';frame.allowFullscreen=true;
  frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox');
  const doc=`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer">
    <meta name="viewport" content="width=device-width, initial-scale=1"><style>
    *{box-sizing:border-box}html,body{margin:0;padding:0;font:14px system-ui,sans-serif;color:#475569}main{max-width:540px;margin:0 auto}
    main .instagram-media{width:100%!important;min-width:0!important;max-width:540px!important;margin:0!important}
    main iframe{border:0;display:block}blockquote{padding:16px}
    </style></head><body><main id="post">${instagramQuote(url)}</main>
    <script>
    (function(){
      var post=document.getElementById('post');
      function send(state,height){parent.postMessage({channel:'carelink-instagram',state:state,height:height},'*');}
      var lastHeight=0;
      function measure(){var player=post.querySelector('iframe');if(player && player.clientHeight>0){var h=Math.ceil(player.getBoundingClientRect().height);if(h!==lastHeight){lastHeight=h;send('size',h);}}}
      if(window.ResizeObserver)new ResizeObserver(measure).observe(post);
      new MutationObserver(measure).observe(post,{subtree:true,childList:true,attributes:true});
      function process(){try{if(!window.instgrm || typeof window.instgrm.Embeds.process!=='function')throw Error();window.instgrm.Embeds.process();measure();}catch(_){send('error');}}
      if(window.instgrm && window.instgrm.Embeds)process();else{
        var script=document.createElement('script');script.async=true;script.referrerPolicy='no-referrer';
        script.onload=process;script.onerror=function(){send('error');};script.src='https://www.instagram.com/embed.js';document.body.appendChild(script);
      }
    })();<\/script></body></html>`;
  frame.src='data:text/html;charset=utf-8,'+encodeURIComponent(doc);
  return frame;
}
function showInstaFailure(section) {
  if(!section.isConnected)return;
  const retry=document.createElement('button');
  retry.type='button';retry.className='insta-play-btn';retry.dataset.url=section.dataset.url;retry.textContent='▶ 다시 시도';
  section.querySelector('.insta-embed-box').replaceChildren(retry);
  section.querySelector('.insta-play-note').textContent='미리보기를 불러오지 못했습니다. 다시 시도하거나 아래 링크에서 열어 주세요.';
}
function mountInstaPlayer(section,url) {
  const box=section.querySelector('.insta-embed-box');
  section.querySelector('.insta-play-note').textContent='재생되지 않거나 비공개 게시물이면 아래 링크로 확인해 주세요.';
  // 호스트가 SDK를 이미 제공하는 경우에는 중복 로딩하지 않고, 지금 선택한 게시물만 새로 넣는다.
  let frame=null;
  if(typeof window.instgrm?.Embeds?.process==='function') {
    box.innerHTML=instagramQuote(url);
    try { window.instgrm.Embeds.process(); }
    catch (_) { showInstaFailure(section); return; }
  }else{
    frame=instagramPlayer(url);box.replaceChildren(frame);
  }
  // SDK의 처음 높이는 0(테두리만 2px)이다. 중첩 프레임/스크립트가 차단되더라도 복구한다.
  setTimeout(()=>{
    if(!section.isConnected || (frame && !frame.isConnected))return;
    if(frame ? !frame.dataset.measured : !(box.querySelector('iframe')?.clientHeight>0))showInstaFailure(section);
  },15000);
}
function onInstaClick(event) {
  if(!isModalOpen || !activeAnimal)return;
  const id=getDesertionNo(activeAnimal) || activeAnimal.noticeNo || null;
  const btn=event.target.closest?.('.insta-play-btn');
  if(btn){
    const url=instagramUrlOf(activeAnimal),section=btn.closest('.insta-video');
    if(!url || !section || section.dataset.url!==url || btn.dataset.url!==url)return;
    track('video_open',id); // 재생 성공이 아니라 명시적인 버튼 선택을 센다.
    mountInstaPlayer(section,url);return;
  }
  const link=event.target.closest?.('a.insta-direct-link, a.insta-brand-link');
  if(link)track('insta_click',id,{kind:link.classList.contains('insta-direct-link')?'post':'account'});
}
function onInstaPlayerMessage(event) {
  if(!isModalOpen || event.origin!=='null' || event.data?.channel!=='carelink-instagram')return;
  const frame=document.querySelector('#modalBody .insta-player');
  // 닫았거나 교체한 개체/프레임의 늦은 메시지는 무시한다. 외부 문자열/HTML은 받아 표시하지 않는다.
  if(!frame || event.source!==frame.contentWindow)return;
  if(event.data.state==='size' && Number.isFinite(event.data.height)){
    frame.dataset.measured='1';
    frame.style.height=Math.min(1600,Math.max(240,Math.ceil(event.data.height)))+'px';
  }else if(event.data.state==='error'){
    showInstaFailure(frame.closest('.insta-video'));
  }
}

function modalGalleryHtml() {
  const images = modalImages;
  const safeIndex = Math.min(modalImageIndex, Math.max(0, images.length - 1));
  modalImageIndex = safeIndex;

  let galleryHtml = '';
  if (images.length > 0) {
    const cur = images[safeIndex];
    galleryHtml = `
      <div class="modal-gallery-wrapper">
        <div class="modal-main-image-box${images.length > 1 ? ' has-multiple' : ''}">
          <img id="modalMainImg" class="is-preview" src="${cur.previewUrl || cur.thumbUrl || cur.url}" data-full-src="${cur.url}" alt="대표 사진" decoding="async" fetchpriority="high" onerror="handleImgError(this)" draggable="false">
          <span id="modalImgBadge" class="modal-img-badge">${safeIndex + 1} / ${images.length} (${cur.listLabel || cur.key})</span>
          ${images.length > 1 ? modalNavigationHintsHtml() : ''}
        </div>
        ${modalThumbStripHtml(images, safeIndex)}
        ${modalGalleryLoadingHtml()}
      </div>
    `;
  } else {
    galleryHtml = `<div class="modal-gallery-wrapper"><div class="modal-main-image-box"><img src="${PLACEHOLDER_SVG}" alt="사진 미등록"></div>${modalGalleryLoadingHtml()}</div>`;
  }

  return galleryHtml;
}
function renderModalContent(animal, kindTitle, stateText, noticePeriod) {
  document.getElementById('modalBody').innerHTML=modalGalleryHtml() + instaSectionHtml(animal) + modalDetailHtml(animal,kindTitle,stateText,noticePeriod);
  setupModalImageNavigation();
}

function shelterPhoneHtml(animal) {
  const phone=window.CarelinkShelterContact?.dial(animal);
  if(phone) return `<a href="${phone.href}" aria-label="보호소에 전화 걸기: ${phone.label}" style="color:#FF6B35; font-weight:bold; font-size:1.05rem;">📞 ${phone.label}</a>`;
  // 구버전 캐시·미확인 기관: 다른 보호소나 관할 부서의 번호를 붙이지 않고 공식 조회 경로를 제공한다.
  const no=getDesertionNo(animal), hasNotice=/^\d{15}$/.test(no);
  const url=hasNotice ? `https://www.animal.go.kr/front/awtis/public/publicDtl.do?desertionNo=${no}&amp;menuNo=1000000055` : 'https://www.animal.go.kr/front/awtis/institution/institutionList.do?menuNo=1000000059';
  return `<a href="${url}" target="_blank" rel="noopener noreferrer">${hasNotice?'공식 공고에서 전화번호 확인':'공식 보호센터 안내에서 확인'} ↗</a>`;
}

function modalDetailHtml(animal,kindTitle,stateText,noticePeriod) {
  return `<div class="modal-detail">${modalDetailInnerHtml(animal,kindTitle,stateText,noticePeriod)}</div>`;
}
function modalDetailInnerHtml(animal,kindTitle,stateText,noticePeriod) {
  const contact = window.CarelinkShelterContact?.registered(animal);
  const badge = badgeFor(animal);
  const stateValue = isCustomStatus(animal.customStatus)
    ? `<span style="font-weight:bold; color:${badge.color};">${badge.text}</span> <span class="state-api-sub">(시스템: ${escapeHtml(stateText)})</span>`
    : `<span style="font-weight:bold; color:${badge.color};">${stateText}</span>`;

  return `
      <p class="detail-list-note" role="status" hidden>현재 조회 목록에 없어 마지막으로 확인한 정보를 표시합니다.</p>
      <div class="modal-title-row">
        <h2>${escapeHtml(animal.noticeNo || '공고')} (${escapeHtml(kindTitle)})</h2>
        <div class="modal-title-actions">
          <button type="button" class="btn-share-link" onclick="copyDetailLink()"><i class="fas fa-link"></i> 링크 복사</button>
          <button type="button" class="btn-share-link btn-share-sheet" onclick="shareDetail()" aria-label="공유하기"><i class="fas fa-share-alt"></i> 공유</button>
        </div>
      </div>

      <div class="detail-grid">
        <div class="detail-item"><span class="label">보호 상태</span><span class="value">${stateValue}</span></div>
        <div class="detail-item"><span class="label">성별 / 중성화</span><span class="value">${getSexIcon(animal.sexCd)} / ${animal.neuterYn === 'Y' ? '중성화 완료' : '중성화 안됨'}</span></div>
        <div class="detail-item"><span class="label">나이 / 체중</span><span class="value">${escapeHtml(animal.age || '미상')} / ${escapeHtml(animal.weight || '미상')}</span></div>
        <div class="detail-item"><span class="label">털색</span><span class="value">${escapeHtml(animal.colorCd || '미상')}</span></div>
        <div class="detail-item full"><span class="label">발견 장소</span><span class="value">${escapeHtml(animal.happenPlace || '정보 없음')}</span></div>
        <div class="detail-item"><span class="label">접수일자</span><span class="value">${formatDate(animal.happenDt)}</span></div>
        <div class="detail-item"><span class="label">공고 기간</span><span class="value">${noticePeriod}</span></div>
        <div class="detail-item full"><span class="label">특징 및 건강상태</span><span class="value" style="background:#F0FDF4; padding:8px 10px; border-radius:6px; line-height:1.4;">${escapeHtml(animal.specialMark || '특이사항 없음')}</span></div>
      </div>

      ${timelineHtml(animal, currentLogs)}

      <div class="shelter-info">
        <h3 class="shelter-title"><i class="fas fa-home"></i> 입양 문의처</h3>
        <div class="detail-grid shelter-grid">
          <div class="detail-item full"><span class="label">보호센터명</span><span class="value" style="font-weight:bold;">${escapeHtml(animal.careNm || contact?.name || '센터명 미제공')}</span></div>
          <div class="detail-item full"><span class="label">보호소 주소</span><span class="value">${escapeHtml(animal.careAddr || '주소 미제공')}</span></div>
          <div class="detail-item"><span class="label">보호소 전화번호</span><span class="value" data-shelter-phone>${shelterPhoneHtml(animal)}</span></div>
          <div class="detail-item"><span class="label">관할 부서</span><span class="value">${escapeHtml(animal.orgNm || contact?.org || '관할기관 미제공')}</span></div>
        </div>

        <a href="https://www.instagram.com/ganghwa_animal_care/" target="_blank" rel="noopener noreferrer" class="insta-brand-link" title="인스타그램으로 이동">
          <span class="insta-logo-icon" aria-hidden="true"><img src="${SHELTER_LOGO_SRC}" alt="로고"></span>
          <span class="insta-brand-text">
            <span class="insta-brand-top"><i class="fab fa-instagram"></i> 인스타그램 방문하기</span>
            <strong class="insta-brand-id">ganghwa_animal_care</strong>
            <span class="insta-brand-name">강화유기동물보호센터</span>
          </span>
          <i class="fas fa-chevron-right insta-arrow"></i>
        </a>
      </div>
  `;
}

window.selectModalImage = function (idx) {
  if (typeof idx === 'number' && idx >= 0 && idx < modalImages.length) showModalImageByIndex(idx);
};

window.copyDetailLink = async function () {
  const animal = activeAnimal;
  if (!animal) return;
  const url = getDetailShareUrl(animal);
  const btn = document.querySelector('.btn-share-link');
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(url);
    else {
      const ta = document.createElement('textarea'); ta.value = url; ta.style.position = 'fixed'; ta.style.left = '-9999px';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
    }
    track('link_copy', getDesertionNo(animal));
    if (btn) { const prev = btn.innerHTML; btn.classList.add('copied'); btn.innerHTML = '<i class="fas fa-check"></i> 복사됨!'; setTimeout(() => { btn.innerHTML = prev; btn.classList.remove('copied'); }, 1800); }
  } catch (_) { alert('링크: ' + url); }
};

// 모바일 공유 시트 (P1-4) — "카카오톡으로 보내기 / 문자로 보내기"가 바로 뜬다.
// 미지원 브라우저에서는 링크 복사로 동작한다.
window.shareDetail = async function () {
  const animal = activeAnimal;
  if (!animal) return;
  const url = getDetailSharePageUrl(animal);
  const title = `${formatKind(animal.kindFullNm || animal.kindNm || animal.kindCd)} 아이의 정보입니다`;

  if (navigator.share) {
    try {
      await navigator.share({ title: '보호중인 아이 정보입니다', text: title, url });
      track('link_share', getDesertionNo(animal));
    } catch (_) { /* 사용자가 공유를 취소한 경우 */ }
  } else {
    window.copyDetailLink(); // 폴백: 클립보드 복사(링크_copy 로 집계)
  }
};

// 사용자가 직접 닫기(X·배경·ESC) — pushState 로 쌓은 항목은 뒤로가기로 정리한다.
// 그러면 popstate → closeModal 로 이어져 히스토리가 남지 않는다. (P0-3)
function requestCloseModal() {
  if (!isModalOpen) return;
  if (modalHistoryPushed) history.back();
  else closeModal();
}

function closeModal(options = {}) {
  document.querySelector('#modalBody > .insta-video')?.remove(); // 숨기기만 하면 소리/외부 위젯이 계속 실행될 수 있다.
  document.getElementById('modal').style.display = 'none';
  document.body.style.overflow = '';
  isModalOpen = false;
  modalHistoryPushed = false;
  activeAnimal = null;
  ++detailRevision;
  modalImages = [];
  modalImageIndex = 0;
  modalImageLoadToken++;
  if (modalQualityFrame) cancelAnimationFrame(modalQualityFrame);
  modalQualityFrame = 0;
  pointerActive = false;
  pointerId = null;
  isModalGalleryLoading = false;
  currentLogs = null;
  if (!options.skipHashClear) {
    // /a/:id 로 들어와 자동으로 열렸던 경우: 닫으면 목록 주소로 돌아간다
    if (/^\/(a|p|s)(\/|$)/.test(window.location.pathname)) {
      history.replaceState(null, '', '/');
    } else {
      setDetailHash('');
    }
  }
}

function updateStats() {
  let dogs = 0, cats = 0, etc = 0;
  allAnimals.forEach(a => {
    const kind = a.kindFullNm || a.kindNm || a.kindCd || '';
    if (kind.includes('개')) dogs++;
    else if (kind.includes('고양이')) cats++;
    else etc++;
  });
  document.getElementById('totalCount').textContent = allAnimals.length;
  document.getElementById('dogCount').textContent = dogs;
  document.getElementById('catCount').textContent = cats;
  document.getElementById('etcCount').textContent = etc;
}

function showLoading(show) {
  document.getElementById('loading').style.display = show ? 'block' : 'none';
  if (show) { document.getElementById('animalGrid').innerHTML = ''; document.getElementById('noData').style.display = 'none'; }
}

function formatDate(d) {
  if (!d) return '미상';
  const s = String(d);
  return s.length === 8 ? `${s.slice(0, 4)}.${s.slice(4, 6)}.${s.slice(6, 8)}` : s;
}

function formatKind(k) {
  if (!k) return '기타';
  return k.replace('[개]', '🐶 ').replace('[고양이]', '🐱 ').replace('[기타축종]', '🐾 ');
}

function getSexIcon(sex) {
  if (sex === 'M') return '♂ 수컷';
  if (sex === 'F') return '♀ 암컷';
  return '미상';
}
