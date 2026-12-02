'use strict';
const { parse } = require('parse5');

const ORIGIN = 'https://www.animal.go.kr';
const SLOTS = Object.freeze(['popfile1', 'popfile2']);
const file = /^\/files\/shelter\/(?:[a-z\d_-]+\/){0,6}[a-z\d_-]+\.(?:jpe?g|png|gif|webp)$/i;
const viewer = /^\/front\/fileMng\/imageView\.do(?:;jsessionid=[\w.-]{1,256})?$/i;
const apiPrefix = '/openapi/service/rest/fileDownloadSrvc';
const noticePattern = /^[가-힣A-Za-z0-9]+(?:-[가-힣A-Za-z0-9]+)*-\d{4}-\d{5}$/u;
function validNotice(s) { return typeof s === 'string' && s.length <= 80 && noticePattern.test(s); }
function download(id, seq) {
  return `${ORIGIN}/query.do?pid=desertion_shelter&cmd=fileDownload&f_id=${id}&f_seq=${seq}`;
}
// 공식 페이지가 명시한 공개 파일만 사용한다. 세션이나 임의 쿼리는 저장·프록시하지 않는다.
function canonicalPhoto(raw) {
  if (typeof raw !== 'string' || raw.length > 2048) return '';
  raw = raw.trim();
  if (!raw || /[\x00-\x20<>"'\\#]|\.\.|%2e|%5c/i.test(raw)) return '';
  try {
    const u = new URL(raw, ORIGIN+'/');
    if (!['http:','https:'].includes(u.protocol) || u.username || u.password || u.port) return '';
    let p = u.pathname;
    if (u.hostname === 'openapi.animal.go.kr' && p.startsWith(apiPrefix+'/files/shelter/')) p = p.slice(apiPrefix.length);
    else if (u.hostname !== 'www.animal.go.kr' && u.hostname !== 'animal.go.kr') return '';
    if (!u.search && file.test(p)) return ORIGIN+p;
    const q = u.searchParams;
    if (viewer.test(p) && q.size === 1 && q.has('f')) {
      const path = q.get('f'); // 한 번 해석한 경로만 검사한다. 중첩 URL·다른 쿼리는 경로가 아니다.
      return file.test(path) ? ORIGIN+path : '';
    }
    const id=q.get('f_id'), seq=q.get('f_seq');
    if (/^\/query\.do(?:;jsessionid=[\w.-]{1,256})?$/i.test(p) && q.size===4 &&
        q.get('pid')==='desertion_shelter' && q.get('cmd')==='fileDownload' && /^\d{5,24}$/.test(id) && /^\d{1,3}$/.test(seq)) return download(id,seq);
  } catch (_) { /* 공식 사진 주소가 아니다. */ }
  return '';
}

// 3MB로 제한된 HTML에서 실제 요소/속성만 읽는다. 스크립트 문자열·주석 속 파일명은 사진이 아니다.
function walk(root, visit) {
  const stack = [root];
  while (stack.length) {
    const n = stack.pop();
    if (n.tagName && (['script','style','template','noscript'].includes(n.tagName) || n.namespaceURI !== 'http://www.w3.org/1999/xhtml')) continue;
    visit(n);
    const children = n.childNodes || [];
    for (let i=children.length-1; i>=0; --i) stack.push(children[i]);
  }
}
const attr = (n,k) => n?.attrs?.find(a=>a.name===k)?.value || '';
const hasClass = (n,k) => attr(n,'class').split(/\s+/).includes(k);
function ancestor(n,test) { for (let p=n.parentNode; p; p=p.parentNode) if (test(p)) return p; return null; }
function photoLabel(text) {
  const label=text.trim().replace(/\s+/g,' ');
  if (!label.startsWith('공고번호')) return null;
  const m = /^공고번호\s*[-:]\s*(\S+)(?:\s+(.+))?$/.exec(label);
  if (!m || !validNotice(m[1])) throw Error('invalid notice label');
  const role = (m[2] || '').replace(/\s/g,'');
  return {notice:m[1], role, slot:role === '전신-전면' ? 'popfile1' : role === '얼굴-근접' ? 'popfile2' : null};
}
function imageUrls(img, link) {
  return ['src','data-src','data-original','data-lazy'].map(k=>canonicalPhoto(attr(img,k))).concat(canonicalPhoto(attr(link,'href'))).filter(Boolean);
}
function linkedDownload(el) {
  for (const s of [attr(el,'onclick'),attr(el,'href')]) {
    const m = /^(?:javascript:\s*)?(?:return\s+)?fn_fileDownload\s*\(\s*['"]?(\d{5,24})['"]?\s*,\s*['"]?(\d{1,3})['"]?\s*[,)]/i.exec(s.trim());
    if (m) return download(m[1],m[2]);
  }
  return '';
}
function readNoticePhotos(html, expectedNotice) {
  const doc=parse(html), galleries=[];
  walk(doc,n=>{
    if (n.tagName==='ul' && hasClass(n,'thum-list') && ancestor(n,p=>hasClass(p,'animals-detail'))) galleries.push(n);
  });
  if (galleries.length > 1) throw Error('ambiguous notice gallery');
  const images=new Set(), slots={};
  const add=url=>{ if (url && images.size<16) images.add(url); };
  if (galleries.length) {
    if (!validNotice(expectedNotice)) throw Error('unverified notice');
    let matched=false;
    walk(galleries[0],n=>{
      if (n.tagName!=='img') return;
      const link=ancestor(n,p=>p.tagName==='a');
      const labels=[attr(n,'alt'),attr(link,'title')].map(photoLabel).filter(Boolean);
      // 요청한 공고번호 전체와 사진의 용도가 맞아야 한다. 첫 번째 <img>라는 이유로 대표로 올리지 않는다.
      const roles=new Set(labels.map(l=>l.role).filter(Boolean));
      if (labels.some(l=>l.notice!==expectedNotice) || roles.size>1) throw Error('notice photo mismatch');
      const urls=imageUrls(n,link), url=urls[0], slot=labels.find(l=>l.slot)?.slot;
      if (!labels.length) { add(url); return; } // 같은 갤러리의 무표기 사진은 추가 사진으로만
      if (!url || (slot && urls.some(u=>u!==url))) throw Error('unverified notice photo');
      if (slot && slots[slot] && slots[slot]!==url) throw Error('ambiguous notice slot');
      if (slot) slots[slot]=url;
      matched=true;add(url);
    });
    if (!matched) throw Error('unverified notice gallery');
    // 공고 영역의 명시적 첨부 다운로드도 보존한다. 파일 번호와 순번을 다른 요소에서 조합하지 않는다.
    walk(ancestor(galleries[0],n=>hasClass(n,'animals-detail')),n=>{
      if (['a','button','img'].includes(n.tagName)) add(linkedDownload(n));
      if (n.tagName==='a') {
        const url=canonicalPhoto(attr(n,'href')); if (url.startsWith(ORIGIN+'/query.do?')) add(url);
      }
    });
    // 사진이 여러 장이어도 확인한 두 자리가 개수 제한 때문에 빠지지 않게 한다.
    return {noticeNo:expectedNotice, slots, images:[...new Set([...SLOTS.map(k=>slots[k]).filter(Boolean),...images])].slice(0,16)};
  }
  // 예전 양식의 명시적 링크도 보존하되, 확인되지 않은 자리로 승격하지 않는다.
  walk(doc,n=>{
    if (n.tagName==='img') {
      const link=ancestor(n,p=>p.tagName==='a');
      for (const text of [attr(n,'alt'),attr(link,'title')]) {
        const label=photoLabel(text); if (label && label.notice!==expectedNotice) throw Error('other notice');
      }
      add(imageUrls(n,link)[0]);
    }
    if (n.tagName==='a') add(canonicalPhoto(attr(n,'href')));
    if (['a','button','img'].includes(n.tagName)) add(linkedDownload(n));
  });
  if (!images.size) throw Error('no verified photo links');
  return {images:[...images]};
}
module.exports = {readNoticePhotos, canonicalPhoto, validNotice, SLOTS};
