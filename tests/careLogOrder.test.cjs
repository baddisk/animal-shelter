'use strict';
// 과거 자료를 DB에 미리 심고 배포 코드로 읽는다. 운영 기록·외부 API는 사용하지 않는다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const date = require('../js/careLogDate');
const { makeSite, boot, id, until } = require('./fixtures/t2-site.cjs');

const row = (id, day, stamp, type = 'care') => ({id, date:day, title:id, type, content:'', ...(stamp ? {createdAt:stamp} : {})});
// 의도적으로 정렬되지 않은 1.10.1 형식: 상태는 YYYY-MM-DD, 수동 기록은 YYYYMMDD.
const legacy = [
  row('3월 임보','2020-03-12','2020-03-12T00:00:00Z','foster'),
  row('날짜 없음','','2030-01-01T00:00:00Z'),
  row('5월 진료','20200502','2020-08-30T00:00:00Z'), // 늦게 입력한 과거 진료
  row('6월 오전','20200603','2020-06-03T08:00:00+09:00'),
  row('6월 늦은 기록','2020-06-03','2020-06-03T00:00:00Z','adopting'),
  row('비정상 날짜','20200231')
];
const sorted = [legacy[4],legacy[3],legacy[2],legacy[0],legacy[1],legacy[5]];
const record = {status:'adopting', statusUpdatedAt:'2020-06-03T00:00:00Z', logs:legacy, photoNote:'비공개 시험 메모', qrSlot:2};
const key = id(1), care = '/api/admin/animals/'+key, history = '/api/animals/'+key+'/logs';
const ids = rows => Array.from(rows, l => l.id);
const req = (method,body,headers={}) => ({method,headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
async function json(response, code=200) {
  const r = await response, body = await r.json();
  assert.equal(r.status, code, JSON.stringify(body)); return body;
}
async function site(t, mongo=false) {
  const dir = await makeSite(), file = path.join(dir,'data/db.json'); let s;
  t.after(async () => { if (s) await s.close(); await fs.rm(dir,{recursive:true,force:true}); });
  const opts = {count:2};
  const animals = {[key]:record,[id(2)]:{status:'foster'}};
  if (mongo) Object.assign(opts,{mockCareDB:true,careDocs:Object.entries(animals).map(([_id,r])=>({_id,...r})),traceAnimalPatches:true});
  else await fs.writeFile(file,JSON.stringify({animals}));
  const before = await fs.readFile(file);
  async function start() {
    s = await boot(dir,opts); if (mongo) await s.rpc('db');
    const {token} = await json(s.req('/api/admin/login',req('POST',{password:s.password})));
    const auth = {Authorization:'Bearer '+token};
    return {s, auth, send:(path,method,body,code) => json(s.req(path,req(method,body,auth)),code),
      card:async(admin=false) => (await json(s.req(admin?'/api/admin/animals':'/api/animals',{headers:admin?auth:{}}))).items.find(x=>x.desertionNo===key)};
  }
  return {...await start(), file, before, restart:async()=>{await s.close();return start();}};
}

test('케어 날짜는 시간대와 무관한 달력 날짜. 윤일과 달 길이를 검증하고 입력·표시 형식은 일치', () => {
  for (const d of ['20240609','2024-06-09',20240609,' 2024.6.9 ']) {
    assert.equal(date.key(d),'20240609'); assert.equal(date.forInput(d),'2024-06-09'); assert.equal(date.label(d),'2024.06.09');
  }
  assert.equal(date.key('2000-02-29'),'20000229');
  for (const value of ['19000229','20230229','2026-04-31','20260001','20261301','20260200','2026-06','',null,{},'x20260102']) {
    assert.equal(date.key(value),''); assert.equal(date.forInput(value),''); assert.equal(date.label(value),'날짜 미상');
  }
});

test('최신 날짜 → 같은 날의 생성 시각 → 원래 배열 순서, 날짜 없는 행은 마지막. 원본은 수정하지 않는다', () => {
  const rows=Object.freeze([row('a','2023-12-31','2030-04-01T00:00:00Z'),row('m','20240101'),row('e','20240101','2024-01-01T09:00:00+09:00'),
    row('bad',''),row('n','2024-01-01'),row('f','2024-01-01','2024-01-01T00:00:00Z'),row('last','20240101','2024-01-01T00:00:01Z')]);
  assert.deepEqual(ids(date.ordered(rows)),['last','e','f','m','n','a','bad']);
  assert.equal(date.latest(rows).id,'last'); assert.equal(date.latest([rows[3]]),null);
  assert.equal(date.latest([]),null); assert.deepEqual(date.ordered(null),[]);
});

for (const mongo of [false,true]) test(`${mongo?'모의 MongoDB':'로컬 파일'}: 기존 이력을 처음 열 때부터 상세·최근 카드·같은 상태 응답 일치, 재저장 없음`, async t => {
  const {s,card,send,file,before} = await site(t,mongo);
  const logs = await json(s.req(history)); assert.deepEqual(logs,{status:'adopting',logs:sorted});
  for (const admin of [false,true]) {
    const item = await card(admin); assert.equal(item.logCount,6);
    assert.deepEqual(item.lastLog,{date:sorted[0].date,title:sorted[0].title,type:'adopting'});
  }
  assert.deepEqual((await send(care+'/status','PUT',{status:'adopting'})).record,{...record,logs:sorted});
  for (const [method,url] of [['POST',care+'/logs'],['PUT',care+'/logs/'+encodeURIComponent(legacy[0].id)]]) {
    await send(url,method,{date:'2020-02-30',title:'잘못된 날짜'},400);
  }
  assert.deepEqual((await json(s.req(history))).logs,sorted);
  assert.deepEqual(await fs.readFile(file),before);
  if (mongo) assert.equal((await s.rpc('get')).careWrites.length,0);
});

test('추가·날짜 수정·삭제·상태 전환 직후와 재시작 후에도 실제 케어 날짜순. 과거 기록·생성 시각·독립 필드 보존', async t => {
  const f = await site(t); const {send} = f;
  // 자동 기록 생성을 끈 상태 변경에서도 오래된 배열을 그대로 돌려주지 않는다.
  assert.deepEqual((await send(care+'/status','PUT',{status:'foster',addLog:false})).record.logs,sorted);
  const {log,logs} = await send(care+'/logs','POST',{date:'2020-04-15',title:'4월 접종',type:'vaccine'});
  assert.equal(log.date,'20200415'); assert.deepEqual(logs,[...sorted.slice(0,3),log,...sorted.slice(3)]);
  const url = care+'/logs/'+log.id;
  const edit = await send(url,'PUT',{date:'20200701',title:'7월 접종',type:'vaccine'});
  assert.deepEqual(edit.logs,[{...log,date:'20200701',title:'7월 접종'},...sorted]);
  assert.equal((await f.card()).lastLog.title,'7월 접종');
  const back = await send(url,'PUT',{date:'2019-12-31',title:'전년도 접종',type:'vaccine'});
  assert.deepEqual(back.logs,[...sorted.slice(0,4),{...log,date:'20191231',title:'전년도 접종'},...sorted.slice(4)]);
  assert.equal((await f.card()).lastLog.title,sorted[0].title);
  assert.deepEqual((await send(url,'DELETE')).logs,sorted);
  // 인라인과 같은 저장: 자동 기록의 날짜는 UTC가 아닌 생성 시점의 서울 날짜이며 중복되지 않는다.
  const status = {status:'confirmed',expectedStatus:'foster'};
  const {record:r} = await send(care+'/status','PUT',status);
  const auto = r.logs[0]; assert.equal(auto.title,'입양확정');
  const kst = new Date(Date.parse(auto.createdAt)+9*3600_000).toISOString().slice(0,10).replace(/-/g,'');
  assert.equal(auto.date,kst); assert.deepEqual(r.logs,[auto,...sorted]);
  assert.deepEqual((await send(care+'/status','PUT',status)).record,r);
  await until(() => Date.now() > Date.parse(auto.createdAt)); // 같은 밀리초라면 원래 배열 순서가 맞다.
  const newer = await send(care+'/logs','POST',{date:auto.date,title:'같은 날의 후속 소식',type:'note'});
  assert.deepEqual(newer.logs,[newer.log,auto,...sorted]);
  const without = await send(care+'/logs/'+newer.log.id,'DELETE'); assert.deepEqual(without.logs,r.logs);
  await until(async () => JSON.stringify(JSON.parse(await fs.readFile(f.file)).animals[key].logs)===JSON.stringify(r.logs));
  const {s,card} = await f.restart(); assert.deepEqual((await json(s.req(history))).logs,r.logs);
  assert.equal((await card()).lastLog.title,auto.title); assert.equal((await card(true)).photoNote,record.photoNote);
  assert.equal((await card(true)).qrSlot,2);
});

test('기록 없는 예전 문서는 첫 기록을 추가할 수 있고 없는 기록 수정 요청은 404', async t => {
  const {send} = await site(t), base = `/api/admin/animals/${id(2)}/logs`;
  await send(base+'/missing','PUT',{date:'2020-04-15',title:'없음'},404);
  const first = await send(base,'POST',{date:'20200415',title:'첫 기록'}); assert.deepEqual(first.logs,[first.log]);
});

test('브라우저 코드: 관리자 목록은 날짜순, 두 옛 형식의 편집 날짜 일치, 공개 입소·공고와 실제 기록도 같은 기준',async () => {
  const fields = {}, document = {addEventListener(){},getElementById:k=>k==='adminVersion'?null:fields[k] ||= {style:{}},body:{}};
  async function client(name) {
    const ctx = vm.createContext({window:{scrollTo(){}},document,setInterval(){},sessionStorage:{getItem:()=>''}});
    for (const file of ['careStatus.js','careLogDate.js',name]) vm.runInContext(await fs.readFile(path.join(__dirname,'../js',file),'utf8'),ctx,{filename:file});
    return ctx;
  }
  const a = await client('admin.js'); a.logs = legacy;
  const html = a.renderLogList(legacy);
  assert.deepEqual([...html.matchAll(/class="t">([^<]+)</g)].map(m=>m[1]),ids(sorted));
  assert(html.includes('2020.06.03')); assert(html.includes('날짜 미상'));
  vm.runInContext("selected={desertionNo:'1'}; record={logs};",a);
  for (const l of [legacy[3],legacy[4]]) {a.startEditLog(l.id);assert.equal(fields.logDate.value,'2020-06-03');assert.equal(fields.logTitle.value,l.title);}
  const p = await client('app.js'), animal = {happenDt:'20200515',noticeSdt:'2020-06-03',noticeEdt:'20200617'};
  const wanted = [sorted[0].id,sorted[1].id,'auto-notice','auto-intake',...ids(sorted.slice(2))];
  assert.deepEqual(ids(p.buildTimelineEntries(animal,legacy)),wanted);
  const tl = p.timelineHtml(animal,legacy);
  assert.deepEqual([...tl.matchAll(/class="tl-date">([^<]+)</g)].map(m=>m[1]),['2020.06.03','2020.06.03','2020.06.03','2020.05.15','2020.05.02','2020.03.12','날짜 미상','날짜 미상']);
  assert.equal((tl.match(/class="tl-latest"/g)||[]).length,1);
  assert(!p.timelineHtml({},[legacy[1]]).includes('class="tl-latest"'));
});
