'use strict';
// 케어 날짜는 시각이 아닌 달력상의 하루다. 서버와 두 화면에서 같은 규칙을 사용한다.
(function () {
  const monthDays = [31,28,31,30,31,30,31,31,30,31,30,31];
  function key(value) {
    if (typeof value !== 'string' && !Number.isSafeInteger(value)) return '';
    const text = String(value).trim();
    const parts = /^(\d{4})([-./])(\d{1,2})\2(\d{1,2})$/.exec(text);
    const raw = parts ? parts[1]+parts[3].padStart(2,'0')+parts[4].padStart(2,'0') : text;
    if (!/^\d{8}$/.test(raw)) return '';
    const year = Number(raw.slice(0,4)), month = Number(raw.slice(4,6)), day = Number(raw.slice(6));
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const limit = month === 2 && leap ? 29 : monthDays[month-1];
    return year > 0 && day >= 1 && day <= limit ? raw : '';
  }
  function forInput(value) {
    const d = key(value);
    return d ? `${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6)}` : '';
  }
  function label(value) { return forInput(value).replace(/-/g,'.') || '날짜 미상'; }

  // 같은 케어 날짜일 때만 생성 시각을 비교한다. 기기 시간대에 따라 순서가 달라지지 않는다.
  function createdTime(value) {
    let ms;
    if (value instanceof Date) ms = value.getTime();
    else if (typeof value === 'number') ms = value;
    else if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:?\d\d)$/i.test(value)) ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : -Infinity;
  }
  function compare(a,b) {
    const left = key(a?.date), right = key(b?.date);
    if (left !== right) return left > right ? -1 : 1;
    if (!left) return 0; // 날짜 미상끼리는 원래 순서를 보존한다.
    const x = createdTime(a?.createdAt), y = createdTime(b?.createdAt);
    return x === y ? 0 : x > y ? -1 : 1;
  }
  function ordered(logs) { return Array.isArray(logs) ? [...logs].sort(compare) : []; }
  // 목록 카드마다 전체 이력을 복사·정렬할 필요 없이 같은 기준으로 최신 기록 한 건만 찾는다.
  function latest(logs) {
    let best = null;
    for (const row of logs) if (!best || compare(row,best) < 0) best = row;
    return best && key(best.date) ? best : null;
  }
  const api = Object.freeze({key,forInput,label,compare,ordered,latest});
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.CareLogDate = api;
})();
