'use strict';
// node --test tests/animalSync.test.cjs — 운영 키·DB·네트워크 불필요
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {createAnimalSync, nextDelayMs, yearRange, apiPhotoCount, needsCrawl, filterAnimals} = require('../services/animalSync');
const t0 = Date.parse('2026-11-18T15:00:03Z');
const make = (n, fields={}) => ({desertionNo:String(n), noticeNo:`인천-강화-2026-${String(n).padStart(5,'0')}`,
  happenDt:'20261118', noticeSdt:'20261118', noticeEdt:'20261120', updTm:'v1', kindFullNm:'[개] 믹스',
  popfile1:`https://www.animal.go.kr/files/shelter/${n}.jpg`, ...fields});
async function fixture(t, opt={}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'carelink-sync-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const f={ms:t0, rows:[make(1)], api:0, collect:[], warm:[], waits:[], bad:false};
  const file=path.join(dir,'animals-snapshot.json');
  const deps={snapshotFile:file, now:()=>f.ms, wait:async n=>{f.waits.push(n);f.ms+=n;},
    shareIdOf:a=>a.noticeNo.slice(-10), fetchAllAnimalsFromApi:async range=>{f.api++;f.range=range;return f.rows;},
    crawlDetailImages:async id=>{f.collect.push(id);if(f.bad)throw Error('fixture');return ['https://www.animal.go.kr/files/shelter/'+id+'.jpg'];},
    getResizedImage:async (u,w)=>{f.warm.push([u,w]);},...opt};
  return {s:createAnimalSync(deps),f,file,deps};
}
test('한국 자정·윤일, 공고 시작/종료 포함, 8개 사진 필드와 축종·날짜 경계',()=>{
  assert.equal(yearRange(t0-4000).endde,'20261118');assert.equal(yearRange(t0).endde,'20261119');
  assert.equal(yearRange(Date.parse('2024-02-28T15:20Z')).bgnde,'20230228');
  const a=make(1,{popfile8:'b'}); assert.equal(apiPhotoCount(a),2);
  assert(needsCrawl(a,'20261120'));assert(!needsCrawl(a,'20261117'));assert(!needsCrawl(a,'20261121'));
  assert(!needsCrawl({...a,popfile7:'c'},'20261119'));assert(!needsCrawl({...a,noticeEdt:''},'20261119'));
  assert(!needsCrawl({...a,desertionNo:''},'20261119'));
  assert.deepEqual(filterAnimals([a,make(2,{kindFullNm:'[고양이] 한국'})],{bgnde:'2026-11-18',endde:'20261118',upkind:'417000'}),[a]);
});
test('동시 호출 단일 실행, 목록은 느린 크롤링보다 먼저 공개, 24장×400px 예열',async t=>{
  let release;const gate=new Promise(r=>{release=r});
  const {s,f,file}=await fixture(t,{crawlDetailImages:async no=>{await gate;return ['https://www.animal.go.kr/files/shelter/'+no+'.jpg']}});
  f.rows=Array.from({length:26},(_,i)=>make(i+1,{noticeEdt:i===0?'20261120':'20261118', chargeNm:'제외',officetel:'제외'}));
  f.rows[2].popfile2=f.rows[2].popfile1;delete f.rows[2].popfile1; // 대표 사진이 2번 필드인 개체
  const full=s.runSync();assert.equal(s.runSync(),full);assert.equal(await s.runSync({listOnly:true}),true);
  assert.equal(s.getStatus().running,true);assert.equal(s.getSnapshot().items.length,26);assert.deepEqual(s.getImages('1'),[]);
  assert.equal(f.api,1);const doc=JSON.parse(await fs.readFile(file));assert.equal(doc.crawlTargets,1);assert(!('chargeNm' in doc.items[0]));
  assert(!('officetel' in doc.items[0]));assert.equal(s.findByShareId('2026-00001').desertionNo,'1');
  release();await full;assert.equal(s.getStatus().running,false);assert.deepEqual(s.getImages('1'),['https://www.animal.go.kr/files/shelter/1.jpg']);
  assert.equal(f.warm.length,24);assert(f.warm.every(x=>x[1]===400));
});
test('1.5초 간격, 성공·실패 12시간 제한, updTm 변경, 만료/삭제 정리 및 재시작 복구',async t=>{
  const {s,f,file,deps}=await fixture(t);f.rows=[make(1),make(2),make(3,{noticeSdt:'20261121'}),make(4,{popfile2:'b',popfile3:'c'})];
  await s.runSync();assert.deepEqual(f.collect,['1','2']);assert.deepEqual(f.waits,[1500]);
  await s.runSync();assert.equal(f.collect.length,2);
  f.ms+=12*3600_000;await s.runSync();assert.equal(f.collect.length,4);
  f.rows[0].updTm='v2';f.bad=true;await s.runSync();assert.equal(f.collect.length,5);assert.deepEqual(s.getImages('1'),['https://www.animal.go.kr/files/shelter/1.jpg']);
  const restored=createAnimalSync(deps);restored.loadFromDisk();assert.deepEqual(restored.getImages('1'),['https://www.animal.go.kr/files/shelter/1.jpg']);
  await restored.runSync();assert.equal(f.collect.length,5);
  f.rows=[make(1,{noticeEdt:'20261118'})];await restored.runSync();assert.deepEqual(JSON.parse(await fs.readFile(file)).extra,{});
});
test('빈 목록·오류/부분 응답이면 좋은 디스크 파일과 마지막 성공 시각 보존',async t=>{
  const {s,f,file,deps}=await fixture(t);await s.runSync();const before=await fs.readFile(file,'utf8');const ts=s.getStatus().syncedAt;
  f.rows=[];assert.equal(await s.runSync(),false);assert.equal(await fs.readFile(file,'utf8'),before);assert.equal(s.getStatus().syncedAt,ts);
  const restored=createAnimalSync({...deps,fetchAllAnimalsFromApi:async()=>{throw Error('page 2 failed')}});restored.loadFromDisk();
  assert.equal(await restored.runSync(),false);assert.equal(await fs.readFile(file,'utf8'),before);assert.equal(restored.findByShareId('1').noticeNo,'인천-강화-2026-00001');
});

test('스냅샷 디렉터리에 쓸 수 없어도 정상 목록은 응답하고 관리자에게 디스크 오류 표시',async t=>{
 const {f,file,deps}=await fixture(t);await fs.writeFile(file,'fixture');const s=createAnimalSync({...deps,snapshotFile:path.join(file,'not-a-directory','snapshot.json')});
 await s.runSync();assert.equal(s.getStatus().diskOK,false);assert.equal(s.getStatus().total,f.rows.length);assert.equal(s.getSnapshot().items[0].desertionNo,'1');assert.equal(await fs.readFile(file,'utf8'),'fixture');
});

test('목록 공개 직후 QR 누락: 두 요청이 새 목록 1회를 공유하고 남은 상세 수집 전에 결과 반환',async t=>{
 let firstStart,firstDone,secondDone;const started=new Promise(r=>firstStart=r),first=new Promise(r=>firstDone=r),second=new Promise(r=>secondDone=r);const seen=[];
 const {s,f}=await fixture(t,{crawlDetailImages:async no=>{seen.push(no);if(no==='1'){firstStart();await first;}if(no==='2')await second;return [];}});
 f.rows=[make(1),make(2)];const all=s.runSync();await started;
 f.rows=[...f.rows,make(3,{noticeEdt:'20261117'})];assert.equal(s.findByShareId('3'),null);
 const a=s.refreshForShareMiss(),b=s.refreshForShareMiss();assert.equal(a,b);assert.equal(f.api,1);firstDone();
 try {assert.equal(await a,true);assert.equal(f.api,2);assert.equal(s.findByShareId('3').desertionNo,'3');assert.equal(s.getStatus().running,true);}finally{secondDone();}
 assert.equal(await all,true);assert.deepEqual(seen,['1','2']);
});

test('예열은 목록/동기화를 막지 않고 대표 24×400 완료 뒤 상단 8×160만 직렬 처리', {timeout:4000},async t=>{
  let start, resume, finish, active=0, peak=0;const calls=[];
  const entered=new Promise(r=>start=r), gate=new Promise(r=>resume=r), completed=new Promise(r=>finish=r);
  t.after(resume);
  const {s,f}=await fixture(t,{getResizedImage:async(url,w)=>{
    active++;peak=Math.max(peak,active);calls.push([url,w]);
    try {
      if(calls.length===1){start();await gate;}
      await new Promise(setImmediate);
      if(url.endsWith('next-3.jpg'))throw Error('fixture: unavailable thumbnail');
    }finally {active--;if(url.endsWith('next-8.jpg'))finish();}
  }});
  const next=n=>`https://www.animal.go.kr/files/shelter/next-${n}.jpg`;
  f.rows=Array.from({length:27},(_,i)=>make(i+1,{noticeEdt:'20261117',popfile2:next(i+1)}));
  const full=s.runSync(),list=s.runSync({listOnly:true});await entered;assert.equal(await list,true);assert.equal(await full,true);
  assert.equal(s.getSnapshot().items.length,27);assert.equal(calls.length,1);resume();await completed;
  assert.deepEqual(calls,[...f.rows.slice(0,24).map(a=>[a.popfile1,400]),...f.rows.slice(0,8).map(a=>[a.popfile2,160])]);
  assert.equal(peak,1);assert.deepEqual(f.collect,[]);assert.equal(f.api,1);
});
test('두 번째 표시 가능한 API 필드만 예열: 빈 칸/한 장/로컬/중복 처리, 9번째 개체로 보충하지 않음',async t=>{
  const {s,f}=await fixture(t);const second='https://www.animal.go.kr/files/shelter/another.jpg';
  f.rows=Array.from({length:9},(_,i)=>make(i+1,{noticeEdt:'20261117'}));
  f.rows[0].popfile7=second; // 2번 필드가 비어 있어도 화면의 두 번째 사진
  f.rows[1].popfile2='/img/local.jpg';f.rows[2].popfile2=f.rows[2].popfile1;
  f.rows[3].popfile2=second; // 같은 160px을 한 배치에서 두 번 호출하지 않는다.
  f.rows[4].popfile2='invalid';f.rows[4].popfile5='https://www.animal.go.kr/files/shelter/later.jpg';
  f.rows[5].popfile2='https://unrelated.example/no.jpg';f.rows[7].popfile8=f.rows[7].popfile1;delete f.rows[7].popfile1;
  f.rows[8].popfile2='https://www.animal.go.kr/files/shelter/outside.jpg';
  await s.runSync();await new Promise(setImmediate);
  assert.deepEqual(f.warm.filter(([,w])=>w===160),[[second,160],[f.rows[4].popfile5,160]]);assert.deepEqual(f.collect,[]);
});

test('API 1장 + 저장된 추가 사진: 첫 사진 중복을 제외한 화면의 두 번째 주소 예열, 새 상세 호출 0회',async t=>{
  const first='https://openapi.animal.go.kr/openapi/service/rest/fileDownloadSrvc/files/shelter/a.jpg';
  const duplicate='https://www.animal.go.kr/files/shelter/a.jpg',extra='https://www.animal.go.kr/files/shelter/b.jpg';
  const {s,f,file}=await fixture(t);f.rows=[make(1,{popfile1:first})];
  await fs.writeFile(file,JSON.stringify({items:f.rows,syncedAt:new Date(t0).toISOString(),extra:{'1':{images:[duplicate,extra],updTm:'v1',popfile1:first,popfile2:'',crawledAt:new Date(t0).toISOString(),crawlVersion:2}}}));
  s.loadFromDisk();await s.runSync();assert.deepEqual(f.warm,[[first,400],[extra,160]]);assert.deepEqual(f.collect,[]);
});

const source = name => 'https://www.animal.go.kr/files/shelter/'+name+'.jpg';
function gate() { let release;const wait=new Promise(r=>{release=r;});return {wait,release}; }
test('수집 당시의 사진 1·2번은 독립 비교: 같은 updTm의 교체·삭제·추가·자리 교환과 재시작',async t=>{
  const {s,f,file,deps}=await fixture(t);
  const download=n=>'https://www.animal.go.kr/query.do?pid=desertion_shelter&cmd=fileDownload&f_id=123456&f_seq='+n;
  const a=make(1,{popfile2:download(1)});f.rows=[a,make(2)];await s.runSync();
  const check=async()=>{const r=JSON.parse(await fs.readFile(file)).extra['1'];assert.equal(r.popfile1,a.popfile1 || '');assert.equal(r.popfile2,a.popfile2 || '');assert.equal(r.updTm,'v1');};
  await check();f.collect.length=0;
  for(const change of [()=>a.popfile1=source('교체'),()=>a.popfile2=download(2),()=>delete a.popfile2,()=>a.popfile2=source('added'),()=>[a.popfile2,a.popfile1]=[a.popfile1,a.popfile2]]) {
    change();await s.runSync();assert.deepEqual(f.collect,['1']);await check();f.collect.length=0;
    await s.runSync();assert.deepEqual(f.collect,[]);
  }
  const restored=createAnimalSync(deps);restored.loadFromDisk();await restored.runSync();assert.deepEqual(f.collect,[]);
  f.rows[1].popfile2=source('second');await restored.runSync();assert.deepEqual(f.collect,['2']);
});
test('교체된 주소 수집 실패: 직전 성공 이미지 보존, 실패했던 같은 입력만 제한, 다음 개체 계속·개인 쿼리 미저장',async t=>{
  let fail=false,empty=false;const seen=[];
  const {s,f,file,deps}=await fixture(t,{crawlDetailImages:async no=>{
    seen.push(no);if(no==='1'&&fail)throw Error('provider unavailable');return empty?[]:[source('good'+no)];
  }});const a=make(1),b=make(2);f.rows=[a,b];await s.runSync();seen.length=0;
  a.popfile2=source('signed')+'?token=PRIVATE_A';b.popfile2=source('safe');fail=true;await s.runSync();assert.deepEqual(seen,['1','2']);
  let text=await fs.readFile(file,'utf8'),rec=JSON.parse(text).extra['1'];assert(!text.includes('PRIVATE_'));assert.equal(rec.popfile2,'');assert.match(rec.attemptedPopfile2,/^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(s.getImages('1'),[source('good1')]);const restored=createAnimalSync(deps);restored.loadFromDisk();seen.length=0;
  await restored.runSync();assert.deepEqual(seen,[]);assert.deepEqual(restored.getImages('1'),[source('good1')]);
  a.popfile2=source('signed')+'?token=PRIVATE_B';await restored.runSync();assert.deepEqual(seen,['1']);seen.length=0;
  fail=false;empty=true;await restored.runSync({force:true});assert.deepEqual(seen,['1','2']);assert.deepEqual(restored.getImages('1'),[]);
  text=await fs.readFile(file,'utf8');rec=JSON.parse(text).extra['1'];assert(!text.includes('PRIVATE_'));assert(!('attemptedAt' in rec));assert.match(rec.popfile2,/^sha256:/);
  seen.length=0;await restored.runSync();assert.deepEqual(seen,[]);
});
test('사진 비교 필드가 없는 구버전 성공/실패 스냅샷: 사진을 먼저 복원하고 대상만 한 번 수집해 보완',async t=>{
  const {s,f,file}=await fixture(t),stamp=new Date(t0).toISOString();f.rows=[make(1),make(2),make(3,{noticeEdt:'20261117'})];
  const old={images:[source('old')],updTm:'v1',crawledAt:stamp};await fs.writeFile(file,JSON.stringify({items:f.rows,syncedAt:stamp,extra:{'1':old,'2':{...old,attemptedAt:stamp,attemptedUpdTm:'v1'},'3':old}}));
  s.loadFromDisk();assert.deepEqual(s.getImages('1'),old.images);assert.deepEqual(s.getImages('3'),[]);
  await s.runSync();await s.runSync();assert.deepEqual(f.collect,['1','2']);const saved=JSON.parse(await fs.readFile(file));
  assert.equal(saved.extra['1'].popfile1,f.rows[0].popfile1);assert.equal(saved.extra['2'].popfile2,'');assert(!saved.extra['3']);
});
test('일반 순회 중 강제 승격: 이미 건너뛴 앞 개체도 방문, 진행 중 1건은 중복하지 않으며 실패 뒤에도 1.5초 지킴',{timeout:4000},async t=>{
  const entered=gate(),resume=gate(),seen=[];let held=false,active=0,peak=0,clock;
  t.after(resume.release);
  const {s,f}=await fixture(t,{crawlDetailImages:async no=>{
    active++;peak=Math.max(peak,active);const rec={no,start:clock.ms};seen.push(rec);
    try{if(held&&no==='3'){entered.release();await resume.wait;}if(held&&no==='1')throw Error('skip');return [source(no)];}
    finally{clock.ms+=270;rec.end=clock.ms;active--;}
  }});clock=f;f.rows=[make(1),make(2),make(3),make(4,{noticeEdt:'20261117'}),make(5,{noticeSdt:'20261120'}),make(6,{popfile2:'2',popfile3:'3'})];
  await s.runSync();held=true;f.rows[2].popfile2=source('replaced');const running=s.runSync();await entered.wait;
  const forced=s.runSync({force:true});assert.equal(s.runSync({force:true}),forced);assert.equal(forced,running);assert.deepEqual(seen.map(x=>x.no),['1','2','3','3']);
  resume.release();assert(await forced);assert.deepEqual(seen.map(x=>x.no),['1','2','3','3','1','2']);assert.deepEqual(s.getImages('1'),[source('1')]);assert.equal(f.api,2);
  await s.runSync();assert.equal(seen.length,6);held=false;await s.runSync({force:true});assert.deepEqual(seen.slice(6).map(x=>x.no),['1','2','3']);
  assert.equal(peak,1);for(let i=1;i<seen.length;i++)assert(seen[i].start-seen[i-1].end>=1500);
});
test('강제 순회 중 QR 누락 재조회: 새 목록은 먼저 반환, 변한 입력·새 대상은 수집하고 같은 입력은 한 번만',{timeout:4000},async t=>{
  const second=gate(),resume=gate(),third=gate(),finish=gate(),seen=[];t.after(resume.release);t.after(finish.release);
  const {s,f}=await fixture(t,{crawlDetailImages:async no=>{seen.push(no);if(no==='2'){second.release();await resume.wait;}if(no==='3'){third.release();await finish.wait;}return [];}});
  f.rows=[make(1),make(2),make(3)];const forced=s.runSync({force:true});await second.wait;
  f.rows=[{...f.rows[0],popfile1:source('new-on-QR')},f.rows[1],f.rows[2],make(4)];
  const qr=s.refreshForShareMiss();assert.equal(qr,s.refreshForShareMiss());assert.equal(forced,s.runSync({force:true}));resume.release();
  assert(await qr);assert(s.findByShareId('4'));await third.wait;assert(s.getStatus().running);finish.release();assert(await forced);
  assert.deepEqual(seen,['1','2','1','3','4']);assert.equal(f.api,2);
});
test('updTm만 바뀌면 12시간이 지나지 않아도 다시 수집하고, 같은 입력이면 다시 수집하지 않는다',async t=>{
  const {s,f}=await fixture(t);await s.runSync();assert.deepEqual(f.collect,['1']);
  await s.runSync();assert.deepEqual(f.collect,['1']);
  f.rows[0].updTm='v2';await s.runSync();assert.deepEqual(f.collect,['1','1']);
  await s.runSync();assert.deepEqual(f.collect,['1','1']);
});
test('수집 실패 횟수·마지막 실패 시각 기록, 기존 사진 보존, 관리자 실패 건수, 성공 시 초기화',async t=>{
  const {s,f,file,deps}=await fixture(t);await s.runSync();
  assert.deepEqual(s.getImages('1'),[source('1')]);assert.equal(s.getStatus().crawlFailures,0);
  f.bad=true;f.rows[0].updTm='v2';await s.runSync();
  assert.deepEqual(s.getImages('1'),[source('1')],'실패해도 기존 사진을 지우지 않는다');
  let rec=JSON.parse(await fs.readFile(file)).extra['1'];
  assert.equal(rec.failCount,1);assert.equal(rec.lastFailAt,rec.attemptedAt);assert.match(rec.lastFailAt,/^2026-/);
  assert.equal(s.getStatus().crawlFailures,1);
  const restored=createAnimalSync(deps);restored.loadFromDisk();
  assert.equal(restored.getStatus().crawlFailures,1,'재시작해도 실패 기록이 남는다');
  assert.deepEqual(restored.getImages('1'),[source('1')]);
  const tries=f.collect.length;await restored.runSync();assert.equal(f.collect.length,tries,'같은 입력은 실패 직후 바로 다시 때리지 않는다');
  f.rows[0].updTm='v3';await restored.runSync();
  rec=JSON.parse(await fs.readFile(file)).extra['1'];assert.equal(rec.failCount,2);assert.equal(restored.getStatus().crawlFailures,1);
  f.bad=false;f.rows[0].updTm='v4';await restored.runSync();
  rec=JSON.parse(await fs.readFile(file)).extra['1'];
  assert.equal(rec.failCount,0);assert.equal(rec.lastFailAt,undefined);assert.equal(restored.getStatus().crawlFailures,0);
});
test('배포 후 1회 강제: 수집 버전이 없는 옛 성공 기록은 같은 입력·12시간 안에도 한 번만 다시 수집',async t=>{
  const {s,f,file}=await fixture(t),stamp=new Date(t0).toISOString();
  const old={images:[source('old')],galleryRead:true,noticeNo:f.rows[0].noticeNo,crawledAt:stamp,updTm:'v1',popfile1:f.rows[0].popfile1,popfile2:''};
  await fs.writeFile(file,JSON.stringify({items:f.rows,syncedAt:stamp,extra:{'1':old}}));
  s.loadFromDisk();assert.deepEqual(s.getImages('1'),[source('old')]);
  await s.runSync();assert.deepEqual(f.collect,['1'],'옛 기록은 배포 후 첫 기회에 한 번 강제 수집');
  assert.equal(JSON.parse(await fs.readFile(file)).extra['1'].crawlVersion,2);
  await s.runSync();assert.deepEqual(f.collect,['1'],'버전이 남으면 다시 강제하지 않는다');
});
test('KST 09:00 포함·20:00 제외, 날짜 경계를 넘어도 완료 시각으로 10분/30분을 선택',()=>{
  for (const [time,minutes] of [['08:59:59.999',30],['09:00:00.000',10],['19:59:59.999',10],['20:00:00.000',30],['23:59:59.999',30],['00:00:00.000',30]]) {
    assert.equal(nextDelayMs(Date.parse('2026-11-19T'+time+'+09:00')),minutes*60_000,time);
  }
});
test('완료 후 단일 timeout: 시작 중복·긴 수집·수동 실행·목록 실패에도 중복 예약 없이 다음 시간대로 이어짐',{timeout:4000},async t=>{
  const pending=new Set(),jobs=[],first=gate(),go=gate();t.after(go.release);
  const {s,f}=await fixture(t,{
    setTimer:(fn,ms)=>{const job={ms,unref(){this.unreferenced=true;},fire(){assert(pending.delete(this));return fn();}};jobs.push(job);pending.add(job);return job;},
    clearTimer:job=>{assert(pending.delete(job));},crawlDetailImages:async()=>{first.release();await go.wait;return [];}
  });
  f.ms=Date.parse('2026-11-19T08:59:58+09:00');s.start();s.start();const full=s.runSync();await first.wait;assert.equal(f.api,1);assert.equal(jobs.length,0);assert(s.getStatus().running);
  f.ms=Date.parse('2026-11-19T09:00:03+09:00');go.release();assert(await full);assert.equal(jobs.length,1);assert.equal(jobs[0].ms,600_000);assert(jobs[0].unreferenced);assert.equal(pending.size,1);
  f.ms=Date.parse('2026-11-19T19:59:55+09:00');const scheduled=jobs[0].fire();assert.equal(pending.size,0);assert.equal(scheduled,s.runSync({force:true}));
  f.ms=Date.parse('2026-11-19T20:00:01+09:00');assert(await scheduled);assert.equal(jobs[1].ms,1_800_000);assert.equal(pending.size,1);
  const stamp=s.getStatus().syncedAt;f.rows=[];const failed=s.runSync({force:true});assert.equal(pending.size,0);assert.equal(await failed,false);assert.equal(s.getStatus().syncedAt,stamp);
  assert.equal(jobs.length,3);assert.equal(jobs[2].ms,1_800_000);s.start();assert.equal(pending.size,1);assert.equal(f.api,3);
  f.ms=Date.parse('2026-11-20T09:00:00+09:00');f.rows=[make(2)];assert(await jobs[2].fire());assert.equal(jobs[3].ms,600_000);assert.equal(pending.size,1);
});
