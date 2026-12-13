import { normalizeSpan, isGiven, text } from './engine/engine.mjs';

// 정본의 각주·따옴표가 지문과 달라도 학생이 누르는 문장의 원래 위치를 유지한다.
const clean = value => normalizeSpan(value).replace(/[“”‘’"'*]/g, '');

export function makeLocator(passage) {
  const map = [];
  let compact = '';
  for (let i = 0; i < passage.length; i++) {
    const c = clean(passage[i]);
    if (c) { compact += c; map.push(i); }
  }
  return (value, near = 0) => {
    const target = clean(value);
    if (!target) return null;
    let best = -1;
    for (let k = compact.indexOf(target); k >= 0; k = compact.indexOf(target, k + 1)) {
      if (best < 0 || Math.abs(map[k]-near) < Math.abs(map[best]-near)) best = k;
    }
    return best < 0 ? null : { start: map[best], end: map[best + target.length - 1] + 1 };
  };
}

// 근거가 항상 가운데로 오지 않도록 지문을 5문장씩 나눈다. 마지막 구간도 가능한 한 5문장이다.
export function searchHints(bundle, index, sentences, locate) {
  const hints = [];
  for (const a of bundle.annotations) {
    if (isGiven(bundle, a.id)) continue;
    const span = locate(text(bundle, a.id + '#span', index));
    if (!span) continue;
    const i = sentences.findIndex(s => s.end > span.start);
    const last = sentences.findLastIndex(s => s.start < span.end);
    if (i < 0 || last < i) continue;
    const from = Math.max(0, Math.min(i - i%5, sentences.length - 5));
    const to = Math.min(sentences.length - 1, Math.max(from + 4, last));
    const clue = locate(text(bundle, a.id + '#hint2', index), span.start);
    hints.push({ id: a.id, span, clue, from, to, start: sentences[from].start, end: sentences[to].end });
  }
  return hints.sort((a,b) => a.span.start - b.span.start);
}
