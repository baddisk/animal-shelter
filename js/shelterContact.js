'use strict';
// 국가동물보호정보시스템 공식 공고의 '동물보호센터 안내 > 전화번호'. 담당자 번호가 아니다.
// https://www.animal.go.kr/front/awtis/public/publicDtl.do?desertionNo=428357202601189&menuNo=1000000055
// 기관/번호 변경 시 공식 공고를 다시 확인한다. 새 번호가 API에 오면 과거 휴대전화로 덮어쓰지 않는다.
(function () {
  const center = Object.freeze({id:'ganghwa-center', name:'강화군 동물보호센터', org:'인천광역시 강화군', phone:'010-2797-3786'});
  const compact = s => typeof s === 'string' ? s.replace(/\s+/g,'') : '';
  const sameName = s => compact(s) === compact(center.name);
  const sameOrg = s => ['인천광역시강화군','강화군'].includes(compact(s));

  // 전화 이외의 텍스트에서 숫자를 긁어모으지 않는다. 표시값과 tel:은 검증한 숫자로만 재구성한다.
  function format(value) {
    if (typeof value !== 'string' || value.length > 40) return '';
    const s = value.trim();
    if (!/^(?:\+82[- .]?)?[\d() .-]+$/.test(s)) return '';
    const digits = s.replace(/[() .-]/g,'').replace(/^\+82/,'0');
    const m = /^(02|03[1-3]|04[1-4]|05[1-5]|06[1-4])(\d{3,4})(\d{4})$/.exec(digits) || /^(010)(\d{4})(\d{4})$/.exec(digits);
    return m ? m.slice(1).join('-') : '';
  }
  function canUseDirectory(value) {
    if (value == null) return true;
    if (typeof value !== 'string') return false;
    const s = value.trim();
    if (!s || /^(?:-|없음|미제공|미등록|정보\s*없음)$/.test(s)) return true;
    if (s.length > 32) return false;
    const mask=s.replace(/[() .-]/g,'');
    if (/^[*xX]+$/.test(mask)) return true;
    // 일부만 가려진 다른 번호라면 오래된 연락처를 안내하지 않는다.
    const digits=center.phone.replace(/-/g,'');
    return mask.length===digits.length && /[*xX]/.test(mask) &&
      [...mask].every((ch,i)=>ch===digits[i] || '*xX'.includes(ch));
  }
  // 원본 API에서 careTel만 사용한다. 타 기관, 임의 휴대전화, officetel·담당자·제보자 필드는 대체 번호로 쓰지 않는다.
  function fromApi(row) {
    const phone = format(row?.careTel);
    if (phone && !phone.startsWith('010-')) return {careTel:phone};
    if (sameName(row?.careNm) && sameOrg(row?.orgNm) && (phone === center.phone || canUseDirectory(row.careTel))) {
      return {careTel:center.phone, shelterContactId:center.id};
    }
    return {};
  }
  // 전화번호는 개체별 디스크/기기 캐시에 쓰지 않는다. 확인된 공공기관 식별자 하나만 복원할 수 있다.
  function registered(row) {
    return row?.shelterContactId === center.id && (!row.careNm || sameName(row.careNm)) &&
      (!row.orgNm || sameOrg(row.orgNm)) && (!row.careTel || format(row.careTel) === center.phone) ? center : null;
  }
  function dial(row) {
    const phone = format(row?.careTel);
    const label = phone && !phone.startsWith('010-') ? phone : registered(row)?.phone;
    return label ? {label, href:'tel:+82'+label.replace(/-/g,'').slice(1)} : null;
  }
  const api = Object.freeze({fromApi,registered,dial});
  if (typeof module === 'object' && module.exports) module.exports=api;
  else window.CarelinkShelterContact=api;
})();
