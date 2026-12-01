'use strict';
// 네 상태의 표시 순서·이름·저장값은 여기에서만 정의한다. none은 UI 키이며 API에는 null을 보낸다.
const CUSTOM_STATUS = Object.freeze({
  none:      Object.freeze({value:null,        label:'보호중',     cls:'badge-protect',   color:'#10B981'}),
  foster:    Object.freeze({value:'foster',    label:'임시보호중', cls:'badge-foster',    color:'#8B5CF6'}),
  adopting:  Object.freeze({value:'adopting',  label:'입양상담중', cls:'badge-adopting',  color:'#EC4899'}),
  confirmed: Object.freeze({value:'confirmed', label:'입양확정',   cls:'badge-confirmed', color:'#1D4ED8'})
});
// 표시 전용. 저장할 때는 유효한 UI 키인지 먼저 확인하며, 잘못된 입력을 null로 바꾸지 않는다.
function careStatusKey(value) {
  return typeof value === 'string' && Object.hasOwn(CUSTOM_STATUS, value) ? value : 'none';
}
