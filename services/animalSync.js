'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const dataPath = require('../lib/dataPath');
const shelterContact = require('../js/shelterContact');
const {canonicalPhoto, validNotice, SLOTS} = require('./noticePhotos');

const seoulHour = new Intl.DateTimeFormat('en-US', {timeZone:'Asia/Seoul', hour:'2-digit', hourCycle:'h23'});
function nextDelayMs(ms = Date.now()) {
  const hour = Number(seoulHour.format(ms));
  return (hour >= 9 && hour < 20 ? 10 : 30) * 60_000;
}
const CRAWL_MIN_GAP_MS = 12 * 60 * 60_000;
// 보호동물 페이지 추출 방식으로 바꾼 배포 뒤 첫 수집에서 옛 기록을 한 번만 강제 재수집하기 위한 표식.
// 이 버전이 없는 기록은 배포 후 첫 기회에 다시 수집하고, 수집(성공·실패) 뒤에는 이 버전을 남긴다.
const CRAWL_VERSION = 2;
const CRAWL_DELAY_MS = 1500;
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const noOf = a => String(a?.desertionNo || a?.desertionNO || '').trim();
const date8 = s => String(s || '').replace(/[^0-9]/g, '').slice(0, 8);
const kstToday = ms => ymd(new Date(ms + 9 * 3600_000));
const ymd = d => d.toISOString().slice(0, 10).replace(/-/g, '');
function yearRange(ms = Date.now()) {
  const day = new Date(ms + 9 * 3600_000); // Render가 UTC여도 한국 달력 기준
  const from = new Date(day);
  from.setUTCFullYear(from.getUTCFullYear() - 1);
  if (from.getUTCMonth() !== day.getUTCMonth()) from.setUTCDate(0); // 2/29 → 작년 2/28
  return { bgnde: ymd(from), endde: ymd(day) };
}
function apiPhotoCount(a) {
  let n = 0;
  for (let i = 1; i <= 8; ++i) if (String(a['popfile' + i] || '').trim()) ++n;
  return n;
}
function needsCrawl(a, today = yearRange().endde) {
  const start = date8(a.noticeSdt), end = date8(a.noticeEdt);
  return !!noOf(a) && end.length === 8 && (start.length === 8 ? start <= today : /공고/.test(String(a.processState || ''))) && today <= end && apiPhotoCount(a) <= 2;
}

// 공개 화면에 쓰이는 동물/기관 필드만 보관. 원시 API 응답(담당자명·개인 연락처 등)은 저장하지 않는다.
const PUBLIC_FIELDS = ('desertionNo noticeNo happenDt happenPlace noticeSdt noticeEdt processState updTm ' +
  'upKindCd upKindNm kindCd kindNm kindFullNm age weight sexCd neuterYn colorCd specialMark ' +
  'careNm careAddr orgNm popfile').split(' ');
function animalFields(raw) {
  const a = { desertionNo: noOf(raw) };
  for (const k of PUBLIC_FIELDS) if (k !== 'desertionNo' && (typeof raw[k] === 'string' || typeof raw[k] === 'number')) a[k] = raw[k];
  for (let i = 1; i <= 8; i++) {
    const url = raw['popfile'+i] || raw['popFile'+i] || raw['POPFILE'+i];
    if (typeof url === 'string' && url.trim()) a['popfile'+i] = url.trim();
  }
  return a;
}
// 디스크에는 동물 식별·분류·공고·사진 정보만 남긴다. 연락처와 자유기재 필드는 메모리 전용.
const DISK_FIELDS = ('desertionNo noticeNo happenDt noticeSdt noticeEdt processState updTm ' +
  'upKindCd upKindNm kindCd kindNm kindFullNm age weight sexCd neuterYn colorCd').split(' ');
function cachePhoto(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[<>"'\s\\]/.test(value)) return '';
  if (/^\/(img|uploads)\/[\w/.-]+$/i.test(value) && !value.includes('..')) return value;
  try {
    const u = new URL(value);
    if (!['http:','https:'].includes(u.protocol) || u.username || u.password || u.port || u.hash ||
        !(u.hostname==='animal.go.kr'||u.hostname.endsWith('.animal.go.kr')||u.hostname==='apis.data.go.kr') ||
        /;|@|%40/i.test(u.pathname)) return '';
    for (const [k,v] of u.searchParams) {
      if ((k==='pid'&&v==='desertion_shelter') || (k==='cmd'&&v==='fileDownload')) continue;
      if (!/^(f_id|f_seq|fileNo|fileSn|fileId|atchFileId)$/i.test(k) || !/^\d{1,24}$/.test(v)) return '';
    }
    return value;
  } catch (_) {return '';}
}
// 보관 가능한 공개 사진 주소는 그대로 비교한다. 그 외 주소는 쿼리·연락처 등을
// 디스크에 추가로 남기지 않고 변경 여부만 비교한다. 비교값을 다운로드 주소로 쓰지 않는다.
function photoRef(value) {
  if (!value) return '';
  return cachePhoto(value) || 'sha256:' + createHash('sha256').update(value).digest('hex');
}
function crawlInput(a) {
  return {updTm:String(a.updTm || ''), popfile1:photoRef(a.popfile1), popfile2:photoRef(a.popfile2)};
}
function sameInput(previous, input) {
  return !!previous && (previous.updTm ?? '') === input.updTm &&
    previous.popfile1 === input.popfile1 && previous.popfile2 === input.popfile2;
}
function recentlyTried(prev, input, ms) {
  if (!prev) return false;
  // 배포 뒤 첫 기회: 옛 수집 버전 기록은 12시간 제한과 관계없이 한 번 다시 수집한다.
  if (prev.crawlVersion !== CRAWL_VERSION) return false;
  // 구버전이 imageView?f=를 모두 버렸을 수 있는 빈 성공 기록은 배포 뒤 첫 기회에 한 번 재확인한다.
  if (!prev.galleryRead && prev.crawledAt && !prev.attemptedAt && !prev.images.length) return false;
  const stamp = Date.parse(prev.attemptedAt || prev.crawledAt);
  // 실패 직후에는 마지막 성공 사진이 아니라 실패한 시도의 입력과 비교한다.
  const previous = prev.attemptedAt ? {
    updTm:prev.attemptedUpdTm, popfile1:prev.attemptedPopfile1, popfile2:prev.attemptedPopfile2
  } : prev;
  return ms - stamp < CRAWL_MIN_GAP_MS && sameInput(previous, input);
}
function persistedItem(item) {
  const contact=shelterContact.registered(item);
  const out=contact ? {shelterContactId:contact.id} : {}; // 공개 기관 ID만, 연락처 자체는 제외
  for (const k of DISK_FIELDS) {
    const v=item[k];
    if (typeof v==='number' || (typeof v==='string' && v.length<=160 && !/[<>@\r\n]/.test(v) &&
        !/\b\d{1,3}(?:\.\d{1,3}){3}\b|(?:^|\D)0\d{1,2}[- ]\d{3,4}[- ]\d{4}(?:$|\D)/.test(v))) out[k]=v;
  }
  for (const k of ['popfile',...Array.from({length:8},(_,i)=>'popfile'+(i+1))]) {const u=cachePhoto(item[k]);if(u)out[k]=u;}
  return out;
}
// 화면의 getFilenameFromUrl과 같은 식별자. API 원본과 이미 저장된 추가 사진을 합칠 때만 사용한다.
function galleryKey(url) {
  if (/f_seq=|f_id=/i.test(url)) {
    const id = (url.match(/f_id=(\d+)/i) || [])[1] || '';
    const seq = (url.match(/f_seq=(\d+)/i) || [])[1] || '';
    return `fid${id}_seq${seq}`;
  }
  const leaf = url.split('/').pop().split('?')[0];
  try { return decodeURIComponent(leaf).toLowerCase(); } catch (_) { return leaf.toLowerCase(); }
}
function filterAnimals(items, q = {}) {
  const from = date8(q.bgnde), to = date8(q.endde), kind = String(q.upkind || '');
  return items.filter(a => {
    const day = date8(a.happenDt);
    if ((from && (!day || day < from)) || (to && (!day || day > to))) return false;
    if (!kind) return true;
    const label = String(a.upKindNm || a.kindFullNm || a.kindNm || '');
    const code = a.upKindCd || (['417000','422400','429900'].includes(String(a.kindCd)) ? a.kindCd :
      (/^(?:\[개\]|개$)/.test(label) ? '417000' : /고양이/.test(label) ? '422400' : '429900'));
    return String(code) === kind;
  });
}

function createAnimalSync({ fetchAllAnimalsFromApi, crawlDetailImages, getResizedImage, shareIdOf, shortCodeOf,
  snapshotFile = dataPath('animals-snapshot.json'), now = Date.now, wait = sleep,
  setTimer = setTimeout, clearTimer = clearTimeout }) {
  let snap = {items:[], extra:Object.create(null), photoSlots:Object.create(null), syncedAt:null, crawlTargets:0, crawlFailures:0};
  let diskItems = []; // 목록 갱신 때 한 번만 개인정보 제외 사본을 만들어 크롤링 중 재사용
  let flight = null, warming = null, timer = null, lastDemand = -Infinity, diskOK = true;
  let started = false, lastCrawlEnd = -Infinity;
  let byNo = new Map(), byShare = new Map(), byCode = new Map();
  function indexItems() {
    byNo = new Map(); byShare = new Map(); byCode = new Map();
    for (const a of snap.items) {
      if (noOf(a)) byNo.set(noOf(a), a);
      for (const key of [a.noticeNo, noOf(a), shareIdOf(a)]) if (key) byShare.set(String(key).trim().toLowerCase(), a);
      if (shortCodeOf) {const code=shortCodeOf(shareIdOf(a)); if(!byCode.has(code))byCode.set(code,a);}
    }
  }
  function prune(today) {
    const targets = snap.items.filter(a => needsCrawl(a, today));
    const keep = new Set(targets.map(noOf));
    for (const [no, rec] of Object.entries(snap.extra)) {
      if (!keep.has(no) || (rec.noticeNo && rec.noticeNo !== byNo.get(no)?.noticeNo)) delete snap.extra[no];
    }
    // 공고가 끝나도 같은 원본을 가리키는 동안에는 옛 대표 사진으로 돌아가지 않는다.
    // 목록에서 빠지거나 다른 공고가 되면 제거하고, 수집 대상 밖에서 API가 사진을 바꾸면 그 자리를 돌려준다.
    for (const [no, saved] of Object.entries(snap.photoSlots)) {
      const a = byNo.get(no);
      if (!a || saved.noticeNo !== a.noticeNo) { delete snap.photoSlots[no]; continue; }
      if (!keep.has(no)) for (const k of SLOTS) if (saved[k] && saved[k].api !== photoRef(a[k])) delete saved[k];
      if (!SLOTS.some(k=>saved[k])) delete snap.photoSlots[no];
    }
    snap.crawlTargets = targets.length;
    // 실패로 남았고 그 뒤 성공하지 못한 수집 대상만 센다(관리자 상단 "실패 n건").
    snap.crawlFailures = targets.filter(a => (snap.extra[noOf(a)]?.failCount || 0) > 0).length;
    return targets;
  }
  function loadFromDisk() {
    try {
      const c = JSON.parse(fs.readFileSync(snapshotFile, 'utf8'));
      if (!Array.isArray(c.items) || !c.items.length || !Number.isFinite(Date.parse(c.syncedAt))) return;
      // 예전 캐시의 전화 필드는 신뢰하지 않는다. 인식하는 기관 ID만 복원한다.
      const items = c.items.map(x=>persistedItem({...animalFields(x),shelterContactId:shelterContact.registered(x)?.id}));
      if(items.some(a=>!noOf(a)&&!a.noticeNo))return;
      const extra = Object.create(null);
      for (const [no, rec] of Object.entries(c.extra || {})) {
        if (!rec || !Array.isArray(rec.images)) continue;
        const row={images:rec.images.map(cachePhoto).filter(Boolean)};
        if (rec.galleryRead === true) row.galleryRead=true;
        if (validNotice(rec.noticeNo)) row.noticeNo=rec.noticeNo;
        for (const k of ['crawledAt','attemptedAt','lastFailAt']) if (typeof rec[k]==='string' && Number.isFinite(Date.parse(rec[k]))) row[k]=new Date(rec[k]).toISOString();
        for (const k of ['failCount','crawlVersion']) if (Number.isInteger(rec[k]) && rec[k]>=0 && rec[k]<=9999) row[k]=rec[k];
        for (const k of ['updTm','attemptedUpdTm']) if (typeof rec[k]==='string' && rec[k].length<=64) row[k]=rec[k];
        // 구버전에는 이 필드들이 없다. 알 수 없는 값을 현재 목록에서 추측하지 않고 다음 수집에서 채운다.
        for (const k of ['popfile1','popfile2','attemptedPopfile1','attemptedPopfile2']) {
          if (typeof rec[k] === 'string') row[k] = /^sha256:[a-f0-9]{64}$/.test(rec[k]) ? rec[k] : photoRef(rec[k]);
        }
        extra[no]=row;
      }
      // 원본과 표시 슬롯은 따로 복구한다. 디스크에서 읽은 자유 입력/원본 HTML/세션은 노출하지 않는다.
      const photoSlots = Object.create(null);
      for (const a of items) {
        const no=noOf(a), saved=c.photoSlots?.[no];
        if (!no || !validNotice(a.noticeNo) || saved?.noticeNo !== a.noticeNo) continue;
        const checked={noticeNo:a.noticeNo};
        for (const k of SLOTS) {
          const entry=saved[k], url=canonicalPhoto(entry?.url);
          if (!url || url !== entry.url || typeof entry.api !== 'string') continue;
          checked[k]={url, api:/^sha256:[a-f0-9]{64}$/.test(entry.api) ? entry.api : photoRef(entry.api)};
        }
        if (SLOTS.some(k=>checked[k])) photoSlots[no]=checked;
      }
      diskItems=items;
      const restored=items.map(a=>{
        const contact=shelterContact.registered(a);
        return contact ? {...a,careNm:contact.name,orgNm:contact.org,careTel:contact.phone} : a;
      });
      snap = {items:restored, syncedAt:c.syncedAt, extra, photoSlots, crawlTargets:0, crawlFailures:0};
      indexItems(); prune(kstToday(now()));
    } catch (err) { if (err.code !== 'ENOENT') console.warn('[sync] 스냅샷을 읽지 못해 다시 동기화합니다.'); }
  }
  async function saveToDisk() {
    try {
      await fs.promises.mkdir(path.dirname(snapshotFile), { recursive: true });
      const tmp = snapshotFile + '.tmp';
      await fs.promises.writeFile(tmp, JSON.stringify({...snap,items:diskItems}), {mode: 0o600});
      await fs.promises.rename(tmp, snapshotFile);
      diskOK = true;
    } catch (_) {
      if (diskOK) console.warn('[sync] 디스크에 쓸 수 없습니다. 메모리 목록은 유지합니다.');
      diskOK = false;
    }
  }
  function getStatus() {
    return { syncedAt: snap.syncedAt, crawlTargets: snap.crawlTargets, crawlFailures: snap.crawlFailures || 0, total: snap.items.length,
      running: !!flight, diskOK };
  }
  // 호출자는 표시용 사본만 받는다. 재수집 비교/F2와 QR 원본 선택기는 원래 API 자리를 유지한다.
  function forDisplay(a) {
    const saved=snap.photoSlots[noOf(a)];
    if (!saved || saved.noticeNo !== a.noticeNo) return a;
    const out={...a};
    for (const k of SLOTS) if (saved[k]) out[k]=saved[k].url;
    return out;
  }
  function getImages(no) {
    const a = byNo.get(String(no));
    return a && needsCrawl(a, kstToday(now())) ? (snap.extra[no]?.images || []) : [];
  }
  // 목록 응답과 독립된 기존 예열 작업 하나에서 두 단계를 순서대로 처리한다.
  async function prewarmThumbnails(list) {
    for (const raw of list.slice(0, 24)) {
      const a=forDisplay(raw);
      const photo=Array.from({length:8}, (_,i)=>a['popfile'+(i+1)]).find(Boolean);
      if (!/^https?:\/\//i.test(photo || '')) continue; // 로컬 정적 파일은 프록시가 필요 없다.
      try { await getResizedImage(photo, 400); } catch (_) { /* 다음 사진 */ }
    }
    // 화면상 두 번째 사진을 선택한다. API 사진이 모자라면 이미 저장된 추가 주소만 읽는다.
    const seen = new Set();
    for (const raw of list.slice(0, 8)) {
      const a=forDisplay(raw);
      const photos = Array.from({ length: 8 }, (_, i) => a['popfile' + (i + 1)])
        .filter(v => typeof v === 'string' && (/^https?:\/\//i.test(v) || v.startsWith('/')));
      if (photos.length < 2 && byNo.get(noOf(raw)) === raw) {
        const keys = new Set(photos.map(galleryKey));
        for (const extra of getImages(noOf(a))) { // 메모리 조회, 크롤러를 호출하지 않는다.
          const key = galleryKey(extra);
          if (!key || keys.has(key)) continue;
          keys.add(key); photos.push(extra);
          if (photos.length === 2) break;
        }
      }
      const [first, second] = photos;
      if (!second || second === first || !/^https?:\/\//i.test(second) || !cachePhoto(second) || seen.has(second)) continue;
      seen.add(second);
      // 기존 URL+폭 캐시/진행 중 요청을 그대로 재사용. 실패해도 다른 개체는 계속 진행.
      try { await getResizedImage(second, 160); } catch (_) { /* 다음 사진 */ }
    }
  }
  async function publishList() {
    const range = yearRange(now());
    const raw = await fetchAllAnimalsFromApi(range);
    if (!Array.isArray(raw) || !raw.length) throw new Error('empty');
    const unique = new Map();
    for (const row of raw) {
      if (!row || (!noOf(row) && !row.noticeNo)) throw new Error('incomplete');
      unique.set(noOf(row) || String(row.noticeNo), {...animalFields(row),...shelterContact.fromApi(row)});
    }
    snap.items = [...unique.values()]; snap.syncedAt = new Date(now()).toISOString();
    diskItems=snap.items.map(persistedItem); indexItems(); prune(range.endde); await saveToDisk();
    if (!warming) warming = prewarmThumbnails(snap.items).finally(() => { warming = null; });
    return true;
  }
  async function crawlTargets(cycle) {
    for (const a of snap.items) {
      if (cycle.nextList || cycle.rescan) break; // 진행 중인 1건을 끝낸 뒤 QR 목록 또는 강제 순회로 전환
      if (!needsCrawl(a, kstToday(now()))) continue;
      const no = noOf(a), prev = snap.extra[no], input = crawlInput(a);
      // 강제 모드는 12시간 제한을 보지 않는다. 같은 강제 작업 안에서 이미 확인한 입력만 제외한다.
      if (cycle.forcedSeen ? sameInput(cycle.forcedSeen.get(no), input) : recentlyTried(prev, input, now())) continue;
      const remaining = lastCrawlEnd + CRAWL_DELAY_MS - now();
      if (remaining > 0) await wait(remaining);
      if (cycle.nextList || cycle.rescan) break;
      if (!needsCrawl(a, kstToday(now()))) continue;
      const at = new Date(now()).toISOString();
      try {
        const result = await crawlDetailImages(no, a.noticeNo);
        const urls = Array.isArray(result) ? result : result?.images;
        if (!Array.isArray(urls)) throw new Error('no response');
        let images = urls.map(cachePhoto).filter(Boolean);
        if (result.slots && SLOTS.some(k=>result.slots[k])) {
          if (!validNotice(result.noticeNo) || result.noticeNo !== a.noticeNo) throw new Error('notice mismatch');
          const prior=snap.photoSlots[no];
          // 일부 자리만 읽혔으면 같은 공고에서 마지막으로 확인한 나머지 자리를 보존한다.
          const saved=prior?.noticeNo===a.noticeNo ? {...prior} : {noticeNo:a.noticeNo};
          for (const k of SLOTS) {
            if (!result.slots[k]) continue;
            const url=canonicalPhoto(result.slots[k]);
            if (!url || !images.includes(url)) throw new Error('invalid photo slot');
            saved[k]={url, api:input[k]};
          }
          images=[...new Set([...SLOTS.map(k=>saved[k]?.url).filter(Boolean), ...images])].slice(0,16);
          snap.photoSlots[no]=saved; // 전체 검증이 끝난 뒤에만 한꺼번에 공개
        } else if (snap.photoSlots[no] && !(result.galleryRead && images.length)) {
          throw new Error('unconfirmed layout'); // 확인되지 않은 페이지(무표기·구형 HTML 등)로 기존 대표 자리를 덮지 않는다. 보호동물 페이지에서 확인한 사진이면 목록만 교체하고 자리는 유지한다.
        }
        snap.extra[no] = {images, galleryRead:true, ...(validNotice(a.noticeNo) ? {noticeNo:a.noticeNo} : {}),
          crawledAt:new Date(now()).toISOString(), crawlVersion:CRAWL_VERSION, failCount:0, ...input};
      } catch (_) {
        // 장애로 기존 사진을 지우지 않는다. 다음 개체로 넘어가되 새 주소가 오면 즉시 다시 시도한다.
        // 실패 횟수와 마지막 실패 시각을 남긴다(성공으로 저장하지 않음). 관리자 상단에 실패 n건으로 표시한다.
        snap.extra[no] = {images:[], ...prev, ...(validNotice(a.noticeNo) ? {noticeNo:a.noticeNo} : {}),
          attemptedAt:at, attemptedUpdTm:input.updTm,
          attemptedPopfile1:input.popfile1, attemptedPopfile2:input.popfile2,
          crawlVersion:CRAWL_VERSION, failCount:Math.min(9999, (prev?.failCount || 0) + 1), lastFailAt:at};
      }
      cycle.forcedSeen?.set(no, input);
      lastCrawlEnd = now();
      await saveToDisk(); // 재시작해도 이미 마친 개체를 다시 요청하지 않는다.
    }
    prune(kstToday(now())); await saveToDisk();
  }
  function publishSafely() {
    return Promise.resolve().then(publishList).catch(() => {
      console.warn('[sync] 전체 목록을 확보하지 못해 이전 스냅샷을 유지합니다.'); return false;
    });
  }
  // 목록·상세·스냅샷 쓰기는 한 작업에서 직렬화한다. 이미 목록을 공개한 뒤 들어온 QR은
  // 끝난 Promise를 재사용하지 않고 다음 목록 1회를 공유한다. 남은 전체 크롤링을 기다리지 않는다.
  async function drive(cycle) {
    try {
      let ok = await cycle.list;
      for (;;) {
        cycle.readingList = false;
        if (ok) {
          do {
            cycle.rescan = false;
            await crawlTargets(cycle);
          } while (cycle.rescan && !cycle.nextList);
        }
        const next = cycle.nextList;
        if (!next) return ok;
        cycle.nextList = null; cycle.readingList = true;
        cycle.list = publishSafely(); next.resolve(cycle.list);
        ok = await cycle.list;
      }
    } catch (_) { return false; }
    finally {
      if (cycle.nextList) cycle.nextList.resolve(false);
      flight = null;
      // 자동·수동 모두 전체 작업이 끝난 시각의 한국 시간대로 다음 예약 하나만 만든다. 실패해도 계속한다.
      if (started) {
        timer = setTimer(() => { timer = null; return runSync(); }, nextDelayMs(now()));
        timer.unref?.();
      }
    }
  }
  function runSync({ listOnly = false, force = false } = {}) {
    if (!flight) {
      if (timer !== null) { clearTimer(timer); timer = null; }
      const cycle = {list:publishSafely(), readingList:true, nextList:null, done:null,
        forcedSeen:force ? new Map() : null, rescan:false};
      flight = cycle; cycle.done = drive(cycle);
    } else if (force && !flight.forcedSeen) {
      // 자동 순회가 앞쪽 개체를 12시간 제한으로 이미 건너뛰었을 수 있다. 병렬 크롤러를 띄우지 않는다.
      flight.forcedSeen = new Map();
      flight.rescan = !flight.readingList;
    }
    return listOnly ? flight.list : flight.done;
  }
  function refreshForShareMiss() {
    if (!flight || flight.readingList) return runSync({listOnly:true});
    if (!flight.nextList) {
      let resolve; const promise = new Promise(r => { resolve=r; });
      flight.nextList = {promise, resolve};
    }
    return flight.nextList.promise;
  }
  function refreshForRead() {
    if (flight) return flight.list;
    // 빈 목록 상태의 연속 요청이 매번 외부 전체 조회를 유발하지 않게 묶는다. IP 저장 없음.
    if (now() - lastDemand < 30_000) return Promise.resolve(false);
    lastDemand = now(); return runSync({ listOnly: true });
  }
  function start() {
    if (started) return;
    started = true;
    loadFromDisk(); runSync();
  }
  return { start, runSync, refreshForRead, refreshForShareMiss, loadFromDisk, getSnapshot: () => snap, getStatus, getImages, forDisplay,
    findByShareId: id => byShare.get(String(id).trim().toLowerCase()) || null,
    findByShortCode: code => byCode.get(String(code).trim().toLowerCase()) || null };
}
module.exports = { createAnimalSync, nextDelayMs, needsCrawl, apiPhotoCount, yearRange, filterAnimals, CRAWL_DELAY_MS, CRAWL_VERSION, cachePhoto, persistedItem };
