'use strict';
// 공공기관 대표 전화 경로만 검증한다. 운영 DB, 공공 API, 전화 걸기는 사용하지 않는다.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), vm = require('node:vm');
const contact = require('../js/shelterContact');
const {makeSite,boot,id,until} = require('./fixtures/t2-site.cjs');

const center = {careNm:'강화군 동물보호센터',orgNm:'인천광역시 강화군'};
const phone='010-2797-3786', ref='ganghwa-center', direct={careTel:phone,shelterContactId:ref};
const other='010-0000-0000', landline='032-000-0000';
const fields=value=>contact.fromApi({...center,careTel:value});

test('실제 공고의 기관명·관할이 일치해야 등록 휴대전화가 연결된다. 동일 기관의 누락/마스킹도 처리',()=>{
  for (const input of [phone,'01027973786',' (010) 2797.3786 ','+82 10 2797 3786',null,undefined,' ','***********','010-****-3786','미제공']) {
    assert.deepEqual(fields(input),direct);
  }
  assert.deepEqual(contact.fromApi({careNm:'강화군동물보호센터 ',orgNm:' 강화군 ',careTel:phone}),direct);
  for(const r of [{...center,careNm:'다른 보호소'},{...center,careNm:'강화군 동물보호센터 분소'},{...center,orgNm:'다른 관할'},
    {careNm:center.careNm},{orgNm:center.orgNm},{shelterContactId:ref,noticeNo:'인천-강화-2026-00001'}]) {
    for(const value of [phone,'',other]) assert.deepEqual(contact.fromApi({...r,careTel:value}),{});
  }
  // 공식 공고와 명시적으로 다른 휴대전화, 개인 번호만 있는 행을 임의로 연결하지 않는다.
  for(const value of [other,'010-****-0000','032-000-0000 내선 1','비공개','032-0','tel:01027973786',{},42]) assert.deepEqual(fields(value),{});
  assert.deepEqual(contact.fromApi({officetel:landline,chargeTel:other,ownerTel:other}),{});
});

test('공개 careTel의 유선은 기관 기본값보다 우선하며, 표시/통화 URI 모두 검증한 숫자로만 구성',()=>{
  for(const [raw,label,href] of [['(032) 000-0000',landline,'tel:+82320000000'],['02.0000.0000','02-0000-0000','tel:+82200000000'],['+82 64 000 0000','064-000-0000','tel:+82640000000']]) {
    const row=fields(raw);assert.deepEqual(row,{careTel:label});assert.deepEqual(contact.dial(row),{label,href});
  }
  assert.deepEqual(contact.dial(direct),{label:phone,href:'tel:+821027973786'});
  assert.equal(contact.dial({careTel:other}),null);assert.equal(contact.dial({...direct,careNm:'타 센터'}),null);
  assert.equal(contact.dial({...direct,careTel:other}),null);assert.equal(contact.dial({shelterContactId:'unknown'}),null);
});

async function json(p){const r=await p;assert.equal(r.status,200);return r.json();}
test('실제 목록 API와 재시작: 보호소 3형식·타 기관·변경 번호 구분. 디스크에 원번호·직원 연락처 없음',async t=>{
  const dir=await makeSite();let s;t.after(async()=>{if(s)await s.close();await fs.rm(dir,{recursive:true,force:true});});
  const rows=[{...center,careTel:phone},{...center,careTel:''},{...center,careTel:'***********'},
    {...center,careTel:'(032) 000-0000'},{...center,careTel:other},
    {orgNm:center.orgNm,careNm:'다른 보호센터',careTel:'',officetel:landline,shelterContactId:ref},
    {orgNm:'인천광역시 타 구',careNm:center.careNm,careTel:phone},{...center,careNm:'다른 보호센터',careTel:landline}];
  const options={count:rows.length,rows:rows.map(r=>({...r,chargeTel:other,noticeEdt:'20200101'}))};
  s=await boot(dir,options);
  const get=async()=>new Map((await json(s.req('/api/animals'))).items.map(a=>[a.desertionNo,a]));
  const items=await get();for(const n of [1,2,3]) assert.deepEqual(contact.dial(items.get(id(n))),{label:phone,href:'tel:+821027973786'});
  for(const n of [4,8]) assert.deepEqual(contact.dial(items.get(id(n))),{label:landline,href:'tel:+82320000000'});
  for(const n of [5,6,7]) assert.equal(contact.dial(items.get(id(n))),null);
  for(const a of items.values())for(const k of ['officetel','chargeTel','chargeNm','ownerTel']) assert(!(k in a));
  const file=path.join(dir,'cache','animals-snapshot.json');
  const str=await until(async()=>fs.readFile(file,'utf8').catch(()=>false)),snapshot=JSON.parse(str);
  assert.deepEqual(snapshot.items.filter(a=>a.shelterContactId===ref).map(a=>a.desertionNo).sort(),[id(1),id(2),id(3)]);
  for(const value of [phone,other,landline,'careTel','chargeTel','officetel','TEST_ONLY_'])assert(!str.includes(value));
  assert.equal((await s.rpc('get')).detail.length,0,'전화 확인을 위해 상세 크롤링하지 않는다');
  await s.close(); s=null;
  // 구버전 또는 오염된 캐시의 전화/기관명은 ID 없이 살리지 않는다.
  const stale=snapshot.items.find(a=>a.desertionNo===id(7)); Object.assign(stale,center,{careTel:landline});
  await fs.writeFile(file,JSON.stringify(snapshot));s=await boot(dir,{...options,offline:true});
  const cold=await get();for(const n of [1,2,3])assert.equal(cold.get(id(n)).careTel,phone);
  for(const n of [4,5,6,7,8])assert.equal(cold.get(id(n)).careTel,undefined);
});

test('실제 공개 JS: 카드 캐시는 기관 ID만 보존, 번호 없는 옛 카드에는 해당 공식 공고 링크만 제공',async()=>{
  const ctx=vm.createContext({window:{},document:{addEventListener(){}}});
  for(const f of ['careStatus.js','shelterContact.js','app.js'])vm.runInContext(await fs.readFile(path.join(__dirname,'../js',f),'utf8'),ctx,{filename:f});
  const live={desertionNo:id(1),...center,...direct,officetel:other,chargeTel:other};
  const cached=ctx.cachedCard(live);assert.equal(cached.shelterContactId,ref);
  for(const value of ['careTel','officetel','chargeTel',phone,other])assert(!JSON.stringify(cached).includes(value));
  for(const a of [live,cached]) {
    const html=ctx.modalDetailHtml(a,'개','보호중','공고');assert(html.includes('입양 문의처') && html.includes('보호소 전화번호'));
    assert(html.includes('href="tel:+821027973786"')); assert(html.includes('📞 '+phone));
  }
  for(const a of [{desertionNo:id(1),chargeTel:other},{...cached,shelterContactId:'다른 기관'},ctx.cachedCard({careTel:landline,desertionNo:id(1)})]) {
    const html=ctx.shelterPhoneHtml(a); assert(!html.includes('tel:'));
    assert(html.includes('https://www.animal.go.kr/front/awtis/public/publicDtl.do?desertionNo='+id(1)));
  }
  assert(ctx.shelterPhoneHtml({desertionNo:'알 수 없음'}).includes('institutionList.do'));
});
