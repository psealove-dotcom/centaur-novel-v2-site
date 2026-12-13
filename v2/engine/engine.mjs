// 학습 엔진 (W3, 2026-11-16 A1~A5 반영) — 상태와 판정. 화면과 무관한 순수 함수 모음이다.
//
// 원칙(docs/reference/LEARNING_MODEL.md 2절, docs/AI_BOUNDARY.md)
// - 엔진은 학습 문장을 만들지 않는다. 판정 결과로 식별자만 돌려준다.
//   문장은 text(bundle, id)로 문항 묶음(승인 데이터)에서 꺼낸다.
// - 입력 판정은 3상태다: approved(승인 값과 일치) / misjudgment(사전 등록 오판과 일치) / review(검토 필요).
//   등록되지 않은 입력을 틀렸다고 판정하지 않는다.
// - 근거 구절을 찾기 전에는 도구 후보도 조건 선택지도 열지 않는다(선택지 추측 방지, 3-8).
// - 핵심어 입력은 match.mjs 의 규칙 매칭(W4-1)을 쓴다. 공백·부호·끝 조사 하나만 정규화하고 전체 일치만 인정한다.
//   맞는 것이 없으면 검토 필요로 저장하고, 오판이 등록된 조건이면 후보 식별자 2~3개를 돌려준다.
// - 주석 하나 = 공유 본체(문항 파일 사이에 같음) + 이 문항의 덧붙임(overlays, A1). 도구를 하나 맞히면
//   그 주석의 모든 도구 조건(해당 없음 제외)이 열린다(복수 도구, S04).
// - 종합(syntheses, A2): 묶인 주석이 모두 완성되면 열리고, 3상태로 판정한다. 선지 구간에 이을 수 있다.
// - 지문 구절 연결(passage_span, A3)은 학생이 구축하지 않는다. 풀이 뒤 참조 근거로만 돌려준다.
// - 주어진 주석(덧붙임 given, B6): 발문 범위 밖 주석. 학생이 찾거나 채우지 않고 처음부터 완성된 것으로 본다.
//   핵심 주석이 열려 있고 선지 연결·종합에 쓸 수 있다.
//
// 상태는 JSON으로 직렬화할 수 있는 평범한 객체다. 함수는 상태를 바꾸고 결과를 돌려준다.

import { candidates as matchCandidates, matchKeyword } from './match.mjs';

export const ENGINE_VERSION = 'engine/1';
const TBD = '[TBD]';
const PHASES = ['found', 'tool', 'complete'];
const live = (v) => v && v.label !== TBD;

// ── 문자열 ───────────────────────────────────────────────

/** 구절 대조용 정규화. 공백을 모두 지운다(정본 레이어의 대조 규칙과 같다). */
export function normalizeSpan(s) {
  return String(s ?? '').normalize('NFC').replace(/[ㆍ․]/g, '·').replace(/\s+/g, '');
}

/** 핵심어 입력의 단순 일치용. 앞뒤 공백과 연속 공백만 정리한다. */
export function normalizeKeyword(s) {
  return String(s ?? '').normalize('NFC').trim().replace(/\s+/g, ' ');
}

// ── 지문 문장 ────────────────────────────────────────────

/** 화면 지문의 문장 단위(학생이 누르는 단위). 마침표·물음표·느낌표(뒤의 닫는 따옴표 포함), 닫는 따옴표, 줄바꿈에서 자른다. 전역 위치를 돌려준다. */
export function splitSentences(text) {
  const out = [];
  let start = 0;
  const push = (end) => {
    let s = start;
    let e = end;
    while (s < e && /\s/.test(text[s])) s++;
    while (e > s && /\s/.test(text[e - 1])) e--;
    if (e > s) out.push({ start: s, end: e });
    start = end;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n') { push(i); start = i + 1; continue; }
    if ('.?!'.includes(ch)) {
      // O.L.과 같은 연속된 영문 이니셜의 안쪽 마침표는 문장 경계가 아니다.
      if (ch === '.' && /[A-Z]/.test(text[i - 1] ?? '') && /^[A-Z]\./.test(text.slice(i + 1, i + 3))) continue;
      let j = i + 1;
      while (j < text.length && '.?!'.includes(text[j])) j++;
      while (j < text.length && text[j] === '”') j++;
      push(j);
      i = j - 1;
      continue;
    }
    // 닫는 따옴표 뒤: 따옴표 바로 뒤에 조사가 붙는 경우("…”라고")는 자르지 않는다
    if (ch === '”' && (i + 1 >= text.length || /\s/.test(text[i + 1]))) push(i + 1);
  }
  push(text.length);
  return out;
}

// ── 묶음 보기 ────────────────────────────────────────────

/**
 * 주석 하나의 이 문항 보기: 공유 본체 + 덧붙임.
 * @returns {{a: object, overlay: object|null, tools: string[], conds: object[], sharedReq: string[], overlayReq: string[]}}
 */
export function viewOf(bundle, annotationId) {
  const a = bundle.annotations.find((x) => x.id === annotationId);
  if (!a) return null;
  const overlay = (bundle.overlays ?? []).find((o) => o.annotation === annotationId) ?? null;
  const tools = [a.tools.primary, ...a.tools.secondary, ...(overlay?.tools ?? [])];
  const conds = [...a.conditions, ...(overlay?.conditions ?? [])];
  return { a, overlay, tools, conds, sharedReq: a.core_note.requires, overlayReq: overlay?.requires ?? [] };
}

const condKey = (c) => `${c.tool}.${c.key}`;

/** 이 문항에서 주어진 주석인가(B6). 상태가 아니라 묶음에서 정해진다 */
export const isGiven = (bundle, annotationId) => (bundle.overlays ?? []).some((o) => o.annotation === annotationId && o.given === true);

/** 이 문항의 주어진 주석 id 목록(묶음 순서) */
export function givenAnnotations(bundle) {
  return bundle.annotations.map((a) => a.id).filter((id) => isGiven(bundle, id));
}

/** requires 항목(key 또는 도구.key)을 조건으로 푼다. 정해지지 않으면 null */
function resolveReq(r, conds) {
  const [t, k] = r.includes('.') ? r.split('.') : [null, r];
  const hits = conds.filter((c) => c.key === k && (t === null || c.tool === t));
  return hits.length === 1 ? hits[0] : null;
}

// ── 묶음 색인 ────────────────────────────────────────────

/**
 * 문항 묶음에서 식별자 → 항목 색인을 만든다. 화면은 이 색인으로만 문장을 꺼낸다.
 * @param {object} bundle question-bundle/0
 */
export function indexBundle(bundle) {
  const byId = new Map();
  const addValues = (conds, owner) => {
    for (const c of conds) {
      for (const v of c.approved) byId.set(v.id, { kind: 'approved', item: v, owner, tool: c.tool, key: c.key });
      for (const m of c.misjudgments) byId.set(m.id, { kind: 'misjudgment', item: m, owner, tool: c.tool, key: c.key });
    }
  };
  for (const a of bundle.annotations) {
    byId.set(a.id, { kind: 'annotation', item: a, overlay: (bundle.overlays ?? []).find((o) => o.annotation === a.id) ?? null });
    addValues(a.conditions, a.id);
  }
  for (const o of bundle.overlays ?? []) addValues(o.conditions ?? [], o.annotation);
  for (const s of bundle.syntheses ?? []) {
    byId.set(s.id, { kind: 'synthesis', item: s });
    addValues([{ tool: null, key: null, approved: s.approved, misjudgments: s.misjudgments }], s.id);
  }
  for (const c of bundle.choices) {
    byId.set(c.id, { kind: 'choice', item: c });
    for (const s of c.segments) byId.set(s.id, { kind: 'segment', item: s, choice: c.id });
  }
  return byId;
}

/**
 * 식별자가 가리키는 학습 문장. 화면에 나가는 학습 문장은 모두 이 함수를 거친다.
 * - 조건 값: label  - 핵심 주석: `<주석 id>#core`  - 이 문항의 덧붙임 문장: `<주석 id>#qnote`
 * - 오판의 반박 구절: `<오판 id>#rebuttal`  - 힌트: `<주석 id>#hint1`, `#hint2`  - 주석 구절: `<주석 id>#span`
 * - 종합: `<종합 id>#prompt`, `#note`  - 선지: text  - 구간: text
 * - 발문: `<작품>.q<번호>#stem` (stemId(bundle))  - 〈보기〉: `<작품>.q<번호>#bogi` (bogiId(bundle))
 * - 지문 구절 근거: `<작품>.q<번호>#passage<n>` (연결표의 n번째 항목)
 * 값이 [TBD]면 null을 돌려준다(검수 전 값은 화면에 내지 않는다).
 */
export function text(bundle, id, index = indexBundle(bundle)) {
  const [base, part] = String(id).split('#');
  const qid = `${bundle.work}.q${bundle.question.number}`;
  if (part === 'stem' || part === 'bogi') {
    const s = base === qid ? bundle.question[part] : null;
    return s === TBD || s == null ? null : s;
  }
  if (part?.startsWith('passage') && base === qid) {
    const l = bundle.links[Number(part.slice(7))];
    return l?.passage_span?.span ?? null;
  }
  const hit = index.get(base);
  if (!hit) return null;
  let out = null;
  if (hit.kind === 'annotation') {
    const a = hit.item;
    if (part === 'core') out = a.core_note.text;
    else if (part === 'qnote') out = hit.overlay?.note?.text ?? null;
    else if (part === 'span') out = a.span;
    // 이 문항의 덧붙임에 힌트가 있으면 본체 힌트 대신 쓴다(A10)
    else if (part === 'hint1') out = hit.overlay?.hints?.find((h) => h.level === 1)?.text ?? a.hints[0].text;
    else if (part === 'hint2') out = hit.overlay?.hints?.find((h) => h.level === 2)?.span ?? a.hints[1].span;
  } else if (hit.kind === 'synthesis') {
    if (part === 'prompt') out = hit.item.prompt;
    else if (part === 'note') out = hit.item.note?.text ?? null;
  } else if (hit.kind === 'approved') out = part ? null : hit.item.label;
  else if (hit.kind === 'misjudgment') out = part === 'rebuttal' ? hit.item.rebuttal_span : part ? null : hit.item.label;
  else if (hit.kind === 'choice' || hit.kind === 'segment') out = part ? null : hit.item.text;
  return out === TBD || out == null ? null : out;
}

/** 발문의 식별자 */
export const stemId = (bundle) => `${bundle.work}.q${bundle.question.number}#stem`;

/** 〈보기〉의 식별자. 〈보기〉가 없는 문항이면 text()가 null 이다 */
export const bogiId = (bundle) => `${bundle.work}.q${bundle.question.number}#bogi`;

/** 묶음 안의 모든 학습 문장 집합. "화면의 학습 문장은 승인 데이터에서 온다"를 시험할 때 쓴다. */
export function learningStrings(bundle) {
  const set = new Set();
  const add = (s) => { if (typeof s === 'string' && s !== TBD) set.add(s); };
  const addConds = (conds) => conds.forEach((c) => {
    c.approved.forEach((v) => add(v.label));
    c.misjudgments.forEach((m) => { add(m.label); add(m.rebuttal_span); });
  });
  for (const a of bundle.annotations) {
    add(a.span); add(a.core_note.text); add(a.hints[0].text); add(a.hints[1].span);
    addConds(a.conditions);
  }
  for (const o of bundle.overlays ?? []) { addConds(o.conditions ?? []); add(o.note?.text); (o.hints ?? []).forEach((h) => add(h.text ?? h.span)); }
  for (const s of bundle.syntheses ?? []) { add(s.prompt); add(s.note?.text); addConds([s]); }
  for (const l of bundle.links) add(l.passage_span?.span);
  for (const c of bundle.choices) { add(c.text); c.segments.forEach((s) => add(s.text)); }
  add(bundle.question.stem);
  add(bundle.question.bogi);
  return set;
}

// ── 세션 ─────────────────────────────────────────────────

/**
 * @param {object} bundle 문항 묶음(앱에서는 content/approved 의 것)
 * @param {object} toolConditions content/tools/tool-conditions.json
 * @param {{support?: 1|2|3, mode?: 'exam'}} opts 지원 수준(3-4), 모드(3-3. W3은 수능 실전 모드만)
 */
export function createSession(bundle, toolConditions, opts = {}) {
  return {
    engine: ENGINE_VERSION,
    work: bundle.work,
    question: bundle.question.number,
    mode: opts.mode ?? 'exam',
    support: opts.support ?? 1,
    annotations: {}, // id → { phase, tool, conditions: {'도구.key': {status, valueId?, input?, candidates?}}, help }
    syntheses: {}, // id → { status, valueId?, input?, candidates? }
    links: [], // { annotation | synthesis, segment }
    choices: {}, // choice number → { verdict, confidence }
    submitted: null, // { choice, correct }
    events: [], // 기록(3-5): { t, type, ... }
  };
}

function log(state, type, data) {
  state.events.push({ t: state.events.length + 1, type, ...data });
}

function annState(state, id) {
  if (!state.annotations[id]) state.annotations[id] = { phase: null, tool: null, conditions: {}, help: 0 };
  return state.annotations[id];
}

const reached = (s, phase) => Boolean(s && s.phase && PHASES.indexOf(s.phase) >= PHASES.indexOf(phase));

// ── 1 발굴 ───────────────────────────────────────────────

/**
 * 학생이 고른 문장·절과 겹치는 참조 주석을 찾는다(3-1 '발굴': 참조 주석의 구절과 겹치는지).
 * 겹침: 선택 안에 주석 구절이 다 들어 있거나, 주석 구절 안에 선택이 들어 있고 선택이 4자 이상.
 * 한 선택에 주석이 여럿이면 아직 찾지 않은 주석을 먼저 돌려주고, matches 에 모두 담는다.
 * @returns {{status: 'found', annotation: string, already: boolean, matches: string[]} | {status: 'not_found'}}
 */
export function selectSpan(state, bundle, selection, preferred = null) {
  // 따옴표는 비교에서 뺀다. 화면 문장은 물음표 등에서 잘려 여는·닫는 따옴표가 한쪽에만 붙는다
  // (W6-1 결함 D1: 27번 a26 "왜? 나를 본 적이라도?"를 어느 문장으로도 찾을 수 없었다)
  // 정본의 각주 표시(*)도 뺀다. 주석 구절은 정본대로 "엠피*헌테"인데 화면 지문에는 *가 없다(2026-12-12 C-4)
  const bare = (s) => normalizeSpan(s).replace(/[“”‘’"'*]/g, '');
  const sel = bare(selection);
  // 주어진 주석은 찾는 대상이 아니다(B6)
  const matches = bundle.annotations.filter((a) => !isGiven(bundle, a.id)).filter((a) => {
    const sp = bare(a.span);
    if (sel.includes(sp) || (sel.length >= 4 && sp.includes(sel))) return true;
    // 두 문장에 걸친 인용은 첫 문장 앞이나 끝 문장 뒤가 생략될 수 있다.
    // 인용 내부의 실제 문장 경계에서만 비교하고 짧은 조각은 받지 않는다.
    const clauses = sp.split(/(?<=[.?!])/);
    if (clauses.length < 2) return false;
    const first = clauses[0], last = clauses.at(-1);
    return (first.length >= 4 && sel.endsWith(first)) ||
      (last.length >= 4 && sel.replace(/[.?!]+$/, '') === last);
  });
  // 한 문장에 근거가 여러 개면 요청한 질문과 일치하는 미발견 주석을 먼저 연다.
  const fresh = matches.filter((a) => !reached(state.annotations[a.id], 'found'));
  const hit = fresh.find(a => a.id === preferred) ?? fresh[0] ?? matches[0];
  if (!hit) {
    log(state, 'find', { ok: false, selection: String(selection) });
    return { status: 'not_found' };
  }
  const s = annState(state, hit.id);
  const already = reached(s, 'found');
  if (!already) s.phase = 'found';
  log(state, 'find', { ok: true, annotation: hit.id, already });
  return { status: 'found', annotation: hit.id, already, matches: matches.map((m) => m.id) };
}

// ── 2 선택 ───────────────────────────────────────────────

/**
 * 도구 후보. 세트(묶음)에 나오는 도구로 한정한다(3-1 '선택'). 구절을 찾기 전에는 비어 있다.
 * 지원 수준 3에서는 후보를 주지 않는다(3-4). 이때 화면은 15종 전체에서 고르게 한다.
 */
export function toolCandidates(state, bundle, annotationId) {
  if (!reached(state.annotations[annotationId], 'found')) return [];
  if (state.support >= 3) return [];
  const set = new Set();
  bundle.annotations.forEach((a) => viewOf(bundle, a.id).tools.forEach((t) => set.add(t)));
  return [...set].sort();
}

/** @returns {{ok: boolean}} 이 문항에서 그 주석의 도구(본체 + 덧붙임) 중 하나면 ok(복수 태그 허용) */
export function chooseTool(state, bundle, annotationId, toolNo) {
  if (isGiven(bundle, annotationId)) return { ok: false, blocked: 'given' };
  const s = state.annotations[annotationId];
  if (!reached(s, 'found')) return { ok: false, blocked: 'find_first' };
  const ok = viewOf(bundle, annotationId).tools.includes(toolNo);
  log(state, 'tool', { annotation: annotationId, tool: toolNo, ok });
  if (ok) {
    s.tool = toolNo;
    if (!reached(s, 'tool')) s.phase = 'tool';
  }
  return { ok };
}

// ── 3 완성 ───────────────────────────────────────────────

/**
 * 지금 채워야 할 조건들. 도구를 맞힌 뒤에만 열린다. 그 주석의 모든 도구의 조건이며, 해당 없음은 뺀다.
 * required: 핵심 주석이나 덧붙임 문장이 요구하는 조건인지
 */
export function conditionsFor(state, bundle, toolConditions, annotationId) {
  const s = state.annotations[annotationId];
  if (!reached(s, 'tool')) return [];
  const v = viewOf(bundle, annotationId);
  const required = new Set(requiredConds(v).map(condKey));
  return v.conds
    .filter((c) => !c.not_applicable)
    .map((c) => {
      const def = toolConditions.tools.find((t) => t.no === c.tool)?.conditions.find((d) => d.key === c.key);
      return {
        tool: c.tool, key: c.key, label: def?.label ?? c.key, prompt: def?.prompt, input: def?.input ?? ['tap'], value_kind: def?.value_kind ?? 'free',
        required: required.has(condKey(c)), status: s.conditions[condKey(c)]?.status ?? null,
      };
    });
}

function findCond(v, key, tool) {
  const hits = v.conds.filter((c) => c.key === key && (tool == null || c.tool === tool) && !c.not_applicable);
  return hits.length === 1 ? hits[0] : null;
}

/**
 * 탭 선택지: 승인 값과 사전 등록 오판의 식별자를 섞어 돌려준다(3-8: 선택지에 오판을 포함).
 * 섞는 순서는 식별자에서 정해지는 결정론적 순서다(같은 화면이 매번 같게 보인다). [TBD] 값은 내지 않는다.
 */
export function conditionOptions(state, bundle, annotationId, key, tool) {
  const s = state.annotations[annotationId];
  if (!reached(s, 'tool')) return [];
  const c = findCond(viewOf(bundle, annotationId), key, tool);
  return c ? shuffled([...c.approved, ...c.misjudgments]) : [];
}

/**
 * 순서 배열 항목(입력 방식 order, 예: 도구 12의 두 줄 타임라인). 승인 값 가운데 order 가 있는 것을
 * 결정론적으로 섞어 돌려준다. 정답 순서는 알려 주지 않는다. 학생이 줄 세운 식별자 배열을 answerCondition 의 {order}로 낸다.
 */
export function orderItems(state, bundle, annotationId, key, tool) {
  const s = state.annotations[annotationId];
  if (!reached(s, 'tool')) return [];
  const c = findCond(viewOf(bundle, annotationId), key, tool);
  if (!c) return [];
  const items = shuffled(c.approved.filter((v) => v.order != null));
  // 섞은 결과가 우연히 정답 순서와 같으면 한 칸 돌린다(그대로 누르기만 해서 맞는 일이 없게)
  const answer = c.approved.filter((v) => v.order != null && live(v)).sort((x, y) => x.order - y.order).map((v) => v.id);
  if (items.length > 1 && items.every((id, i) => id === answer[i])) items.push(items.shift());
  return items;
}

function shuffled(values) {
  return values.filter(live).map((v) => v.id).sort((x, y) => hash(x) - hash(y) || (x < y ? -1 : 1));
}

function hash(s) {
  let h = 2166136261;
  for (const ch of s) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h;
}

/** 값 묶음(승인·오판)에 대한 3상태 판정. 조건과 종합이 함께 쓴다 */
function judgeInput(c, input) {
  if (input.valueId) {
    const ap = c.approved.find((v) => v.id === input.valueId && live(v));
    const mj = c.misjudgments.find((m) => m.id === input.valueId && live(m));
    return ap ? { status: 'approved', valueId: ap.id } : mj ? { status: 'misjudgment', valueId: mj.id, rebuttal: `${mj.id}#rebuttal`, trap: mj.trap } : { status: 'review' };
  }
  if (input.order) {
    const expected = c.approved.filter(live).filter((v) => v.order != null).sort((x, y) => x.order - y.order).map((v) => v.id);
    const ok = expected.length > 0 && expected.length === input.order.length && expected.every((id, i) => id === input.order[i]);
    return ok ? { status: 'approved', valueId: expected[expected.length - 1] } : { status: 'review' };
  }
  // 승인 값과 오판에 동시에 맞거나 여럿에 맞으면 확정하지 않는다(AI_BOUNDARY 3절, match.mjs)
  const m = matchKeyword(c, input.keyword);
  if (m.status === 'approved') return { status: 'approved', valueId: m.valueId };
  if (m.status === 'misjudgment') {
    const mj = c.misjudgments.find((x) => x.id === m.valueId);
    return { status: 'misjudgment', valueId: mj.id, rebuttal: `${mj.id}#rebuttal`, trap: mj.trap };
  }
  return { status: 'review', candidates: matchCandidates(c) };
}

function record(prev, result, input) {
  // 한 번 충족한 것은 뒤의 입력으로 되돌리지 않는다
  if (prev && prev.status === 'approved') return prev;
  return { status: result.status, ...(result.valueId ? { valueId: result.valueId } : {}), ...(input.keyword != null ? { input: String(input.keyword) } : {}), ...(input.order ? { order: [...input.order] } : {}), ...(result.candidates?.length ? { candidates: result.candidates } : {}) };
}

/**
 * 조건 하나에 답한다. 같은 key가 두 도구에 있으면 input.tool 로 정한다.
 * @param {{valueId?: string, keyword?: string, order?: string[], tool?: string, via?: string}} input
 * @returns {{status: 'approved'|'misjudgment'|'review'|'blocked', valueId?: string, rebuttal?: string, trap?: number|string, candidates?: string[]}}
 */
export function answerCondition(state, bundle, annotationId, key, input) {
  const s = state.annotations[annotationId];
  if (!reached(s, 'tool')) return { status: 'blocked', blocked: 'tool_first' };
  const c = findCond(viewOf(bundle, annotationId), key, input.tool);
  if (!c) return { status: 'blocked', blocked: 'no_condition' };
  const result = judgeInput(c, input);
  s.conditions[condKey(c)] = record(s.conditions[condKey(c)], result, input);
  // via: 'candidate' — 핵심어가 맞지 않아 보여 준 후보에서 고른 것. 기록에서 구분한다(G1 검토 C3)
  log(state, 'condition', { annotation: annotationId, tool: c.tool, key, status: result.status, valueId: result.valueId ?? null, ...(input.via ? { via: input.via } : {}), ...(result.status === 'review' && input.keyword != null ? { input: String(input.keyword) } : {}), ...(input.order ? { order: [...input.order] } : {}), ...(result.trap != null ? { trap: result.trap } : {}) });
  if (isComplete(state, bundle, annotationId)) s.phase = 'complete';
  return result;
}

/** 완성에 필요한 조건: 핵심 주석의 requires(비면 본체의 모든 조건) + 덧붙임 requires */
function requiredConds(v) {
  const shared = v.sharedReq.length
    ? v.sharedReq.map((r) => resolveReq(r, v.a.conditions))
    : v.a.conditions.filter((c) => !c.not_applicable);
  const extra = v.overlayReq.map((r) => resolveReq(r, v.conds));
  return [...shared, ...extra];
}

const satisfied = (s, conds) => conds.length > 0 && conds.every((c) => c && s.conditions[condKey(c)]?.status === 'approved');

/** 주석 완성: 핵심 주석과 덧붙임 문장이 요구하는 조건이 모두 승인 값과 일치 */
export function isComplete(state, bundle, annotationId) {
  if (isGiven(bundle, annotationId)) return true;
  const s = state.annotations[annotationId];
  if (!reached(s, 'tool')) return false;
  return satisfied(s, requiredConds(viewOf(bundle, annotationId)));
}

/** 핵심 주석 식별자. 핵심 주석이 요구하는 조건이 충족되면 열린다 */
export function coreNote(state, bundle, annotationId) {
  if (isGiven(bundle, annotationId)) return `${annotationId}#core`;
  const s = state.annotations[annotationId];
  if (!reached(s, 'tool')) return null;
  const v = viewOf(bundle, annotationId);
  const shared = v.sharedReq.length ? v.sharedReq.map((r) => resolveReq(r, v.a.conditions)) : v.a.conditions.filter((c) => !c.not_applicable);
  return satisfied(s, shared) ? `${annotationId}#core` : null;
}

/** 이 문항의 덧붙임 문장 식별자. 덧붙임 requires 가 모두 충족되면 열린다. 없으면 null */
export function overlayNote(state, bundle, annotationId) {
  const s = state.annotations[annotationId];
  const v = viewOf(bundle, annotationId);
  if (v?.overlay?.given) return v.overlay.note ? `${annotationId}#qnote` : null;
  if (!v?.overlay?.note || !reached(s, 'tool')) return null;
  // 덧붙임 문장은 핵심 주석 뒤에만 연다(핵심 주석 없이 덧붙임만 보이지 않게)
  if (!coreNote(state, bundle, annotationId)) return null;
  return satisfied(s, v.overlayReq.map((r) => resolveReq(r, v.conds))) ? `${annotationId}#qnote` : null;
}

// ── 종합(연결 단계, A2) ──────────────────────────────────

/** 이 문항의 종합 목록과 열림 여부. 묶인 주석이 모두 완성되어야 열린다 */
export function synthesesFor(state, bundle) {
  return (bundle.syntheses ?? []).map((x) => ({
    id: x.id,
    annotations: x.annotations,
    open: x.annotations.every((id) => isComplete(state, bundle, id)),
    status: state.syntheses?.[x.id]?.status ?? null,
  }));
}

export function synthesisOptions(state, bundle, synthesisId) {
  const x = (bundle.syntheses ?? []).find((y) => y.id === synthesisId);
  if (!x || !x.annotations.every((id) => isComplete(state, bundle, id))) return [];
  return shuffled([...x.approved, ...x.misjudgments]);
}

/** 종합에 답한다. 3상태 판정은 조건과 같다 */
export function answerSynthesis(state, bundle, synthesisId, input) {
  const x = (bundle.syntheses ?? []).find((y) => y.id === synthesisId);
  if (!x) return { status: 'blocked', blocked: 'no_synthesis' };
  if (!x.annotations.every((id) => isComplete(state, bundle, id))) return { status: 'blocked', blocked: 'complete_annotations_first' };
  const result = judgeInput(x, input);
  state.syntheses ??= {};
  state.syntheses[synthesisId] = record(state.syntheses[synthesisId], result, input);
  log(state, 'synthesis', { synthesis: synthesisId, status: result.status, valueId: result.valueId ?? null, ...(input.via ? { via: input.via } : {}), ...(result.status === 'review' && input.keyword != null ? { input: String(input.keyword) } : {}) });
  return result;
}

export function isSynthesisComplete(state, bundle, synthesisId) {
  return state.syntheses?.[synthesisId]?.status === 'approved';
}

/** 완성된 종합의 문장 식별자 */
export function synthesisNote(state, bundle, synthesisId) {
  return isSynthesisComplete(state, bundle, synthesisId) ? `${synthesisId}#note` : null;
}

// ── 도움(3단계) ──────────────────────────────────────────

/**
 * 다음 단계의 도움을 연다. 1 질문 → 2 구절 표시 → 3 확장 해설(문항 풀이 뒤에만).
 * @returns {{level: number, id?: string, ref?: string} | {level: number, locked: 'after_question'}}
 */
export function nextHint(state, bundle, annotationId) {
  const s = annState(state, annotationId);
  const level = Math.min(s.help + 1, 3);
  if (level === 3 && !state.submitted) {
    log(state, 'help', { annotation: annotationId, level, locked: true });
    return { level, locked: 'after_question' };
  }
  s.help = level;
  log(state, 'help', { annotation: annotationId, level });
  if (level === 1) return { level, id: `${annotationId}#hint1` };
  if (level === 2) return { level, id: `${annotationId}#hint2` };
  return { level, ref: 'extended_note' };
}

// 구절 자체를 보여 주는 2단계와 구분해 주변 문장 표시 요청만 기록한다.
export function recordRangeHelp(state, annotation) {
  if (!state.submitted && state.annotations[annotation]?.help >= 1) log(state, 'range_help', { annotation });
}

// ── 4 적용 ───────────────────────────────────────────────

const isSynthesisId = (bundle, id) => (bundle.syntheses ?? []).some((x) => x.id === id);
const linkSource = (l) => l.annotation ?? l.synthesis;

/**
 * 완성한 주석이나 종합만 선지 구간에 이을 수 있다. 같은 연결을 다시 하면 끊는다(두 번 탭 토글).
 * @param {string} sourceId 주석 id 또는 종합 id
 */
export function toggleLink(state, bundle, sourceId, segmentId) {
  const syn = isSynthesisId(bundle, sourceId);
  if (syn ? !isSynthesisComplete(state, bundle, sourceId) : !isComplete(state, bundle, sourceId)) return { ok: false, blocked: 'complete_first' };
  if (!bundle.choices.some((c) => c.segments.some((s) => s.id === segmentId))) return { ok: false, blocked: 'no_segment' };
  const i = state.links.findIndex((l) => linkSource(l) === sourceId && l.segment === segmentId);
  if (i >= 0) state.links.splice(i, 1);
  else state.links.push({ [syn ? 'synthesis' : 'annotation']: sourceId, segment: segmentId });
  log(state, 'link', { [syn ? 'synthesis' : 'annotation']: sourceId, segment: segmentId, on: i < 0 });
  return { ok: true, on: i < 0 };
}

/** 선지마다 적절/부적절 판정과 확신도(1~3) */
export function judgeChoice(state, bundle, choiceNumber, verdict, confidence) {
  if (!['appropriate', 'inappropriate'].includes(verdict)) throw new Error(`verdict: ${verdict}`);
  if (![1, 2, 3].includes(confidence)) throw new Error(`confidence: ${confidence}`);
  state.choices[choiceNumber] = { verdict, confidence };
  log(state, 'judge', { choice: choiceNumber, verdict, confidence });
}

/**
 * 답을 낸다. 판정·연결 비교 결과를 식별자로 돌려준다.
 * @returns {{correct: boolean, answer: number, choices: object[], links: object}}
 */
export function submit(state, bundle, choiceNumber) {
  const result = evaluate(state, bundle, choiceNumber);
  state.submitted = { choice: choiceNumber, correct: result.correct };
  log(state, 'submit', { choice: choiceNumber, correct: result.correct });
  for (const c of result.choices) if (c.match === false) log(state, 'apply_fail', { choice: c.number });
  return result;
}

/** submit 과 같은 결과를 상태를 바꾸지 않고 계산한다(저장된 결과를 다시 그릴 때) */
export function evaluate(state, bundle, choiceNumber) {
  const answer = bundle.question.answer;
  const correct = choiceNumber === answer;
  const choices = bundle.choices.map((c) => {
    const mine = state.choices[c.number];
    return { number: c.number, expected: c.verdict, mine: mine?.verdict ?? null, confidence: mine?.confidence ?? null, match: mine ? mine.verdict === c.verdict : null };
  });
  // 연결 비교: 참조 연결표(구간을 특정한 것, 주석·종합)와 학생 연결
  const ref = bundle.links.filter((l) => l.segment && linkSource(l)).map((l) => `${linkSource(l)}|${l.segment}`);
  const mine = state.links.map((l) => `${linkSource(l)}|${l.segment}`);
  const qid = `${bundle.work}.q${bundle.question.number}`;
  const links = {
    matched: mine.filter((k) => ref.includes(k)),
    // 연결표에 없는 학생 연결은 틀렸다고 확정하지 않는다. 교사 검토 대상이다(LEARNING_MODEL 2절, G1 검토 A7)
    review: mine.filter((k) => !ref.includes(k)),
    missed: ref.filter((k) => !mine.includes(k)),
    choice_level: bundle.links.filter((l) => !l.segment && linkSource(l)).map((l) => `${linkSource(l)}|${l.choice}`), // 구간 미정 연결은 비교에서 뺀다
    // 지문 구절 근거(A3): 학생이 구축하지 않는다. 풀이 뒤 참조로만 보인다. id는 text()로 꺼낸다
    passage: bundle.links.map((l, i) => (l.passage_span ? { id: `${qid}#passage${i}`, segment: l.segment ?? null, choice: l.choice, relation: l.relation } : null)).filter(Boolean),
  };
  return { correct, answer, choices, links };
}

// ── 독해 지도 ────────────────────────────────────────────

/**
 * 3열: 사실(학생이 찾은 구절) → 해석(완성한 핵심 주석, 덧붙임 문장) → 선지 구간(학생이 이은 것).
 * 학생이 완성한 주석 전체를 보여 준다. 선지별로 거르지 않는다(4절).
 * 종합은 synthesis 필드가 있는 행으로 뒤에 붙는다: 사실 = 묶인 주석들, 해석 = 종합 문장.
 */
export function readingMap(state, bundle) {
  const rows = bundle.annotations
    .filter((a) => isGiven(bundle, a.id) || reached(state.annotations[a.id], 'found'))
    .map((a) => ({
      annotation: a.id,
      ...(isGiven(bundle, a.id) ? { given: true } : {}),
      fact: `${a.id}#span`,
      interpretation: coreNote(state, bundle, a.id),
      extra: overlayNote(state, bundle, a.id),
      segments: state.links.filter((l) => l.annotation === a.id).map((l) => l.segment),
    }));
  for (const x of bundle.syntheses ?? []) {
    if (!state.syntheses?.[x.id]) continue;
    rows.push({
      synthesis: x.id,
      from: x.annotations,
      interpretation: synthesisNote(state, bundle, x.id),
      segments: state.links.filter((l) => l.synthesis === x.id).map((l) => l.segment),
    });
  }
  return rows;
}

// ── 기록(3-5) ────────────────────────────────────────────

/**
 * 도구별 실패 지점(발굴/선택/완성/연결·적용) 횟수. 표시 등급(자료 부족·주의·안정)의 기준은
 * LEARNING_MODEL에 정해져 있지 않아 여기서 정하지 않는다. 원자료만 돌려준다.
 * 2026-11-30 교사 결정(W6-1 교육 검토 상-3)으로 '검토 필요'와 필수 아닌 칸, 근거가 여럿인 구간의 일부 연결을 실패로 세지 않는다.
 * - 선택: 틀린 도구를 고른 횟수(그 주석의 주 도구로 센다)
 * - 완성: 필수 칸에서 사전 등록 오판을 고르거나 쓴 횟수(그 조건의 도구로 센다). '검토 필요'는 정오를 확정하지 않으므로 세지 않는다(LEARNING_MODEL 3-7)
 * - 연결·적용: 종합의 오판, 제출 뒤 판정이 틀린 선지, 참조 근거가 하나도 이어지지 않은 선지 구간. 관련 주석의 주 도구로 센다
 *   (한 구간에 참조 근거가 여럿이면 그중 하나만 이어도 충족이다. 아무것도 잇지 않았으면 그 구간의 근거 도구마다 한 번)
 * - 발굴: 어느 주석을 찾으려 했는지 알 수 없으므로 'unknown'에 모은다
 */
export function failureCounts(state, bundle) {
  const toolOf = new Map(bundle.annotations.map((a) => [a.id, a.tools.primary]));
  const synTools = (id) => [...new Set(((bundle.syntheses ?? []).find((x) => x.id === id)?.annotations ?? []).map((a) => toolOf.get(a)))];
  const sourceTools = (id) => (toolOf.has(id) ? [toolOf.get(id)] : synTools(id));
  const isRequired = (annotationId, tool, key) => {
    const v = viewOf(bundle, annotationId);
    return Boolean(v) && requiredConds(v).some((c) => c && c.tool === tool && c.key === key);
  };
  const out = {};
  const bump = (tool, point) => { const k = tool ?? 'unknown'; out[k] ??= { find: 0, tool: 0, complete: 0, apply: 0 }; out[k][point]++; };
  for (const e of state.events) {
    if (e.type === 'find' && !e.ok) bump('unknown', 'find');
    if (e.type === 'tool' && !e.ok) bump(toolOf.get(e.annotation), 'tool');
    if (e.type === 'condition' && e.status === 'misjudgment' && isRequired(e.annotation, e.tool, e.key)) bump(e.tool, 'complete');
    if (e.type === 'synthesis' && e.status === 'misjudgment') synTools(e.synthesis).forEach((t) => bump(t, 'apply'));
    if (e.type === 'apply_fail') {
      const choiceId = `${bundle.work}.q${bundle.question.number}.c${e.choice}`;
      const tools = [...new Set(bundle.links.filter((l) => l.choice === choiceId && linkSource(l)).flatMap((l) => sourceTools(linkSource(l))))];
      if (tools.length) tools.forEach((t) => bump(t, 'apply')); else bump('unknown', 'apply');
    }
  }
  if (state.submitted) {
    for (const { tools } of missedSegments(state, bundle, sourceTools)) tools.forEach((t) => bump(t, 'apply'));
  }
  return out;
}

/** 참조 근거가 있는 선지 구간 가운데 학생이 그 근거를 하나도 잇지 않은 구간. tools는 그 구간 근거들의 주 도구(중복 없음) */
function missedSegments(state, bundle, sourceTools) {
  const bySeg = new Map();
  for (const l of bundle.links) {
    if (!l.segment || !linkSource(l)) continue;
    if (!bySeg.has(l.segment)) bySeg.set(l.segment, new Set());
    bySeg.get(l.segment).add(linkSource(l));
  }
  const mine = new Set(state.links.map((l) => `${linkSource(l)}|${l.segment}`));
  return [...bySeg.entries()]
    .filter(([seg, srcs]) => ![...srcs].some((s) => mine.has(`${s}|${seg}`)))
    .map(([segment, srcs]) => ({ segment, tools: [...new Set([...srcs].flatMap((s) => sourceTools(s)))] }));
}

/**
 * 교사용 기록 내보내기(G5 ③). 학생 이름 등 개인 식별 정보는 넣지 않는다(엔진은 그런 정보를 갖지 않는다).
 * 학습 문장 대신 식별자를 담는다. 검토 필요 입력은 원문을 담는다(교사 검토 대기열용).
 */
export function exportRecord(state, bundle, exportedAt = new Date()) {
  const result = state.submitted ? evaluate(state, bundle, state.submitted.choice) : null;
  return {
    format: 'study-record/0',
    exported_at: exportedAt.toISOString(),
    work: state.work,
    question: state.question,
    mode: state.mode,
    support: state.support,
    submitted: state.submitted,
    failure_points: failureCounts(state, bundle),
    help: Object.fromEntries(Object.entries(state.annotations).map(([id, a]) => [id, a.help])),
    syntheses: Object.fromEntries(Object.entries(state.syntheses ?? {}).map(([id, x]) => [id, x.status])),
    confidence: result ? result.choices.map((c) => ({ choice: c.number, confidence: c.confidence, match: c.match })) : [],
    links: result ? result.links : null,
    review_inputs: state.events
      .filter((e) => (e.type === 'condition' || e.type === 'synthesis') && e.status === 'review')
      .map((e) => (e.type === 'condition' ? { annotation: e.annotation, key: e.key, input: e.input ?? null, ...(e.order ? { order: e.order } : {}) } : { synthesis: e.synthesis, input: e.input ?? null })),
    events: state.events,
  };
}

// ── 유형 단위 묶음(W5-2) ─────────────────────────────────

export const FAILURE_POINTS = ['find', 'tool', 'complete', 'apply'];
export const GRADES = ['insufficient', 'caution', 'stable'];

/** 문항에서 학생이 직접 만드는 주석의 주 도구(주어진 주석은 뺀다) */
export function questionTools(bundle) {
  return [...new Set(bundle.annotations.filter((a) => !isGiven(bundle, a.id)).map((a) => a.tools.primary))];
}

/**
 * 묶음 요약. parts는 묶음 순서대로 {state, bundle}. 제출한 문항만 센다.
 * 도구 판정 3단계(2026-11-20 교사 승인. LEARNING_MODEL 3-5절에 이름만 있고 기준이 없어 새로 정함):
 * - insufficient(자료 부족): 그 도구가 나온 제출 문항이 2개 미만
 * - caution(주의): 같은 실패 지점이 그 도구가 나온 문항 2개 이상에서 나왔다
 * - stable(안정): 그 밖
 * 도구가 '나왔다' = 학생이 만드는 주석의 주 도구이거나, 그 문항에서 그 도구로 실패가 기록됨.
 * 발굴 실패는 도구를 알 수 없어 unknown에 따로 모으고 판정하지 않는다. 점수는 내지 않는다.
 */
export function bundleSummary(parts) {
  const done = parts.filter((p) => p.state.submitted);
  const qkey = (b) => `${b.work}-q${b.question.number}`;
  const tools = new Map(); // tool → {questions:Set, points, perQuestion: Map(qkey → points), help}
  const zero = () => Object.fromEntries(FAILURE_POINTS.map((p) => [p, 0]));
  const entry = (t) => {
    if (!tools.has(t)) tools.set(t, { questions: new Set(), points: zero(), perQuestion: new Map(), help: 0 });
    return tools.get(t);
  };
  const unknown = zero();
  const confidence = { judged: 0, sure_wrong: 0, unsure_right: 0 };
  for (const { state, bundle } of done) {
    const k = qkey(bundle);
    for (const t of questionTools(bundle)) entry(t).questions.add(k);
    for (const [t, pts] of Object.entries(failureCounts(state, bundle))) {
      if (t === 'unknown') { FAILURE_POINTS.forEach((p) => { unknown[p] += pts[p]; }); continue; }
      const e = entry(t);
      e.questions.add(k);
      e.perQuestion.set(k, pts);
      FAILURE_POINTS.forEach((p) => { e.points[p] += pts[p]; });
    }
    for (const a of bundle.annotations) {
      const h = state.annotations[a.id]?.help ?? 0;
      if (h) entry(a.tools.primary).help += h;
    }
    for (const c of evaluate(state, bundle, state.submitted.choice).choices) {
      if (c.match === null) continue;
      confidence.judged++;
      if (c.confidence === 3 && c.match === false) confidence.sure_wrong++;
      if (c.confidence === 1 && c.match === true) confidence.unsure_right++;
    }
  }
  const rows = [...tools.entries()].sort(([a], [b]) => String(a).localeCompare(String(b))).map(([tool, e]) => {
    const repeated = FAILURE_POINTS.filter((p) => [...e.perQuestion.values()].filter((pts) => pts[p] > 0).length >= 2);
    const grade = e.questions.size < 2 ? 'insufficient' : repeated.length ? 'caution' : 'stable';
    return { tool, questions: [...e.questions], points: e.points, repeated, help: e.help, grade };
  });
  return {
    questions: parts.map(({ state, bundle }) => ({ work: bundle.work, question: bundle.question.number, submitted: !!state.submitted, correct: state.submitted?.correct ?? null })),
    tools: rows,
    unknown,
    confidence,
  };
}

/** 묶음 기록 내보내기. 문항별 기록(exportRecord)과 묶음 요약을 함께 담는다. 학습 문장·개인 정보는 없다. */
export function exportBundleRecord(bundleId, parts, exportedAt = new Date()) {
  return {
    format: 'bundle-record/0',
    exported_at: exportedAt.toISOString(),
    bundle: bundleId,
    summary: bundleSummary(parts),
    records: parts.map(({ state, bundle }) => exportRecord(state, bundle, exportedAt)),
  };
}

/** 저장용 직렬화. 학습 문장은 넣지 않고 식별자와 학생 입력만 남는다. */
export function serialize(state) {
  return JSON.stringify(state);
}

/** 저장본 복원. 엔진 판·작품·문항이 다르면 받지 않는다(engine/0 저장본은 조건 키 형식이 달라 버린다) */
export function restore(json, bundle) {
  const s = JSON.parse(json);
  if (s.engine !== ENGINE_VERSION || s.work !== bundle.work || s.question !== bundle.question.number) return null;
  return s;
}
