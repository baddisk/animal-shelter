'use strict';
// 실제 공개 JS에 시계·공개 GET 응답·최소 DOM만 주입한다. 외부 API/브라우저 패키지는 불필요하다.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const scripts = ['careStatus','careLogDate','shelterContact','instagramPost','app'].map(name =>
  new vm.Script(fs.readFileSync(path.join(__dirname, '../js', name+'.js'), 'utf8'), {filename:name+'.js'}));
const threshold = 120000, start = Date.parse('2026-10-05T03:00:00Z');
const turn = () => new Promise(resolve => setImmediate(resolve));
const animal = (no, other = {}) => ({desertionNo:String(no), noticeNo:'인천-강화-2026-'+String(no).padStart(5,'0'),
  kindFullNm:'[개] 믹스', noticeSdt:'20261001', noticeEdt:'20261031', popfile1:'/img/a.jpg', ...other});
const row = title => ({date:'20261001',type:'care',title});
function target(extra = {}) {
  const handlers = new Map();
  return {...extra, addEventListener(name, fn) { if (!handlers.has(name)) handlers.set(name,[]); handlers.get(name).push(fn); },
    emit(name, event = {}) { for (const fn of handlers.get(name) || []) fn(event); }};
}
function el() {
  const classes = new Set();
  return target({style:{},dataset:{},value:'',innerHTML:'',textContent:'',scrollTop:0,scrollLeft:0,
    classList:{add:k=>classes.add(k), remove:k=>classes.delete(k), contains:k=>classes.has(k),
      toggle:(k, on)=>on ? classes.add(k) : classes.delete(k)},
    querySelector:()=>null, querySelectorAll:()=>[], insertAdjacentElement(){}, appendChild(){},
    insertAdjacentHTML(_pos,html){this.innerHTML += html;}});
}
function scene(cached, initial = start) {
  let now = initial, seq = 0;
  const ids = new Map(), sels = new Map(), timers = new Map(), storage = new Map(), calls = [], events = [];
  const id = name => { if (!ids.has(name)) ids.set(name, el()); return ids.get(name); };
  const document = target({body:el(), visibilityState:'visible', createElement:el,
    getElementById:k=>['modalMainImg','modalImgBadge'].includes(k) ? null : id(k),
    querySelector:k=>sels.get(k) || null, querySelectorAll:()=>[]});
  const location = new URL('https://shelter.example/'), pushes = [];
  const ctx = vm.createContext(target({document, URL, URLSearchParams, location, navigator:{onLine:true},
    history:{pushState(_s,_t,u){pushes.push(u); location.hash=u;}, replaceState(_s,_t,u){location.hash=u;}},
    Date:class extends Date {static now(){ return now; }}, scrollX:0, scrollY:0, scrollTo({left,top}){ctx.scrollX=left;ctx.scrollY=top;},
    IntersectionObserver:class {observe(){}}, localStorage:{getItem:k=>storage.get(k) || null,setItem:(k,v)=>storage.set(k,v)},
    setTimeout(fn,ms=0){const id=++seq; timers.set(id,{fn,end:now+ms}); return id;},clearTimeout:id=>timers.delete(id),
    fetch(url,init){return new Promise((resolve,reject)=>calls.push({url,init,reject, send(json,status=200){resolve({ok:status>=200&&status<300, json:async()=>json});}}));}
  }));
  if (cached) storage.set('gs_list_v1',JSON.stringify({scope:'recent-year',t:now,items:cached}));
  ctx.window=ctx;
  for (const s of scripts) s.runInContext(ctx);
  ctx.track=(...args)=>events.push(args);
  const ev = code=>vm.runInContext(code,ctx);
  function step(ms) {
    now+=ms;
    for (const [k,t] of timers) if (now>=t.end) {timers.delete(k);t.fn();}
  }
  const toast = ()=>id('listUpdateToast').classList.contains('show');
  const visible = state=>{ document.visibilityState=state;document.emit('visibilitychange'); };
  return {ctx, document, id, sels, calls, storage, events, pushes, ev, step, toast, visible,
    boot:()=>document.emit('DOMContentLoaded'), now:()=>now};
}
function modal(s) {
  const pane=el(), detail=el(), strip=el(), timeline=el(), phone=el(), note=el(), hint=el();
  note.hidden=true;
  for (const [k,e] of Object.entries({'#modal .modal-content':pane,'#modalBody > .modal-detail':detail,
    '#modalBody .modal-thumb-strip':strip,'#modalBody .timeline-section':timeline,'#modalBody .timeline-loading':hint})) s.sels.set(k,e);
  detail.querySelector=k=>({'.detail-list-note':note,'[data-shelter-phone]':phone,'.timeline-loading':hint}[k] || null);
  return {pane,detail,strip,timeline,phone,note};
}

test('복귀 세 신호: 성공 2분 미만·일반 pageshow·숨김은 제외, 경계에서 한 GET; 바뀐 경우에만 3초 안내',async()=>{
  const s=scene(), a=animal(1);s.boot();assert.equal(s.calls.length,1);assert.equal(s.ev('lastListFetchAt'),null);
  s.step(2500);s.calls[0].send({items:[a]});await turn();assert.equal(s.ev('lastListFetchAt'),s.now());assert(!s.toast());
  s.step(threshold-1);s.visible('hidden');s.visible('visible');s.ctx.emit('online');s.ctx.emit('pageshow',{persisted:true});assert.equal(s.calls.length,1);
  s.step(1);s.ctx.emit('pageshow',{persisted:false});s.visible('hidden');assert.equal(s.calls.length,1);
  s.visible('visible');s.ctx.emit('pageshow',{persisted:true});s.ctx.emit('online');assert.equal(s.calls.length,2);assert.equal(s.calls[1].init.cache,'no-cache');
  s.calls[1].send({items:[{...a,customStatus:'confirmed'}]});await turn();assert(s.toast());assert.equal(s.id('listUpdateToast').textContent,'새 정보로 업데이트했어요');
  s.step(2999);assert(s.toast());s.step(1);assert(!s.toast());assert.equal(s.id('listUpdateToast').textContent,'');
  s.step(threshold-3000);s.ctx.emit('pageshow',{persisted:true});assert.equal(s.calls.length,3);
  s.calls[2].send({items:[{...a,customStatus:'confirmed',weight:'다른 체중'}]});await turn();assert(!s.toast());
  s.step(threshold);s.ctx.emit('online');assert.equal(s.calls.length,4);s.calls[3].send({items:[]});await turn();
  assert(s.toast());assert.equal(s.ev('allAnimals.length'),0);assert.equal(s.id('noData').style.display,'block');
});
test('순서와 지정된 다섯 필드만 비교: 누락값은 공통 기본값, 다른 상세 정보는 토스트 대상이 아님',()=>{
  const s=scene(), a=animal(1), b=animal(2);const sig=rows=>{s.ctx.rows=rows;return s.ev('allAnimals=rows;listSignature()');};
  const base=sig([a,b]);assert.notEqual(base,sig([b,a]));assert.notEqual(base,sig([a]));
  for (const [field,value] of Object.entries({desertionNo:'123',customStatus:'foster',updTm:'new',popfile1:'/img/b.jpg',logCount:1})) {
    assert.notEqual(sig([{...a,[field]:value},b]),base,field);
  }
  assert.equal(sig([{...a,customStatus:null,updTm:'',logCount:0,popfile2:'/img/c.jpg',lastLog:{title:'편집'}},b]),base);
  assert.equal(sig([{noticeNo:'A'}]),sig([{noticeNo:'B'}])); // 공고번호 자체는 비교 필드가 아니다.
});
test('캐시 선표시·HTTP 실패·잘못된 응답은 성공 시각/마지막 목록을 바꾸지 않고 재연결에서 재시도',async()=>{
  const s=scene([animal(3)]);s.boot();assert.match(s.id('animalGrid').innerHTML,/data-animal-key="3"/);assert.equal(s.ev('lastListFetchAt'),null);
  s.ctx.emit('online');assert.equal(s.calls.length,1); // 기동 조회와 중복하지 않는다.
  s.calls[0].send({items:[]},503);await turn();assert(!s.id('listNotice').hidden);assert(!s.toast());assert.equal(s.ev('lastListFetchAt'),null);
  s.ctx.navigator.onLine=false;s.visible('visible');assert.equal(s.calls.length,1);
  s.ctx.navigator.onLine=true;s.ctx.emit('online');s.calls[1].send({items:[animal(3)]});await turn();assert(!s.toast());const first=s.ev('lastListFetchAt');s.step(threshold);
  for (const [body,code] of [[{items:[]},503],[{},200],[{items:[null]},200]]) {
    s.ctx.emit('online');s.calls.at(-1).send(body,code);await turn();assert.equal(s.ev('lastListFetchAt'),first);
    assert.equal(s.ev('allAnimals[0].desertionNo'),'3');assert(!s.id('listNotice').hidden);assert(!s.toast());
  }
  s.ctx.emit('online');s.calls.at(-1).send({items:[]});await turn();assert(s.id('listNotice').hidden);assert(s.toast());assert.equal(s.ev('lastListFetchAt'),s.now());
  s.step(3000);s.step(threshold);s.ctx.emit('online');s.calls.at(-1).send({items:[]});await turn();assert(!s.toast());
});
test('수동 조회·날짜 선택이 복귀 요청을 추월해도 오래된 응답·finally·캐시 저장은 무효',async()=>{
  const s=scene();s.boot();s.calls[0].send({items:[animal(1)]});await turn();s.step(threshold);
  s.ctx.emit('online');const stale=s.calls.at(-1);s.id('searchBtn').emit('click');const manual=s.calls.at(-1);assert.equal(manual.init.cache,'no-store');
  s.ctx.emit('online');assert.equal(s.calls.length,3);stale.send({items:[animal(9)]});await turn();
  assert.equal(s.ev('listPending'),true);assert(!s.toast());assert.equal(s.ev('allAnimals[0].desertionNo'),'1');assert(s.id('searchBtn').disabled);
  manual.send({items:[animal(2)]});await turn();assert(!s.id('searchBtn').disabled);assert.equal(s.ev('lastListFetchAt'),s.now());assert(!s.toast());
  s.step(threshold);s.visible('visible');const late=s.calls.at(-1);s.id('bgnde').value='2025-09-01';s.id('bgnde').emit('change');
  s.calls.at(-1).send({items:[animal(4)]});await turn();const stamp=s.ev('lastListFetchAt');s.step(5);
  late.send({items:[animal(9)]});await turn();assert.equal(s.ev('lastListFetchAt'),stamp);assert.equal(s.ev('allAnimals[0].desertionNo'),'4');assert(!s.toast());
  s.step(1);assert.equal(JSON.parse(s.storage.get('gs_list_v1')).items[0].desertionNo,'4');
});
test('필터·불러온 페이지와 스크롤 유지; 한국 자정은 기본 최근 1년만 이동, 직접 고른 날짜는 고정',async()=>{
  const s=scene(null,Date.parse('2026-10-05T14:59:30Z'));
  const rows=Array.from({length:42},(_,i)=>animal(i+1,{customStatus:'adopting'}));s.boot();s.calls[0].send({items:rows});await turn();
  s.id('upkind').value='417000';s.id('upkind').emit('change');s.ev("currentStatusFilter='adopting';loadMoreAnimals()");s.ctx.scrollY=850;
  const grid=s.id('animalGrid');let html=grid.innerHTML;
  Object.defineProperty(grid,'innerHTML',{get(){return html;},set(v){html=v;s.ctx.scrollY=0;}}); // 목록 DOM 교체로 위치가 움직이는 기기
  s.step(threshold);s.ctx.emit('online');assert.match(s.calls.at(-1).url,/endde=2026-10-06/);s.calls.at(-1).send({items:rows.slice().reverse()});await turn();
  assert.equal(s.ev('currentPage'),2);assert.equal(s.ev('currentStatsFilter'),'dog');assert.equal(s.ev('currentStatusFilter'),'adopting');assert.equal(s.ctx.scrollY,850);
  assert.equal((s.id('animalGrid').innerHTML.match(/class="animal-card"/g)||[]).length,40);
  s.id('endde').value='2026-10-02';s.id('endde').emit('change');s.calls.at(-1).send({items:rows});await turn();s.step(86400000);
  s.visible('visible');assert.match(s.calls.at(-1).url,/endde=2026-10-02/);s.calls.at(-1).send({items:rows});await turn();assert(!s.toast());
});
test('열린 ID의 상태·사진·기록만 갱신: 선택·기록 위치·히스토리 보존, 같은 건수의 수정도 최신화',async()=>{
  const s=scene(), m=modal(s), a=animal(1,{popfile2:'/img/b.jpg',logCount:1});s.boot();s.calls[0].send({items:[a,animal(2)]});await turn();
  s.ctx.showDetail(0);await turn();const initial=s.events.length;
  const reads=part=>s.calls.filter(c=>c.url.includes(part));const log='/1/logs', img='/detail-images?';
  reads(log)[0].send({logs:[row('이전 기록')]});reads(img)[0].send({images:['/img/c.jpg']});await turn();
  s.ev('modalImageIndex=2');m.pane.scrollTop=617;m.detail.scrollTop=135;m.strip.scrollLeft=77;
  function bumpLayout(){m.pane.scrollTop=0;m.detail.scrollTop=0;m.strip.scrollLeft=0;}
  let statusHtml='', timelineHtml='';Object.defineProperty(m.detail,'innerHTML',{set(v){statusHtml=v;bumpLayout();}});
  Object.defineProperty(m.timeline,'outerHTML',{set(v){timelineHtml=v;bumpLayout();}});
  const fresh={...a,customStatus:'adopting',popfile1:'/img/new.jpg'};
  s.step(threshold);s.ctx.emit('online');s.calls.at(-1).send({items:[animal(2),fresh]});await turn();assert.match(statusHtml,/입양상담중/);
  assert.equal(s.ev('activeAnimal.desertionNo'),'1');assert.equal(s.ev('modalImages[modalImageIndex].rawUrl'),'/img/c.jpg');
  assert.equal(m.pane.scrollTop,617);assert.equal(m.detail.scrollTop,135);assert.equal(m.strip.scrollLeft,77);
  m.pane.scrollTop=701;m.detail.scrollTop=201;m.strip.scrollLeft=115; // 응답을 기다리는 중 사용자가 더 내렸다.
  reads(img)[1].send({images:['/img/c.jpg','/img/extra.jpg']});reads(log)[1].send({logs:[row('새 기록')]});await turn();
  assert.match(timelineHtml,/새 기록/);assert(!timelineHtml.includes('이전 기록'));assert.equal(s.ev('modalImages[modalImageIndex].rawUrl'),'/img/c.jpg');
  assert.equal(m.pane.scrollTop,701);assert.equal(m.detail.scrollTop,201);assert.equal(m.strip.scrollLeft,115);assert(s.toast());
  s.step(threshold);s.ctx.emit('pageshow',{persisted:true});s.calls.at(-1).send({items:[animal(2),fresh]});await turn();assert(!s.toast());
  reads(log)[2].send({logs:[row('건수 그대로 수정')]});reads(img)[2].send({images:[]});await turn();assert.match(timelineHtml,/건수 그대로 수정/);
  assert.equal(s.ev('modalImages.length'),2);assert.equal(s.ev('modalImages[modalImageIndex].rawUrl'),'/img/b.jpg');
  assert.equal(s.pushes.length,1);assert.equal(s.events.length,initial);assert(s.ev('isModalOpen'));
});
test('같은 ID의 느린 응답은 최신 화면과 메모리 캐시를 덮지 않고, 다른 ID/목록에서 빠진 상세도 보호',async()=>{
  const s=scene(),m=modal(s),a=animal(1,{shelterContactId:'ganghwa-center',logCount:1});s.boot();s.calls[0].send({items:[a,animal(2)]});await turn();
  s.ctx.showDetail(0);await turn();const reads=k=>s.calls.filter(c=>c.url.includes(k));const logs='/1/logs',imgs='desertionNo=1';
  const lateLog=reads(logs)[0],lateImg=reads(imgs)[0];s.step(threshold);s.ctx.emit('online');s.calls.at(-1).send({items:[a,animal(2)]});await turn();
  reads(imgs)[1].send({images:['/img/now.jpg']});reads(logs)[1].send({logs:[row('최신')]});await turn();
  lateLog.send({logs:[row('폐기')]});lateImg.send({images:['/img/obsolete.jpg']});await turn();assert.equal(s.ev('currentLogs[0].title'),'최신');assert.match(m.timeline.outerHTML,/최신/);
  assert.equal((await s.ctx.fetchAnimalLogs('1'))[0].title,'최신');assert.equal((await s.ctx.fetchExtraImages('1'))[0],'/img/now.jpg');assert.equal(s.ev('modalImages[1].rawUrl'),'/img/now.jpg');
  // 같은 ID 캐시가 아직 유효해도 새 요청이 있으면 그 응답에 합류한다. 이후 다른 ID로 바뀌어도 A 응답이 B 위에 찍히면 안 된다.
  s.ctx.applyList([a,animal(2)]);await turn();s.ctx.closeModal();s.ctx.showDetail(0);await turn();assert.equal(reads(logs).length,3);assert.equal(s.ev('currentLogs'),null);
  s.ctx.closeModal();s.ctx.showDetail(1);await turn();reads('/2/logs')[0].send({logs:[row('다른 개체')]});reads('desertionNo=2')[0].send({images:[]});await turn();
  reads(logs)[2].send({logs:[row('이전 개체')]});reads(imgs)[2].send({images:['/img/old.jpg']});await turn();assert.equal(s.ev('activeAnimal.desertionNo'),'2');assert.equal(s.ev('currentLogs[0].title'),'다른 개체');assert.equal(s.ev('modalImages.length'),1);
  s.ctx.closeModal();s.ctx.showDetail(0);await turn();s.ctx.applyList([animal(2)]);assert(s.ev('isModalOpen'));assert.equal(s.ev('activeAnimal.desertionNo'),'1');assert.equal(m.note.hidden,false);assert(!m.phone.innerHTML.includes('tel:'));
});
test('상세 재조회 실패 시 마지막 사진·기록을 유지하고, 성공한 빈 배열일 때만 과거 내용을 걷는다',async()=>{
  const s=scene(),m=modal(s),a=animal(1,{logCount:1});s.boot();s.calls[0].send({items:[a]});await turn();s.ctx.showDetail(0);await turn();
  const reply=(logs,images,code)=>{s.calls.filter(c=>c.url.endsWith('/1/logs')).at(-1).send(logs,code);s.calls.filter(c=>c.url.includes('/detail-images?')).at(-1).send(images,code);};
  reply({logs:[row('보존 기록')]},{images:['/img/keep.jpg']},200);await turn();s.ev('modalImageIndex=1');
  for(const [l,p,code] of [[{logs:[]},{images:[]},500],[{logs:[null]},{images:{}},200]]) {
    s.ctx.applyList([a]);await turn();reply(l,p,code);await turn();assert.equal(s.ev('currentLogs[0].title'),'보존 기록');assert.equal(s.ev('modalImages[modalImageIndex].rawUrl'),'/img/keep.jpg');
  }
  s.ctx.applyList([a]);await turn();reply({logs:[]},{images:[]},200);await turn();assert.equal(s.ev('currentLogs.length'),0);assert.equal(s.ev('modalImageIndex'),0);
  assert(!m.timeline.outerHTML.includes('보존 기록'));assert.equal(s.ev('modalImages.length'),1);
});

test('첫 실행이 오프라인이어도 재연결은 즉시 조회: 빈 화면에서 실제 목록이 생긴 경우만 알림',async()=>{
  const s=scene();s.boot();s.calls[0].reject(Error('fixture offline'));await turn();
  assert.equal(s.ev('lastListFetchAt'),null);assert.equal(s.ev('hasPaintedList'),false);assert(!s.toast());
  s.visible('hidden');s.ctx.emit('online');assert.equal(s.calls.length,1); // 보이지 않을 때는 다음 visible에서 한 번만
  s.visible('visible');s.calls[1].send({items:[animal(1)]});await turn();assert(s.toast());assert.equal(s.ev('lastListFetchAt'),s.now());
});
test('선택한 원본이 추가 사진으로 이동하거나 확인 중 사용자가 선택을 바꿔도 새 목록 첫 장으로 튀지 않는다',async()=>{
  const s=scene(), a=animal(1,{popfile2:'/img/b.jpg'});modal(s);s.boot();s.calls[0].send({items:[a]});await turn();s.ctx.showDetail(0);await turn();
  const photos=()=>s.calls.filter(c=>c.url.includes('/detail-images?')).at(-1), logs=()=>s.calls.filter(c=>c.url.endsWith('/1/logs')).at(-1);
  photos().send({images:[]});logs().send({logs:[]});await turn();s.ev('modalImageIndex=1');
  const fresh={...a,popfile2:'/img/replacement.jpg'};s.ctx.applyList([fresh]);await turn();
  assert.equal(s.ev('modalImages[modalImageIndex].rawUrl'),'/img/b.jpg');photos().send({images:['/img/b.jpg']});logs().send({logs:[]});await turn();
  assert.equal(s.ev('modalImages[modalImageIndex].isExtra'),true);assert.equal(s.ev('modalImages[modalImageIndex].rawUrl'),'/img/b.jpg');
  s.ev('modalImageIndex=1');s.ctx.applyList([a]);await turn();s.ev('modalImageIndex=0');
  photos().send({images:['/img/replacement.jpg']});logs().send({logs:[]});await turn();assert.equal(s.ev('modalImages[modalImageIndex].rawUrl'),'/img/a.jpg');
});
