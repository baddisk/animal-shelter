'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {canonicalPhoto,readNoticePhotos,readProtectionPhotos,extractKawisPhotos}=require('../services/noticePhotos');
const {createAnimalSync,cachePhoto}=require('../services/animalSync');
const {makeSite,boot,until,id}=require('./fixtures/t2-site.cjs');

// 605번에서 실제 확인한 공개 파일 경로와 슬롯 문구만 재현한다. 원문 HTML·세션·개인정보는 저장하지 않는다.
const no='428357202601721', notice='인천-강화-2026-00605', other='인천-강화-2026-01605';
const origin='https://www.animal.go.kr', api='http://openapi.animal.go.kr/openapi/service/rest/fileDownloadSrvc';
const p1='/files/shelter/2026/10/202612011212900.jpg', p2='/files/shelter/2026/11/202611281711786.jpg';
const old1=api+'/files/shelter/2026/11/202611281711680.jpg',raw2=api+p2;
const more='/files/shelter/extra.jpg', newer='/files/shelter/later.jpg';
const wrapper=p=>'/front/fileMng/imageView.do;jsessionid=FIXTURE_NOT_A_SESSION?f='+p;
const pic=(role,p,n=notice,linkTitle=role)=>`<li><a class="thum-zoom" href="${wrapper(p)}" title="공고번호-${n} ${linkTitle}"><img class="photoArea" src="${wrapper(p)}" alt="공고번호-${n} ${role}"></a></li>`;
const album=(content,attachments='')=>`<div class="animals-detail"><ul class="thum-list piece5">${content}</ul>${attachments}</div>`;
const html=(p=p1,n=notice)=>album(pic('전신-전면',p,n)+pic('얼굴-근접',p2,n));
const fixtureRow=(over={})=>({desertionNo:no,noticeNo:notice,noticeSdt:'20261128',noticeEdt:'20261208',happenDt:'20261128',
  updTm:'v1',processState:'보호중',popfile1:old1,popfile2:raw2,...over});

test('공식 뷰어의 f 경로만 깨끗한 파일 주소로 바꾼다. 일반 쿼리 또는 외부 파일은 저장하지 않는다',()=>{
 for(const u of [wrapper(p1),origin+wrapper(p1),'/front/fileMng/imageView.do?f='+encodeURIComponent(p1),p1,origin+p1,api+p1]){
   assert.equal(canonicalPhoto(u),origin+p1);assert.equal(cachePhoto(canonicalPhoto(u)),origin+p1);
 }
 // 파일명에 [1] 꼬리표가 붙은 사진도 버리지 않는다(인코딩된 %5B1%5D 포함).
 const bracket='/files/shelter/2026/12/202612071812948[1].jpg';
 assert.equal(canonicalPhoto(wrapper(bracket)),origin+bracket);
 assert.equal(canonicalPhoto(wrapper(bracket.replace('[1]','%5B1%5D'))),origin+bracket);
 assert.equal(cachePhoto(origin+bracket),origin+bracket);
 for(const u of ['https://other.example'+wrapper(p1),wrapper('https://other.example/photo.jpg'),wrapper('/unrelated/file.jpg'),wrapper(p1)+'&note=fixture',
     wrapper(p1)+'&f='+p2,wrapper(p1+'%3Ftoken%3Dfixture'),wrapper(p1.replace('.jpg','.txt')),origin+p1+'?session=fixture',origin+p1+'#section',null]) assert.equal(canonicalPhoto(u),'');
 assert.equal(cachePhoto(origin+wrapper(p1)), ''); // 기존 전체 저장 허용 목록을 열어 버리지 않는다.
});
test('대표/얼굴 사진은 같은 공고번호와 용도로만 매칭한다. DOM 순서, 대문자·속성 순서, 부가 사진과 중복에 무관',()=>{
 const page='<img src="/files/shelter/banner.jpg">'+album(`<li><img src="${more}"></li>`+pic('얼굴-근접',p2)+pic('전신-전면',p1)+
   `<LI><IMG ALT="공고번호-${notice} 전신 - 전면" SRC="${p1}"></LI>`, '<button onclick="fn_fileDownload(123456,3)">추가 사진</button>');
 const r=readNoticePhotos(page,notice);assert.deepEqual(r.slots,{popfile2:origin+p2,popfile1:origin+p1});
 assert.deepEqual(r.images,[origin+p1,origin+p2,origin+more,origin+'/query.do?pid=desertion_shelter&cmd=fileDownload&f_id=123456&f_seq=3']);
 assert.equal(r.noticeNo,notice);assert(!JSON.stringify(r).includes('FIXTURE_'));
 const onlyFace=readNoticePhotos(album(pic('얼굴-근접',p2)),notice);assert.deepEqual(onlyFace.slots,{popfile2:origin+p2});
});
test('다른 공고, 서로 다른 대표 사진 2장, 슬롯 설명 충돌, 확인 불가 페이지는 실패로 취급',()=>{
 for(const page of [html(p1,other),album(pic('전신-전면',p1)+pic('얼굴-근접',p2,other)),album(pic('전신-전면',p1)+pic('전신-전면',newer)),
   album(pic('전신-전면',p1,notice,'얼굴-근접')),album(pic('기타 사진',p1,notice,'전신-전면')),album(pic('전신-전면','/not-a-shelter-file/photo.jpg')),album('<img src="/files/shelter/extra.jpg">'),
   '<html><p>잠시 후 다시 이용해 주세요</p></html>'])assert.throws(()=>readNoticePhotos(page,notice));
 assert.throws(()=>readNoticePhotos(html(),'2026-00605')); // 다른 지역의 같은 일련번호는 충분한 증명이 아니다.
});
test('옛 양식의 실제 추가 사진·다운로드는 유지하지만 카드 첫 장으로 승격하지 않는다',()=>{
 const page=`<script>var e='<img src="/files/shelter/not-content.jpg">'</script><img data-src="${more}"><button onclick="fn_fileDownload(987654,2)">사진</button>`;
 assert.deepEqual(readNoticePhotos(page,notice),{images:[origin+more,origin+'/query.do?pid=desertion_shelter&cmd=fileDownload&f_id=987654&f_seq=2']});
});
test('extractKawisPhotos: jsessionid 유무와 무관하게 f 경로만 뽑고 중복 제거·순서 유지, 세션 꼬리표는 넣지 않는다',()=>{
 const sid='Xnc8ec7.ABC.aniwas2_servlet_front', a='/files/shelter/2026/12/202612071812948[1].jpg', b='/files/shelter/2026/12/202612191712826.jpg';
 const html=`<img src="${wrapper(a).replace('FIXTURE_NOT_A_SESSION',sid)}"><a href="${wrapper(a).replace('FIXTURE_NOT_A_SESSION',sid)}">큰 사진</a>`+
   `<img src="/front/fileMng/imageView.do?f=${b}"><img src="${wrapper(b.replace('.jpg','%5B2%5D.jpg'))}">`+
   `<img src="${wrapper('/unrelated/photo.jpg')}"><img src="${wrapper(b)}&amp;note=x">`;
 const out=extractKawisPhotos(html);
 assert.deepEqual(out,[`https://www.animal.go.kr/front/fileMng/imageView.do?f=${a}`,
   `https://www.animal.go.kr/front/fileMng/imageView.do?f=${b}`,
   `https://www.animal.go.kr/front/fileMng/imageView.do?f=${b.replace('.jpg','[2].jpg')}`]);
 assert(!JSON.stringify(out).includes('jsessionid'));
 assert.deepEqual(extractKawisPhotos(''),[]);assert.deepEqual(extractKawisPhotos('<p>사진 없음</p>'),[]);
});
test('보호동물 페이지: 같은 역할 문구가 두 번 붙은 8장도 순서대로 전부 읽고 대표는 첫 사진으로 정한다',()=>{
 const sid='Xnc8ec7.ABC.aniwas2_servlet_front';
 const files=['202612191712826','20261207181204','202612071812948[1]','20261207181283','202612071812151','202612071812205','202612071813001','202612071813002[2]'];
 const roles=['전신-전면','얼굴-근접','전신-전면','전신-좌측(머리가 좌측)','전신-우측','얼굴-근접','얼굴-근접','전신-전면'];
 const n14='인천-강화-2026-00614';
 const page='<div class="animals-detail"><ul class="thum-list">'+files.map((f,i)=>{
   const p=`/files/shelter/2026/12/${f}.jpg`, w='/front/fileMng/imageView.do;jsessionid='+sid+'?f='+p;
   return `<li><a class="thum-zoom" href="${w}" title="공고번호-${n14} ${roles[i]}"><img class="photoArea" src="${w}" alt="공고번호-${n14} ${roles[i]}"></a></li>`;
 }).join('')+'</ul></div>';
 const r=readProtectionPhotos(page,n14);
 assert.deepEqual(r.images,files.map(f=>origin+`/files/shelter/2026/12/${f}.jpg`));
 assert.deepEqual(r.slots,{popfile1:origin+'/files/shelter/2026/12/'+files[0]+'.jpg',popfile2:origin+'/files/shelter/2026/12/'+files[1]+'.jpg'});
 assert.equal(r.noticeNo,n14);assert(!JSON.stringify(r).includes('jsessionid'));
 assert.throws(()=>readProtectionPhotos(page.replaceAll('00614','00615'),n14),/mismatch/);
 assert.throws(()=>readProtectionPhotos('<html><body>사진 없음</body></html>',n14));
});
async function syncScene(t) {
 const d=await fs.mkdtemp(path.join(os.tmpdir(),'carelink-official-slots-'));t.after(()=>fs.rm(d,{recursive:true,force:true}));
 const file=path.join(d,'animals-snapshot.json'),f={rows:[fixtureRow()],html:html(),ms:Date.parse('2026-12-01T04:00:00Z'),reads:0,waits:[]};
 const deps={snapshotFile:file,now:()=>f.ms,shareIdOf:a=>a.noticeNo,wait:async ms=>{f.ms+=ms;f.waits.push(ms);},
   fetchAllAnimalsFromApi:async()=>f.rows,crawlDetailImages:async(key,n)=>{assert.equal(key,no);f.reads++;if(f.fault)throw Error('fixture offline');return readNoticePhotos(f.html,n);},getResizedImage:async()=>{}};
 const create=()=>createAnimalSync(deps);return {f,file,s:create(),create};
}
const view=s=>s.forDisplay(s.findByShareId(no));
test('구버전의 0장 성공 기록은 한 번 복구. 실제 API 자리와 표시 자리를 분리해 주기·수동 수집·재시작 모두 정확',async t=>{
 const {f,file,s,create}=await syncScene(t),stamp=new Date(f.ms).toISOString();
 await fs.writeFile(file,JSON.stringify({items:f.rows,syncedAt:stamp,extra:{[no]:{images:[],crawledAt:stamp,updTm:'v1',popfile1:old1,popfile2:raw2}}}));
 s.loadFromDisk();assert.equal(view(s).popfile1,old1);await s.runSync();assert.equal(f.reads,1);
 assert.equal(s.getSnapshot().items[0].popfile1,old1);assert.equal(view(s).popfile1,origin+p1);assert.equal(view(s).popfile2,origin+p2);assert.deepEqual(s.getImages(no),[origin+p1,origin+p2]);
 const disk=JSON.parse(await fs.readFile(file));assert.equal(disk.items[0].popfile1,old1);assert.equal(disk.extra[no].popfile1,old1);assert.equal(disk.photoSlots[no].popfile1.url,origin+p1);
 assert.doesNotMatch(JSON.stringify(disk),/FIXTURE_|imageView\.do|공고번호-|<img/);const cold=create();cold.loadFromDisk();assert.equal(view(cold).popfile1,origin+p1);
 await cold.runSync();assert.equal(f.reads,1,'표시용 주소 때문에 12시간 제한이 매번 풀리지 않는다');
 f.html=html(newer);await cold.runSync({force:true});assert.equal(f.reads,2);assert.equal(view(cold).popfile1,origin+newer);
 f.rows[0].popfile2=api+'/files/shelter/updated-face.jpg';await cold.runSync();assert.equal(f.reads,3,'API 주소 변경 감지도 유지');
});
test('실패·다른 개체·모호한 페이지에는 마지막 검증 결과 보존; 같은 개체의 다음 정상 수집에서만 교체',async t=>{
 const {s,f,create}=await syncScene(t);await s.runSync();
 for(const invalid of [html(newer,other),'<html><img src="/files/shelter/unmarked.jpg"></html>',album(pic('전신-전면',p1)+pic('전신-전면',newer))]) {
   f.html=invalid;await s.runSync({force:true});assert.equal(view(s).popfile1,origin+p1);assert.deepEqual(s.getImages(no),[origin+p1,origin+p2]);
 }
 f.fault=true;await s.runSync({force:true});const cold=create();cold.loadFromDisk();assert.equal(view(cold).popfile1,origin+p1);
 f.fault=false;f.html=album(pic('얼굴-근접',newer));await cold.runSync({force:true});assert.equal(view(cold).popfile1,origin+p1);assert.equal(view(cold).popfile2,origin+newer);
 assert.deepEqual(cold.getImages(no),[origin+p1,origin+newer]);const partial=create();partial.loadFromDisk();assert.equal(view(partial).popfile1,origin+p1);
 f.html=html(p1,other);f.rows[0].noticeNo=other;await cold.runSync();assert.equal(view(cold).popfile1,origin+p1);assert.equal(view(cold).noticeNo,other);assert.equal(cold.getSnapshot().photoSlots[no].noticeNo,other);
});
test('공고가 끝나면 수집 중단: 같은 API 사진이면 검증된 표지 유지, 새 API 사진·공고 변경·목록 제외에는 과거 표지 철회',async t=>{
 const {s,f,create}=await syncScene(t);await s.runSync();f.ms+=9*86400000;await s.runSync({force:true});assert.equal(f.reads,1);assert.deepEqual(s.getImages(no),[]);assert.equal(view(s).popfile1,origin+p1);
 const restored=create();restored.loadFromDisk();assert.equal(view(restored).popfile1,origin+p1);
 f.rows[0].popfile1=api+newer;await restored.runSync();assert.equal(view(restored).popfile1,api+newer);assert.equal(view(restored).popfile2,origin+p2);
 f.rows[0].noticeNo=other;await restored.runSync();assert.equal(view(restored).popfile2,raw2);assert(!restored.getSnapshot().photoSlots[no]);
 f.rows=[fixtureRow({desertionNo:'2',noticeNo:'인천-강화-2026-00002'})];await restored.runSync();assert.equal(restored.findByShareId(no),null);assert.deepEqual(Object.keys(restored.getSnapshot().photoSlots),[]);
});
test('조작되거나 예전 형식인 디스크의 미검증 슬롯·다른 공고·세션 주소는 표시하지 않는다',async t=>{
 const {s,f,file}=await syncScene(t);const slot={url:origin+p1,api:old1};
 for(const saved of [{noticeNo:other,popfile1:slot},{noticeNo:notice,popfile1:{...slot,url:origin+wrapper(p1)}},
    {noticeNo:notice,popfile1:{...slot,url:'https://other.example'+p1}},{noticeNo:notice,popfile1:{...slot,api:null}}]) {
   await fs.writeFile(file,JSON.stringify({items:f.rows,extra:{},photoSlots:{[no]:saved},syncedAt:new Date(f.ms).toISOString()}));s.loadFromDisk();assert.equal(view(s).popfile1,old1);
 }
});

test('격리 실서버: 605번 목록/상세 순서·관리자 썸네일은 QR 1번, 1번 업로드 표시 시 OG는 2번. 강제/재시작 및 읽기 전용 유지',{timeout:18000},async t=>{
 const dir=await makeSite();let s;t.after(async()=>{if(s)await s.close();await fs.rm(dir,{recursive:true,force:true});});
 const dbfile=path.join(dir,'data/db.json'),db=JSON.stringify({animals:{[no]:{status:'foster',logs:[],qrMade:{verified:true},qrSlot:1}}});await fs.writeFile(dbfile,db);
 const day=d=>new Date(Date.now()+9*3600000+d*86400000).toISOString().slice(0,10).replace(/-/g,'');
 const rows=[fixtureRow({happenDt:day(-1),noticeSdt:day(-2),noticeEdt:day(4),orgNm:'인천광역시 강화군',careNm:'강화군 동물보호센터',careTel:''}),{noticeEdt:day(-1)}];
 const opts={rows,count:2,controlSync:true,qrExtras:html()};s=await boot(dir,opts);
 const read=async p=>{const r=await s.req(p);assert.equal(r.status,200);return r.json();};
 await until(async()=>(await s.rpc('get')).syncDelays.length===1);
 const list=async()=>(await read('/api/animals')).items,first=async()=>(await list()).find(a=>a.desertionNo===no),a=await first();
 assert.equal(a.popfile1,origin+p1);assert.equal(a.popfile2,origin+p2);assert.equal(a.customStatus,'foster');assert.equal(a.cardPhotoFit,'contain');assert.equal(a.careTel,'010-2797-3786');assert(!/photoSlots|qrMade|qrSlot|FIXTURE_/.test(JSON.stringify(a)));
 const extras=async()=>(await read('/api/detail-images?desertionNo='+no)).images;assert.deepEqual(await extras(),[origin+p1,origin+p2]);
 const {token}=await(await s.req('/api/admin/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:s.password})})).json();
 const h={Authorization:'Bearer '+token};const adm=(await(await s.req('/api/admin/animals',{headers:h})).json()).items.find(x=>x.desertionNo===no);
 assert.equal(adm.popfile1,origin+p1);assert.equal(adm.qrSlot,1);assert.deepEqual(adm.qrPhotos.map(p=>new URL(p.thumb,s.base).searchParams.get('url')),[old1,raw2]);
 const share=await(await s.req('/a/2026-00605')).text(),og=/property="og:image" content="([^"]+)/.exec(share)[1];assert.equal(new URL(og.replace(/&amp;/g,'&')).searchParams.get('url'),origin+p2);
 assert.equal((await s.req('/q/26-605',{redirect:'manual'})).headers.get('location'),'/a/2026-00605');assert.equal((await s.rpc('get')).detail.length,1,'방문자가 크롤링을 유발하지 않는다');
 await s.rpc('providerPhotos',{field:'popfile1',index:0,url:old1,html:html(newer)});assert.equal((await s.req('/api/admin/sync',{method:'POST'})).status,401);
 assert.equal((await s.req('/api/admin/sync',{headers:h,method:'POST'})).status,200);assert.equal((await first()).popfile1,origin+newer);assert.equal((await s.rpc('get')).detail.length,2);
 assert.equal((await list()).find(x=>x.desertionNo===id(2)).cardPhotoFit,undefined);assert.equal((await list()).find(x=>x.desertionNo===id(2)).popfile1,'https://www.animal.go.kr/files/shelter/shared.jpg');await s.close();s=null;s=await boot(dir,{...opts,offline:true});
 assert.equal((await first()).popfile1,origin+newer);assert.deepEqual(await extras(),[origin+newer,origin+p2]);assert.equal(await fs.readFile(dbfile,'utf8'),db);
});

test('QR 자리 기록이 없을 때: 같은 파일의 호스트 차이는 일반 카드 유지. 실제 교체 표지와 다른 원본 후보는 그대로',async t=>{
 const dir=await makeSite();let s;t.after(async()=>{if(s)await s.close();await fs.rm(dir,{recursive:true,force:true});});
 s=await boot(dir,{count:1,controlSync:true,rows:[{desertionNo:no,noticeNo:notice,popfile1:api+p1,popfile2:raw2}],qrExtras:html()});
 await until(async()=>(await s.rpc('get')).syncDelays.length===1);
 const {token}=await(await s.req('/api/admin/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:s.password})})).json();const h={Authorization:'Bearer '+token};
 const row=async()=>(await(await s.req('/api/admin/animals',{headers:h})).json()).items[0];
 let a=await row();assert.equal(a.cardPhotoFit,undefined);assert.equal(a.popfile1,origin+p1);assert.equal(a.qrPhotos.length,2);
 await s.rpc('providerPhotos',{field:'popfile1',index:0,url:old1,html:html()});await s.rpc('tickSync');await until(async()=>(await s.rpc('get')).syncDelays.length===2);
 a=await row();assert.equal(a.cardPhotoFit,'contain');assert.equal(a.qrSlot,null);assert.deepEqual(a.qrPhotos.map(p=>new URL(p.thumb,s.base).searchParams.get('url')),[old1,raw2,origin+p1]);
});

test('방문자 카드: 교체 표지에만 전체 사진과 바깥 배지. 재방문 캐시도 허용된 표시값만 받는다',async()=>{
 const vm=require('node:vm'),grid={},empty={style:{}},c=vm.createContext({URL,URLSearchParams,
   document:{addEventListener(){},getElementById:k=>k==='animalGrid'?grid:empty},window:{addEventListener(){}}});
 for (const name of ['careStatus','app']) vm.runInContext(await fs.readFile(path.join(__dirname,'../js/'+name+'.js'),'utf8'),c);
 c.a=fixtureRow({popfile1:origin+p1,popfile2:origin+p2});
 for(const [value,whole] of [['contain',true],['cover',false],['not-a-css-option',false],[undefined,false]]){
   c.a.cardPhotoFit=value;const fit=vm.runInContext('allAnimals=[cachedCard(a)];renderPage();allAnimals[0].cardPhotoFit',c);
   assert.equal(fit,whole?'contain':undefined);assert.equal(grid.innerHTML.includes('card-image-whole'),whole);
   assert.equal(grid.innerHTML.includes('class="card-photo-labels"'),whole);
   assert(grid.innerHTML.includes(encodeURIComponent(origin+p1)));assert(!grid.innerHTML.includes('not-a-css-option'));
 }
});
