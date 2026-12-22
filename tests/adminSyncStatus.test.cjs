'use strict';
// 실제 관리자 JS를 통제된 시계·지연 응답으로 실행한다. 외부 서버나 인증 정보는 사용하지 않는다.
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const fs=require('node:fs'),path=require('node:path');
const scripts=['careStatus','admin'].map(name=>new vm.Script(fs.readFileSync(path.join(__dirname,'../js',name+'.js'),'utf8'),{filename:name+'.js'}));
const stamp='2026-11-18T15:02:01.000Z', t0=Date.parse(stamp), turn=()=>new Promise(r=>setImmediate(r));
function scene(){
 let time=t0;const ids=new Map(),tickers=[],events=new Map(),requests=[],toasts=[];
 const el=k=>{if(k==='adminVersion')return null;if(!ids.has(k))ids.set(k,{style:{},textContent:'',disabled:false});return ids.get(k);};
 const document={hidden:false,getElementById:el,addEventListener:(k,fn)=>events.set(k,fn)};
 const c=vm.createContext({window:{},document,Date:class extends Date{static now(){return time;}},
  sessionStorage:{getItem:()=>''},setInterval:(fn,ms)=>tickers.push({fn,ms})});for(const s of scripts)s.runInContext(c);
 c.api=(url,opts)=>new Promise((resolve,reject)=>requests.push({url,method:opts.method||'GET',resolve,reject}));c.toast=msg=>toasts.push(msg);c.loadAnimals=async()=>{};
 const auth=v=>{c.session=v;vm.runInContext('token=session;',c);};
 return {c,document,el,events,requests,toasts,tickers,auth,tick:()=>tickers[0].fn(),age:n=>{time=t0+n;},text:()=>el('syncInfo').textContent};
}
test('마지막 성공 시각: 기기 시간대와 무관한 한국 HH:mm, 정수 경과 분·0분·자정·미동기화',()=>{
 const s=scene(),label=(date,ms)=>s.c.syncTimeLabel(date,t0+ms);
 assert.equal(label(stamp,0),'00:02 (0분 전)');assert.equal(label(stamp,-180000),'00:02 (0분 전)');
 assert.equal(label(stamp,59999),'00:02 (0분 전)');assert.equal(label(stamp,60000),'00:02 (1분 전)');
 assert.equal(label('2026-11-18T14:59:01.000Z',0),'23:59 (3분 전)');for(const invalid of [null,undefined,'bad'])assert.equal(label(invalid,0),'아직 없음');
 s.c.showSyncStatus({syncedAt:stamp,crawlTargets:2,running:true,diskOK:false});assert.equal(s.text(),'마지막 동기화 00:02 (0분 전) · 크롤링 대상 2마리 · 동기화 중 · 디스크 저장 실패');
 s.c.showSyncStatus({syncedAt:null,crawlTargets:0,diskOK:true});assert.equal(s.text(),'마지막 동기화 아직 없음 · 크롤링 대상 0마리');
});
test('크롤링 실패 건수는 크롤링 대상 옆에만 표시하고, 0건이면 표시하지 않는다',()=>{
 const s=scene();
 s.c.showSyncStatus({syncedAt:stamp,crawlTargets:8,crawlFailures:3,diskOK:true});
 assert.equal(s.text(),'마지막 동기화 00:02 (0분 전) · 크롤링 대상 8마리 · 실패 3건');
 s.c.showSyncStatus({syncedAt:stamp,crawlTargets:8,crawlFailures:0,diskOK:true});
 assert.equal(s.text(),'마지막 동기화 00:02 (0분 전) · 크롤링 대상 8마리');
 s.c.showSyncStatus({syncedAt:stamp,crawlTargets:8,diskOK:true});
 assert(!s.text().includes('실패'));
});
test('보이는 관리자 화면은 1분마다 먼저 경과 시간 갱신: 느린 GET 합치기, 실패 시 이전 성공 시각 유지, 복귀 후 복구',async()=>{
 const s=scene();assert.deepEqual(s.tickers.map(t=>t.ms),[60000]);s.tick();assert.equal(s.requests.length,0);
 s.auth('fixture');s.c.showSyncStatus({syncedAt:stamp,crawlTargets:3,diskOK:true});s.age(60000);s.tick();
 assert.match(s.text(),/00:02 \(1분 전\)/);assert.equal(s.requests[0].method,'GET');s.age(120000);s.tick();assert.equal(s.requests.length,1);assert.match(s.text(),/\(2분 전\)/);
 s.requests[0].reject(Error('fixture offline'));await turn();assert.match(s.text(),/00:02 \(2분 전\).*최신 상태 확인 실패/);
 s.document.hidden=true;s.age(180000);s.events.get('visibilitychange')();s.tick();assert.equal(s.requests.length,1);
 s.document.hidden=false;s.events.get('visibilitychange')();assert.match(s.text(),/\(3분 전\)/);s.requests[1].resolve({syncedAt:new Date(t0+180000).toISOString(),crawlTargets:2,running:false,diskOK:true});await turn();
 assert.equal(s.text(),'마지막 동기화 00:05 (0분 전) · 크롤링 대상 2마리');assert(s.requests.every(r=>r.url==='/api/admin/sync'&&r.method==='GET'));
});
test('수동 동기화 중에도 분 표시는 움직이고 재클릭은 한 POST; 늦은 이전 조회나 로그아웃 응답은 덮어쓰지 않음',async()=>{
 const s=scene();s.auth('first');s.c.showSyncStatus({syncedAt:stamp,crawlTargets:2,diskOK:true});s.tick();const old=s.requests[0];
 const task=s.c.syncNow();await s.c.syncNow();const post=s.requests[1];assert.equal(post.method,'POST');assert.equal(s.el('syncNow').disabled,true);
 s.age(120000);s.tick();const during=s.requests[2];assert.match(s.text(),/\(2분 전\).*동기화 중/);assert.equal(during.method,'GET');
 post.resolve({syncedAt:new Date(t0+60000).toISOString(),crawlTargets:2,diskOK:true,running:false});await task;assert.equal(s.el('syncNow').disabled,false);assert.match(s.text(),/00:03 \(1분 전\)/);
 old.resolve({syncedAt:null});during.reject(Error('late'));await turn();assert.match(s.text(),/00:03 \(1분 전\)/);assert(!s.text().includes('실패'));
 assert.equal(s.requests.filter(r=>r.method==='POST').length,1);assert.equal(s.toasts.length,1);const after=s.requests.at(-1);assert.equal(after.method,'GET');
 s.auth('');s.c.showLogin();after.resolve({syncedAt:stamp});await turn();assert.equal(s.text(),'마지막 동기화 확인 중…');
});
