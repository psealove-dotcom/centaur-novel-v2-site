// 2.0 학습 화면 — 작품 목록, 단독 문항, 유형 묶음. 수능 실전 모드, 지원 수준 1.
// 엔진 engine/1(A1~A5): 조건 상태 키는 '도구.key', 덧붙임 문장(overlay), 종합(synthesis), 지문 구절 근거(passage).
//
// 이 파일은 화면만 다룬다. 상태와 판정은 ./engine/engine.mjs 가 맡는다(고치지 않는다).
// - 학습 문장은 모두 E.text(bundle, id)로 꺼낸다. null이면 그 항목을 보이지 않는다.
//   발문도 E.text(bundle, E.stemId(bundle))로 꺼낸다.
// - 이 파일에 적힌 문자열은 버튼 이름·안내 같은 화면 문구뿐이다.
// - 지문은 content/extracted 의 구간 prose 만 쓴다. 구간의 label·position·source·highlights 는 화면에 내지 않는다.
// - 외부 네트워크 요청을 하지 않는다. 인라인 스크립트와 onclick 속성을 쓰지 않는다(CSP script-src 'self').

import * as E from './engine/engine.mjs';
import { questionHref, showLibrary } from './library.js';
import { showPractice, showTools } from './practice.js';
import { makeLocator, searchHints } from './finder.js';

const params = new URLSearchParams(location.search);
const ID_RE = /^[a-z][a-z0-9-]*$/;
// 문항 고르기: ?work=dokgachon&q=28. 미리보기의 기본값은 독가촌 풍경 27번.
// 유형 묶음(W5-2): ?bundle=type-a-span[&step=N | &view=summary]. 묶음에서는 문항을 묶음 목록이 정한다.
let WORK = ID_RE.test(params.get('work') ?? '') ? params.get('work') : 'dokgachon';
let QNO = /^[0-9]{1,2}$/.test(params.get('q') ?? '') ? Number(params.get('q')) : 27;
let FILE = `${WORK}-q${QNO}`;
const CIRCLED = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨'];
const MOBILE = window.matchMedia('(max-width: 767.98px)');

const MODE = params.get('preview') === 'review' ? 'review' : params.get('preview') === 'example' ? 'example' : 'approved';

/** 문항 데이터 파일 경로(승인·검토·예시) */
function sourceOf(file) {
  return {
    approved: `../content/approved/${file}.json`,
    review: `../content/review/${file}.json`,
    example: `../content/schema/examples/${file}.example.json`,
  }[MODE];
}

// 묶음 모드: 매개변수가 있으면(형식이 틀려도) 묶음 모드로 보고, 형식이 틀리면 오류를 낸다.
const BUNDLE_MODE = params.has('bundle');
const BUNDLE_ID = BUNDLE_MODE && ID_RE.test(params.get('bundle') ?? '') ? params.get('bundle') : null;

/**
 * 저장 열쇠. 단독 문항은 예전 그대로 `centaur-v2-<작품>-q<번호>`, 묶음은 `centaur-v2-bundle-<묶음>-<작품>-q<번호>`.
 * 미리보기 상태가 학생 저장본과 섞이지 않게 미리보기에서는 키를 나눈다.
 */
function storageKeyOf(work, q, bundleId = BUNDLE_MODE ? BUNDLE_ID : null) {
  const base = bundleId ? `centaur-v2-bundle-${bundleId}-${work}-q${q}` : `centaur-v2-${work}-q${q}`;
  return MODE === 'approved' ? base : `${base}:preview-${MODE}`;
}
let STORAGE_KEY = storageKeyOf(WORK, QNO);

/** 묶음 안의 주소. 미리보기 매개변수는 유지한다 */
function bundleHref({ step = null, view = null } = {}) {
  const p = new URLSearchParams({ bundle: BUNDLE_ID });
  if (step != null) p.set('step', String(step));
  if (view) p.set('view', view);
  if (MODE !== 'approved') p.set('preview', MODE);
  return `?${p}`;
}

let typeBundle = null; // content/bundles.json 의 묶음 하나 {type, type_label, items}
let bundleStep = 0; // 묶음에서 지금 문항(1부터). 결과 화면이면 0
let works = null;
let currentWork = null;

let bundle, index, tools, title, state;
let passageText = '';
let locate, hints = [];
let sentences = [];
let brackets = []; // 시험지 괄선 [{label, start, end}] — content/brackets.json 에서 온다

const ui = {
  open: null, // 작업대에 연 주석 id
  selected: null, // 마지막으로 누른 문장 {start, end}
  findMsg: '',
  toolWrong: {}, // 주석 id → 틀린 도구 번호
  guide: null, // 학생이 요청한 미발견 근거 하나만 표시한다.
  narrow: false,
  showClue: false,
  armed: null, // 선지 연결을 위해 고른 주석 id 또는 종합 id
  linkMsg: '',
  pending: {}, // 선지 번호 → {verdict?, confidence?} (둘 다 고르기 전)
  order: {}, // '주석|도구.key' → 학생이 세운 순서 배열 항목 id 목록(확인 전후 모두 화면에만)
  more: {}, // '주석|도구' → '더 해 보기'를 펼쳤는지(B5). 저장하지 않는다
  answer: null,
  result: null,
};

// ── 도우미 ───────────────────────────────────────────────

const $ = (id) => document.getElementById(id);
const t = (id) => (id ? E.text(bundle, id, index) : null);

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const circled = (n) => CIRCLED[n - 1] ?? String(n);
const annotationById = (id) => bundle.annotations.find((a) => a.id === id);
const annState = (id) => state.annotations[id] ?? null;
const phaseOf = (id) => annState(id)?.phase ?? null;
const isFound = (id) => ['found', 'tool', 'complete'].includes(phaseOf(id));
const foundIds = () => bundle.annotations.filter((a) => isFound(a.id) && !E.isGiven(bundle, a.id)).map((a) => a.id);
/** 주어진 주석(B6): 발문 범위 밖이라 학생이 만들지 않고 완성된 채로 받는 주석 */
const givenIds = () => E.givenAnnotations(bundle);
const segmentOwner = (segId) => bundle.choices.find((c) => c.segments.some((s) => s.id === segId));
const choiceById = (id) => bundle.choices.find((c) => c.id === id) ?? null;
const condKey = (c) => `${c.tool}.${c.key}`;
const synthesisById = (id) => (bundle.syntheses ?? []).find((x) => x.id === id) ?? null;
const synState = (id) => state.syntheses?.[id] ?? null;
/** 완성한 종합 id 목록(연결용 칩) */
const doneSyntheses = () => E.synthesesFor(state, bundle).filter((x) => E.isSynthesisComplete(state, bundle, x.id)).map((x) => x.id);

/**
 * 연결 출처(주석 또는 종합)를 화면에 보일 문장. 주석은 그 구절이다.
 * 종합은 학생이 맞힌 값, 없으면 첫 승인 값, 그것도 없으면 질문이다.
 * 첫 승인 값으로 물러서는 것은 제출 뒤 '놓친 연결'에서만 일어난다(연결 칩에는 완성한 종합만 나온다).
 */
function sourceLabel(id) {
  const x = synthesisById(id);
  if (!x) return t(`${id}#span`) ?? '';
  const mine = synState(id);
  const value = (mine?.status === 'approved' ? t(mine.valueId) : null)
    ?? x.approved.map((v) => t(v.id)).find(Boolean)
    ?? t(`${id}#prompt`);
  return value ? `종합: ${value}` : '종합';
}

function toolName(no) {
  const tool = tools.tools.find((x) => x.no === no);
  return tool ? `${no} ${tool.name}` : no;
}

async function getJSON(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${url} ${res.status}`);
  return res.json();
}

// ── 지문: 문장 나누기와 구절 위치 ─────────────────────────

// 문장 나누기는 엔진의 E.splitSentences 를 쓴다(W6-1: 발굴 가능성을 시험에서 확인하기 위해 옮김)
const splitSentences = E.splitSentences;

/** 공백을 지운 대조용 문자열과 원래 위치 표(엔진의 normalizeSpan 과 같은 규칙) */
function buildCompact(text) {
  const chars = [];
  const map = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (/\s/.test(c)) continue;
    chars.push(/[ㆍ․]/.test(c) ? '·' : c);
    map.push(i);
  }
  return { str: chars.join(''), map };
}

/** 지문에 칠할 구간들. 학생이 찾은 주석, 도움 2단계 구절, 지금 연 주석의 반박 구절만 */
function passageMarks() {
  const marks = [];
  for (const id of foundIds()) {
    const at = locate(t(`${id}#span`));
    if (!at) continue;
    const cls = ['m-found'];
    if (E.isComplete(state, bundle, id)) cls.push('m-complete');
    if (ui.open === id) cls.push('m-open');
    marks.push({ ...at, cls });
  }
  // 주어진 주석은 대개 발문 범위 밖이라 지문에 없다. 있으면 따로 표시한다
  for (const id of givenIds()) {
    const at = locate(t(`${id}#span`));
    if (at) marks.push({ ...at, cls: ['m-given'] });
  }
  for (const hint of hints) {
    if (hint.id !== (ui.guide ?? ui.open)) continue;
    if (hint.id === ui.guide && ui.narrow) marks.push({ ...hint, cls: ['m-zone'] });
    const show = ui.guide ? ui.showClue : (annState(hint.id)?.help ?? 0) >= 2;
    if (show && hint.clue) marks.push({ ...hint.clue, cls: ['m-hint'] });
  }
  if (ui.open) {
    for (const c of Object.values(annState(ui.open)?.conditions ?? {})) {
      if (c.status !== 'misjudgment' || !c.valueId) continue;
      const at = locate(t(`${c.valueId}#rebuttal`));
      if (at) marks.push({ ...at, cls: ['m-rebuttal'] });
    }
  }
  // 종합의 오판: 다시 판단할 때까지 반박 구절을 표시한다(종합 상자는 작업대에 늘 보이므로 연 주석과 무관하다)
  for (const x of E.synthesesFor(state, bundle)) {
    const mine = synState(x.id);
    if (!x.open || mine?.status !== 'misjudgment' || !mine.valueId) continue;
    const at = locate(t(`${mine.valueId}#rebuttal`));
    if (at) marks.push({ ...at, cls: ['m-rebuttal'] });
  }
  return marks;
}

function renderRange(from, to, marks) {
  const cuts = new Set([from, to]);
  for (const m of marks) {
    if (m.end <= from || m.start >= to) continue;
    cuts.add(Math.max(m.start, from));
    cuts.add(Math.min(m.end, to));
  }
  const points = [...cuts].sort((x, y) => x - y);
  const nodes = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const piece = passageText.slice(a, b);
    const cls = new Set();
    for (const m of marks) if (m.start <= a && m.end >= b) m.cls.forEach((c) => cls.add(c));
    nodes.push(cls.size ? h('mark', { class: [...cls].join(' ') }, piece) : document.createTextNode(piece));
  }
  return nodes;
}

function renderPassage() {
  const box = $('passage');
  const marks = passageMarks();
  box.replaceChildren();
  let lineStart = 0;
  let group = null; // 지금 줄이 들어갈 괄선 묶음 {bracket, el}
  for (const line of passageText.split('\n')) {
    const lineEnd = lineStart + line.length;
    const p = h('p');
    // 괄선 범위와 겹치는 줄은 한 묶음으로 넣고, 오른쪽에 괄선과 기호를 그린다
    const br = brackets.find((b) => lineStart < b.end && lineEnd > b.start) ?? null;
    if (br !== group?.bracket) {
      group = br ? { bracket: br, el: h('div', { class: 'v2-bracket', role: 'group', 'aria-label': `${br.label} 구간` }) } : null;
      if (group) {
        group.el.append(h('span', { class: 'v2-bracket-label', 'aria-hidden': 'true' }, br.label));
        box.append(group.el);
      }
    }
    let cursor = lineStart;
    for (const s of sentences.filter((x) => x.start >= lineStart && x.end <= lineEnd)) {
      if (s.start > cursor) p.append(passageText.slice(cursor, s.start));
      const selected = ui.selected && ui.selected.start === s.start && ui.selected.end === s.end;
      p.append(h('span', {
        class: `v2-sent${selected ? ' is-selected' : ''}`,
        role: 'button', tabindex: '0',
        dataset: { action: 'sentence', start: String(s.start), end: String(s.end) },
      }, renderRange(s.start, s.end, marks)));
      cursor = s.end;
    }
    if (lineEnd > cursor) p.append(passageText.slice(cursor, lineEnd));
    (group ? group.el : box).append(p);
    lineStart = lineEnd + 1;
  }
  $('find-message').textContent = ui.findMsg;
}

// ── 작업대 ───────────────────────────────────────────────

const PHASE_LABEL = { found: '도구를 고르세요', tool: '조건을 채우는 중', complete: '완성' };

function renderBench() {
  const box = $('bench');
  box.replaceChildren();
  const found = foundIds();

  if (!found.length) {
    box.append(h('p', { class: 'v2-muted' }, '지문에서 문장을 누르면 이 문항의 근거 구절인지 확인합니다. 근거 구절을 찾으면 여기에서 주석을 만듭니다.'));
  } else {
    const list = h('ul', { class: 'v2-cards', 'aria-label': '찾은 주석' });
    for (const id of found) {
      const done = E.isComplete(state, bundle, id);
      list.append(h('li', {},
        h('button', {
          type: 'button',
          class: `v2-card${ui.open === id ? ' is-open' : ''}${done ? ' is-complete' : ''}`,
          'aria-pressed': ui.open === id ? 'true' : 'false',
          dataset: { action: 'open', ann: id },
        },
        h('span', { class: 'v2-card-span' }, t(`${id}#span`) ?? ''),
        h('span', { class: 'v2-card-state' }, PHASE_LABEL[phaseOf(id)] ?? '')),
        done ? h('button', {
          type: 'button', class: `v2-small${ui.armed === id ? ' is-armed' : ''}`,
          'aria-pressed': ui.armed === id ? 'true' : 'false',
          disabled: state.submitted ? true : null,
          dataset: { action: 'arm', src: id },
        }, ui.armed === id ? '연결 대기 중' : '선지에 연결') : null));
    }
    box.append(list);
  }

  const given = givenIds();
  if (given.length) box.append(renderGiven(given));

  // 종합(연결 단계): 묶인 주석을 모두 완성해 열린 것만
  const openSyn = E.synthesesFor(state, bundle).filter((x) => x.open);
  if (openSyn.length) {
    box.append(h('section', { class: 'v2-step v2-syntheses', 'aria-label': '종합' },
      h('h3', {}, '종합'),
      openSyn.map((x) => renderSynthesis(x.id))));
  }

  if (ui.open && isFound(ui.open)) box.append(renderWorkbench(ui.open));
  else if (!state.submitted && !ui.guide && hints.some(x => !isFound(x.id))) {
    box.prepend(h('button', { type: 'button', class: 'v2-small', dataset: { action: 'guide' } }, '지문에서 찾기 도움 열기'));
  }
}

function renderFinder() {
  const box = $('finder');
  const remaining = hints.filter(x => !isFound(x.id));
  const target = remaining.find(x => x.id === ui.guide);
  box.hidden = Boolean(state.submitted) || !hints.length;
  if (box.hidden) return;
  const button = (action, label) => h('button', { type: 'button', class: 'v2-small', dataset: { action } }, label);
  const row = h('div', { class: 'finder-row' },
    h('strong', {}, `찾은 근거 ${hints.length - remaining.length} / ${hints.length}`));
  box.replaceChildren(row);
  if (!remaining.length) {
    row.append(h('span', {}, '모두 찾았습니다.'));
    return;
  }
  if (!target) {
    row.append(button('guide', '찾기 도움'));
    return;
  }
  if (remaining.length > 1) row.append(button('otherHint', '다른 질문'));
  row.append(button('closeHint', '닫기'));
  const controls = h('div', { class: 'finder-controls' });
  box.append(h('p', { role: 'status' }, t(target.id + '#hint1')));
  if (!ui.narrow) controls.append(button('narrow', '탐색 범위 좁히기'));
  else {
    box.append(h('p', {class:'range-note'}, `연두색 ${target.from+1}~${target.to+1}번째 문장에서 근거를 직접 누르세요.`));
    controls.append(button('showZone', '범위로 이동'));
    if (!ui.showClue) controls.append(button('clue', '단서 구절 보기'));
    else {
      box.append(h('p', {class:'clue-note'}, '참고할 단서　', t(target.id + '#hint2')));
      controls.append(button('jumpClue', '단서로 이동'));
    }
  }
  box.append(controls);
}

function moveToHint(action) {
  const hint = hints.find(x => x.id === ui.guide);
  const box = $('finder');
  if (!hint || box.hidden) return;
  if (!ui.narrow) {
    box.scrollIntoView({ block: 'nearest' });
    box.querySelector('[data-action="narrow"]')?.focus({preventScroll:true});
    return;
  }
  const mark = action === 'jumpClue' ? '.m-hint' : '.m-zone';
  const first = $('passage').querySelector(mark)?.closest('.v2-sent');
  if (!first) return;
  first.style.scrollMarginTop = box.offsetHeight + 32 + 'px';
  first.scrollIntoView({ block: 'start' });
  first.focus({ preventScroll: true });
}

/**
 * 주어진 주석 묶음(B6). 학생이 만든 주석과 따로 보인다. 구절, 핵심 주석, 이 문항의 덧붙임 문장(있으면)과
 * 선지 연결 버튼. 도구·조건·도움은 없다(엔진이 막는다).
 */
function renderGiven(ids) {
  const list = h('ul', { class: 'v2-given-list' });
  for (const id of ids) {
    const core = t(E.coreNote(state, bundle, id));
    const extra = t(E.overlayNote(state, bundle, id));
    list.append(h('li', { class: 'v2-given' },
      h('blockquote', { class: 'v2-span' }, t(`${id}#span`) ?? ''),
      core || extra ? h('div', { class: 'v2-core' },
        core ? h('p', {}, core) : null,
        extra ? h('p', { class: 'v2-extra' }, h('span', { class: 'v2-extra-head' }, '이 문항에서'), extra) : null) : null,
      h('button', {
        type: 'button', class: `v2-small${ui.armed === id ? ' is-armed' : ''}`,
        'aria-pressed': ui.armed === id ? 'true' : 'false',
        disabled: state.submitted ? true : null,
        dataset: { action: 'arm', src: id },
      }, ui.armed === id ? '연결 대기 중' : '선지에 연결')));
  }
  return h('section', { class: 'v2-step v2-givens', 'aria-labelledby': 'h-given' },
    h('h3', { id: 'h-given' }, '주어진 주석'),
    h('p', { class: 'v2-muted' }, '완성된 채로 주어진 주석입니다. 만든 주석처럼 선지 구간에 이을 수 있습니다.'),
    list);
}

function renderWorkbench(id) {
  const wrap = h('section', { class: 'v2-work', 'aria-label': '주석 만들기' });
  wrap.append(h('blockquote', { class: 'v2-span' }, t(`${id}#span`) ?? ''));
  const s = annState(id);

  // 1 도구
  let candidates = E.toolCandidates(state, bundle, id);
  if (!candidates.length) candidates = tools.tools.map((x) => x.no);
  const toolBox = h('div', { class: 'v2-step' }, h('h3', {}, '1. 도구 고르기'));
  const row = h('div', { class: 'v2-options' });
  for (const no of candidates) {
    row.append(h('button', {
      type: 'button',
      class: `v2-option${s.tool === no ? ' is-chosen' : ''}${ui.toolWrong[id] === no ? ' is-wrong' : ''}`,
      'aria-pressed': s.tool === no ? 'true' : 'false',
      dataset: { action: 'tool', ann: id, tool: no },
    }, toolName(no)));
  }
  toolBox.append(row);
  if (ui.toolWrong[id]) toolBox.append(h('p', { class: 'v2-note', role: 'status' }, '이 구절에 맞는 도구가 아닙니다. 다른 도구를 골라 보세요.'));
  wrap.append(toolBox);

  // 2 조건(도구를 고른 뒤에만). 한 주석에 여러 도구의 조건이 함께 나오므로 도구 이름으로 묶는다
  const conds = E.conditionsFor(state, bundle, tools, id);
  if (conds.length) {
    const condBox = h('div', { class: 'v2-step' }, h('h3', {}, '2. 조건 채우기'));
    const byTool = new Map();
    for (const c of conds) {
      if (!byTool.has(c.tool)) byTool.set(c.tool, []);
      byTool.get(c.tool).push(c);
    }
    for (const [no, list] of byTool) {
      // B5: 완성에 필요한 칸(required)만 펼쳐 두고 나머지는 '더 해 보기'로 접는다
      const must = list.filter((c) => c.required);
      const more = list.filter((c) => !c.required);
      condBox.append(h('div', { class: 'v2-tool-group', role: 'group', 'aria-label': toolName(no) },
        h('h4', { class: 'v2-tool-head' }, toolName(no)),
        must.map((c) => renderCondition(id, c)),
        more.length ? renderMore(id, no, more) : null));
    }
    wrap.append(condBox);
  }

  // 3 핵심 주석과 이 문항의 덧붙임 문장
  const coreId = E.coreNote(state, bundle, id);
  const core = t(coreId);
  const extra = t(E.overlayNote(state, bundle, id));
  if (core || extra) {
    wrap.append(h('div', { class: 'v2-step v2-core' },
      h('h3', {}, '핵심 주석'),
      core ? h('p', {}, core) : null,
      extra ? h('p', { class: 'v2-extra' }, h('span', { class: 'v2-extra-head' }, '이 문항에서'), extra) : null));
  }
  if (coreId && !core) {
    wrap.append(h('p', { class: 'v2-note' }, '조건을 모두 채웠습니다.'));
  }

  wrap.append(renderHelp(id, '도움'));
  return wrap;
}

/** '더 해 보기' 화면 상태 열쇠(주석·도구마다 하나) */
const moreKey = (ann, tool) => `${ann}|${tool}`;

/**
 * 완성에 필요하지 않은 칸 묶음(B5). 처음에는 접혀 있고 버튼으로 펼친다. 다시 그려도 펼친 상태는 화면 상태(ui.more)로 남는다.
 * 학생이 이미 답했다가 '다시 판단'·'검토 필요'로 남은 칸이 있으면 처음부터 펼쳐 둔다.
 */
function renderMore(id, no, list) {
  const k = moreKey(id, no);
  const pendingInput = list.some((c) => ['misjudgment', 'review'].includes(c.status));
  const open = ui.more[k] ?? pendingInput;
  const done = list.filter((c) => c.status === 'approved').length;
  const panelId = `more-${id}-${no}`.replace(/[^A-Za-z0-9_-]/g, '-');
  return h('div', { class: `v2-more${open ? ' is-open' : ''}` },
    h('button', {
      type: 'button', class: 'v2-small v2-more-toggle',
      'aria-expanded': open ? 'true' : 'false', 'aria-controls': panelId,
      dataset: { action: 'more', ann: id, tool: no },
    }, `${open ? '접기' : '더 해 보기'} (${done}/${list.length})`),
    h('div', { id: panelId, class: 'v2-more-body', hidden: open ? null : true },
      h('p', { class: 'v2-muted' }, '주석 완성에 꼭 필요하지는 않은 칸입니다.'),
      open ? list.map((c) => renderCondition(id, c)) : null));
}

const STATUS_LABEL = { approved: '충족', misjudgment: '다시 판단', review: '검토 필요' };

function renderCondition(id, c) {
  const saved = annState(id).conditions[condKey(c)] ?? null;
  const legend = h('legend', {}, c.prompt || c.label,
    saved ? h('span', { class: 'v2-badge' }, STATUS_LABEL[saved.status] ?? '') : null);
  const target = { ann: id, tool: c.tool, key: c.key };
  return renderValueBox({
    saved, legend, target,
    options: c.input.includes('tap') ? E.conditionOptions(state, bundle, id, c.key, c.tool) : [],
    keyword: c.input.includes('keyword'),
    keywordLabel: `${c.label} 직접 쓰기`,
    custom: c.input.includes('order') ? renderOrder(target, saved) : null,
    emptyText: '이 조건의 선택지가 아직 준비되지 않았습니다.',
  });
}

/** 순서 배열 입력의 화면 상태 열쇠(주석·도구·조건마다 하나) */
const orderKey = (target) => `${target.ann}|${target.tool}.${target.key}`;

/**
 * 순서 배열(LEARNING_MODEL 3-8 1단계 입력). 항목은 E.orderItems 가 정하고 섞는다(화면은 항목을 판별하지 않는다).
 * 학생이 항목을 차례로 눌러 줄을 세운다. 줄에 있는 항목을 다시 누르면 빠진다. 모두 세운 뒤 '확인'으로 낸다.
 * 세운 줄은 화면 상태(ui.order)에만 있다. 판정과 기록은 엔진이 한다.
 * 항목이 없으면(라벨이 모두 [TBD]면) null 을 돌려 빈 조건 안내가 나오게 한다.
 */
function renderOrder(target, saved) {
  const items = E.orderItems(state, bundle, target.ann, target.key, target.tool)
    .map((v) => [v, t(v)]).filter(([, label]) => label);
  if (!items.length) return null;
  const done = saved?.status === 'approved';
  const label = new Map(items);
  // 화면에서 세우는 중인 줄이 없으면 엔진 상태에 저장된 마지막 순서(saved.order)를 보인다
  const line = (ui.order[orderKey(target)] ?? saved?.order ?? []).filter((v) => label.has(v));
  const box = h('div', { class: 'v2-order' });

  if (done) {
    // 충족한 뒤에는 세운 줄을 번호 목록으로 보인다(다시 불러와도 엔진 상태의 saved.order 로 남는다)
    if (line.length) box.append(h('ol', { class: 'v2-order-line is-done' }, line.map((v) => h('li', {}, label.get(v)))));
    return box;
  }

  box.append(h('p', { class: 'v2-muted' }, '앞에 오는 것부터 차례로 누르세요. 줄에 놓은 항목을 다시 누르면 빠집니다.'));
  const pool = items.filter(([v]) => !line.includes(v));
  if (pool.length) {
    box.append(h('div', { class: 'v2-options v2-order-pool', role: 'group', 'aria-label': '놓을 항목' },
      pool.map(([v, text]) => h('button', {
        type: 'button', class: 'v2-option',
        dataset: { action: 'orderPick', ...target, value: v },
      }, text))));
  }
  if (line.length) {
    box.append(h('ol', { class: 'v2-order-line', 'aria-label': '내가 세운 순서' },
      line.map((v, i) => h('li', {}, h('button', {
        type: 'button', class: 'v2-option is-chosen',
        'aria-label': `${i + 1}번째: ${label.get(v)} (누르면 빠짐)`,
        dataset: { action: 'orderPick', ...target, value: v },
      }, label.get(v))))));
  }
  box.append(h('div', { class: 'v2-order-actions' },
    h('button', { type: 'button', class: 'v2-small', disabled: line.length ? null : true, dataset: { action: 'orderReset', ...target } }, '처음부터'),
    h('button', { type: 'button', class: 'v2-small', disabled: line.length === items.length ? null : true, dataset: { action: 'orderSubmit', ...target } }, '확인')));
  return box;
}

/** 종합 상자: 질문, 선택지(승인·오판), 핵심어 입력. 3상태 표시는 조건과 같다. 완성하면 종합 문장과 연결 버튼 */
function renderSynthesis(sid) {
  const saved = synState(sid);
  const done = E.isSynthesisComplete(state, bundle, sid);
  const prompt = t(`${sid}#prompt`);
  const legend = h('legend', {}, prompt ?? '종합',
    saved ? h('span', { class: 'v2-badge' }, STATUS_LABEL[saved.status] ?? '') : null);
  const box = renderValueBox({
    saved, legend,
    target: { syn: sid },
    options: E.synthesisOptions(state, bundle, sid),
    keyword: true,
    keywordLabel: '종합 직접 쓰기',
    emptyText: '이 종합의 선택지가 아직 준비되지 않았습니다.',
  });
  box.classList.add('v2-syn');
  const from = (synthesisById(sid)?.annotations ?? []).map((a) => t(`${a}#span`)).filter(Boolean);
  if (from.length) box.insertBefore(h('ul', { class: 'v2-syn-from', 'aria-label': '묶인 주석' }, from.map((x) => h('li', {}, x))), legend.nextSibling);
  const note = t(E.synthesisNote(state, bundle, sid));
  if (note) box.append(h('div', { class: 'v2-core' }, h('p', {}, note)));
  if (done) {
    box.append(h('button', {
      type: 'button', class: `v2-small${ui.armed === sid ? ' is-armed' : ''}`,
      'aria-pressed': ui.armed === sid ? 'true' : 'false',
      disabled: state.submitted ? true : null,
      dataset: { action: 'arm', src: sid },
    }, ui.armed === sid ? '연결 대기 중' : '선지에 연결'));
  }
  return box;
}

/**
 * 값 고르기 상자(조건과 종합이 함께 쓴다).
 * target 은 data 속성으로 들어가 동작이 조건(ann·tool·key)인지 종합(syn)인지 가른다.
 */
function renderValueBox({ saved, legend, target, options, keyword, keywordLabel, custom = null, emptyText }) {
  const box = h('fieldset', { class: `v2-cond${saved ? ` is-${saved.status}` : ''}` }, legend);
  const done = saved?.status === 'approved';
  const shown = options.map((v) => [v, t(v)]).filter(([, label]) => label);
  const fieldId = `kw-${Object.values(target).join('-')}`.replace(/[^A-Za-z0-9_-]/g, '-');

  if (shown.length) {
    const row = h('div', { class: 'v2-options' });
    for (const [v, label] of shown) {
      const mine = saved?.valueId === v;
      row.append(h('button', {
        type: 'button',
        class: `v2-option${mine ? ` is-${saved.status}` : ''}`,
        'aria-pressed': mine ? 'true' : 'false',
        disabled: done ? true : null,
        dataset: { action: 'option', ...target, value: v },
      }, label));
    }
    box.append(row);
  }
  if (keyword && !done) {
    box.append(h('form', { class: 'v2-keyword', dataset: { action: 'keyword', ...target } },
      h('label', { class: 'study-sr-only', for: fieldId }, keywordLabel),
      h('input', { id: fieldId, name: 'keyword', type: 'text', maxlength: '40', autocomplete: 'off', placeholder: '짧게 직접 쓰기' }),
      h('button', { type: 'submit', class: 'v2-small' }, '확인')));
  }
  if (custom) box.append(custom);
  if (!shown.length && !keyword && !custom) {
    box.append(h('p', { class: 'v2-muted' }, emptyText));
  }

  if (saved?.status === 'misjudgment' && saved.valueId) {
    const rebuttal = t(`${saved.valueId}#rebuttal`);
    box.append(h('div', { class: 'v2-rebuttal', role: 'status' },
      h('p', {}, '지문에 표시한 구절을 다시 읽고 다시 판단해 보세요.'),
      rebuttal ? h('blockquote', {}, rebuttal) : null));
  } else if (saved?.status === 'review') {
    const cands = (saved.candidates ?? []).map((v) => [v, t(v)]).filter(([, label]) => label);
    if (cands.length) {
      // 핵심어가 맞지 않을 때: 후보 2~3개 중에서 고르게 한다. 식별자는 보이지 않는다
      const row = h('div', { class: 'v2-options v2-candidates' });
      for (const [v, label] of cands) row.append(h('button', { type: 'button', class: 'v2-option', dataset: { action: 'candidate', ...target, value: v } }, label));
      box.append(h('div', { class: 'v2-note', role: 'status' },
        h('p', {}, '입력한 표현을 바로 판단하지 못했습니다. 가장 가까운 것을 고르거나, 고르지 않고 두면 검토 필요로 남습니다.', saved.input ? ` (입력: ${saved.input})` : ''), row));
    } else {
      box.append(h('p', { class: 'v2-note', role: 'status' }, '검토 필요로 저장했습니다.', saved.input ? ` (입력: ${saved.input})` : ''));
    }
  }
  return box;
}

function renderHelp(id, heading) {
  const level = annState(id)?.help ?? 0;
  const box = h('div', { class: 'v2-step v2-help' }, h('h3', {}, heading));
  if (level >= 1) box.append(helpLine(1, t(`${id}#hint1`)));
  if (level >= 2) {
    const span = t(`${id}#hint2`);
    box.append(helpLine(2, span ? `지문에 구절을 표시했습니다: ${span}` : null));
  }
  if (state.submitted) {
    box.append(h('p', { class: 'v2-hint' }, t(id + '#core')));
  } else if (level < 2) {
    box.append(h('button', { type: 'button', class: 'v2-small', dataset: { action: 'hint', ann: id } }, `도움 ${level + 1}단계 보기`));
  }
  return box;
}

function helpLine(level, body) {
  return h('p', { class: 'v2-hint' }, h('strong', {}, `${level}단계 `), body ?? '이 단계의 도움은 아직 준비되지 않았습니다.');
}

// ── 문항 ─────────────────────────────────────────────────

function stemText() {
  return E.text(bundle, E.stemId(bundle));
}

// 정본 발문의 밑줄 표시(<u>…</u>)를 글자로 보이지 않게 밑줄 요소로 바꾼다. 다른 태그는 글자 그대로 둔다.
function stemNodes(stem) {
  if (!stem) return [''];
  return String(stem).split(/(<u>.*?<\/u>)/).filter(Boolean)
    .map((part) => { const m = /^<u>(.*)<\/u>$/.exec(part); return m ? h('u', {}, m[1]) : part; });
}

function renderQuestion() {
  const box = $('question');
  box.replaceChildren();
  const locked = Boolean(state.submitted);
  const stem = stemText();
  box.append(h('p', { class: 'v2-stem qbox-stem' }, h('strong', {}, `${bundle.question.number}. `), ...stemNodes(stem)));
  const bogi = E.text(bundle, E.bogiId(bundle));
  if (bogi) box.append(h('div', { class: 'v2-bogi', role: 'note' }, h('p', { class: 'v2-bogi-head' }, '보기'), h('p', {}, bogi)));

  // 연결할 주석·종합 고르기(완성한 것과 주어진 주석)
  const done = [...foundIds().filter((id) => E.isComplete(state, bundle, id)), ...givenIds(), ...doneSyntheses()];
  const linkBox = h('div', { class: 'v2-linkbar' });
  if (done.length && !locked) {
    linkBox.append(h('p', { class: 'v2-muted' }, '주석이나 종합을 누른 다음 선지 구간을 누르면 연결됩니다. 같은 연결을 다시 하면 풀립니다.'));
    const row = h('div', { class: 'v2-options' });
    for (const id of done) {
      row.append(h('button', {
        type: 'button', class: `v2-chip${synthesisById(id) ? ' is-syn' : ''}${E.isGiven(bundle, id) ? ' is-given' : ''}${ui.armed === id ? ' is-armed' : ''}`,
        'aria-pressed': ui.armed === id ? 'true' : 'false',
        dataset: { action: 'arm', src: id },
      }, E.isGiven(bundle, id) ? h('span', { class: 'v2-given-tag' }, '주어진 주석') : null, sourceLabel(id)));
    }
    linkBox.append(row);
  } else if (!locked) {
    linkBox.append(h('p', { class: 'v2-muted' }, '주석을 완성하면 선지 구간에 연결할 수 있습니다.'));
  }
  if (ui.linkMsg && !locked) linkBox.append(h('p', { class: 'v2-status', role: 'status' }, ui.linkMsg));
  box.append(linkBox);

  const list = h('ol', { class: 'v2-choices qbox-choices' });
  for (const c of bundle.choices) {
    const li = h('li', { class: 'v2-choice' });
    const body = h('div', { class: 'v2-choice-body' }, h('span', { class: 'v2-num' }, circled(c.number)));
    const segs = c.segments.map((sg) => [sg.id, t(sg.id)]).filter(([, x]) => x);
    if (segs.length) {
      for (const [segId, segText] of segs) {
        const linked = state.links.filter((l) => l.segment === segId);
        body.append(h('span', { class: 'v2-seg-wrap' },
          // 줄바꿈되어도 선지 문장처럼 흐르게 button 대신 role=button 인 span 을 쓴다
          h('span', {
            class: `v2-seg${ui.armed ? ' is-target' : ''}${linked.length ? ' is-linked' : ''}`,
            role: 'button', tabindex: locked ? '-1' : '0',
            'aria-disabled': locked ? 'true' : null,
            dataset: { action: 'segment', seg: segId },
          }, segText),
          linked.length ? h('span', { class: 'v2-seg-links' }, linked.map((l) => {
            const label = sourceLabel(l.annotation ?? l.synthesis);
            return h('span', { class: 'v2-tag', title: label }, label);
          })) : null));
      }
    } else {
      const whole = t(c.id);
      if (whole) body.append(h('span', {}, whole));
    }
    li.append(body);
    li.append(renderJudge(c.number, locked));
    list.append(li);
  }
  box.append(list);

  // 답 제출
  const answerBox = h('div', { class: 'v2-answer' });
  if (!locked) {
    answerBox.append(h('p', { class: 'v2-muted' }, `선지 판정 ${Object.keys(state.choices).length}/${bundle.choices.length} · 답을 고르고 제출하세요.`));
    const row = h('div', { class: 'v2-options', role: 'group', 'aria-label': '답 고르기' });
    for (const c of bundle.choices) {
      row.append(h('button', {
        type: 'button', class: `v2-option v2-answer-btn${ui.answer === c.number ? ' is-chosen' : ''}`,
        'aria-pressed': ui.answer === c.number ? 'true' : 'false',
        dataset: { action: 'answer', n: String(c.number) },
      }, circled(c.number)));
    }
    answerBox.append(row);
    answerBox.append(h('button', { type: 'button', class: 'editorial-primary v2-submit', disabled: ui.answer == null ? true : null, dataset: { action: 'submit' } }, '답 제출'));
  } else if (ui.result) {
    answerBox.append(renderResult(ui.result));
  }
  if (locked && typeBundle) answerBox.append(renderBundleNext());
  if (locked && currentWork) {
    const next = currentWork.questions.find(n => n > QNO);
    answerBox.append(h('div', { class: 'after-submit' },
      h('button', { type: 'button', class: 'v2-small', dataset: { action: 'reset' } }, '다시 풀기'),
      h('a', { class: 'editorial-primary', href: next ? questionHref(WORK, next) : './' },
        next ? `다음 문항 · ${next}번 →` : '작품 목록으로 →')));
  }
  box.append(answerBox);
}

/** 묶음에서 제출한 뒤: 마지막이 아니면 다음 문항, 마지막이면 묶음 결과로 */
function renderBundleNext() {
  const last = bundleStep >= typeBundle.items.length;
  return h('div', { class: 'v2-bundle-next' },
    h('a', { class: 'editorial-primary v2-bundle-go', href: last ? bundleHref({ view: 'summary' }) : bundleHref({ step: bundleStep + 1 }) },
      last ? '묶음 결과 보기' : '다음 문항'));
}

const VERDICT = { appropriate: '적절', inappropriate: '부적절' };

function renderJudge(n, locked) {
  const cur = { ...(state.choices[n] ?? {}), ...(ui.pending[n] ?? {}) };
  const row = h('div', { class: 'v2-judge', role: 'group', 'aria-label': `${circled(n)} 판정` });
  for (const v of ['appropriate', 'inappropriate']) {
    row.append(h('button', {
      type: 'button', class: `v2-small${cur.verdict === v ? ' is-chosen' : ''}`,
      'aria-pressed': cur.verdict === v ? 'true' : 'false', disabled: locked ? true : null,
      dataset: { action: 'verdict', n: String(n), v },
    }, VERDICT[v]));
  }
  row.append(h('span', { class: 'v2-conf-label', title: '1 낮음 · 2 보통 · 3 높음' }, '확신도'));
  for (const k of [1, 2, 3]) {
    row.append(h('button', {
      type: 'button', class: `v2-small v2-conf${cur.confidence === k ? ' is-chosen' : ''}`,
      'aria-pressed': cur.confidence === k ? 'true' : 'false', disabled: locked ? true : null,
      'aria-label': `확신도 ${k}`,
      dataset: { action: 'conf', n: String(n), k: String(k) },
    }, String(k)));
  }
  return row;
}

/** 연결 키 '출처|구간'. 출처는 주석 id 또는 종합 id */
function linkLine(key) {
  const [src, seg] = key.split('|');
  const owner = segmentOwner(seg);
  return h('li', {},
    h('span', { class: 'v2-link-ann' }, sourceLabel(src)),
    h('span', { class: 'v2-arrow', 'aria-hidden': 'true' }, ' → '),
    h('span', {}, owner ? `${circled(owner.number)} ` : '', t(seg) ?? ''));
}

const RELATION = { supports: '뒷받침', contradicts: '어긋남' };

/** 지문 구절 근거(A3): 학생이 잇는 연결이 아니라 풀이 뒤 참조로만 보인다. 구간이 없으면 선지 단위 */
function passageLine(p) {
  const span = t(p.id);
  if (!span) return null;
  const owner = p.segment ? segmentOwner(p.segment) : choiceById(p.choice);
  const target = p.segment ? t(p.segment) : t(p.choice);
  return h('li', {},
    h('span', { class: 'v2-link-ann' }, span),
    h('span', { class: 'v2-arrow', 'aria-hidden': 'true' }, ' → '),
    h('span', {}, owner ? `${circled(owner.number)} ` : '', target ?? ''),
    RELATION[p.relation] ? h('span', { class: `v2-rel is-${p.relation}` }, RELATION[p.relation]) : null);
}

// 제출 뒤에만 정답·내 답과 관련된 주석과 지문 근거를 모아 읽을 수 있다.
function choiceReview(c) {
  const refs = bundle.links.flatMap((link, i) => {
    if (link.choice !== c.id) return [];
    const id = link.annotation ?? link.synthesis;
    const fact = id ? sourceLabel(id) : t(`${WORK}.q${QNO}#passage${i}`);
    const notes = link.annotation ? [t(id + '#core'), t(id + '#qnote')] : link.synthesis ? [t(id + '#note')] : [];
    return [h('li', {},
      h('strong', {}, t(link.segment) || t(c.id)),
      h('span', { class: 'v2-rel is-' + link.relation }, RELATION[link.relation] ?? ''),
      fact && h('blockquote', {}, fact), notes.filter(Boolean).map(note => h('p', {}, note)))];
  });
  const answer = c.number === ui.result.answer;
  const mine = c.number === state.submitted.choice;
  return h('details', { class: 'choice-review', open: answer || mine },
    h('summary', {}, [circled(c.number), VERDICT[c.verdict], answer && '정답', mine && '내 답'].filter(Boolean).join(' · ')),
    h('p', {}, t(c.id)), refs.length ? h('ul', {}, refs) : h('p', { class: 'v2-muted' }, '이 선지에 등록된 세부 근거는 없습니다.'));
}

function renderResult(r) {
  const box = h('div', { class: 'v2-result', tabindex: '-1', 'aria-label': '풀이 결과' });
  box.append(h('p', { class: `v2-verdict ${r.correct ? 'is-correct' : 'is-wrong'}` },
    r.correct ? `정답입니다. (${circled(r.answer)})` : `내 답 ${circled(state.submitted.choice)}. 정답은 ${circled(r.answer)}입니다.`));

  const table = h('table', { class: 'v2-table' },
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '선지'), h('th', { scope: 'col' }, '내 판정'), h('th', { scope: 'col' }, '확신도'), h('th', { scope: 'col' }, '판정 일치'))));
  const tbody = h('tbody');
  for (const c of r.choices) {
    tbody.append(h('tr', {},
      h('th', { scope: 'row' }, circled(c.number)),
      h('td', {}, c.mine ? VERDICT[c.mine] : '판정 안 함'),
      h('td', {}, c.confidence ?? '—'),
      h('td', { class: c.match === true ? 'is-correct' : c.match === false ? 'is-wrong' : '' }, c.match === true ? '일치' : c.match === false ? `불일치(${VERDICT[c.expected]})` : '—')));
  }
  table.append(tbody);
  box.append(h('h3', {}, '선지별 근거'), ...bundle.choices.map(choiceReview), h('h3', {}, '내 판정과 연결'), table);

  const group = (heading, keys, note) => h('div', { class: 'v2-link-group' },
    h('h4', {}, `${heading} ${keys.length}`),
    note ? h('p', { class: 'v2-muted' }, note) : null,
    keys.length ? h('ul', {}, keys.map(linkLine)) : null);
  box.append(group('맞게 이은 연결', r.links.matched));
  if (r.links.review.length) box.append(group('검토 필요', r.links.review, '등록된 근거와 다른 연결입니다. 기록을 내보내 선생님과 함께 확인하세요.'));
  box.append(group('놓친 연결', r.links.missed));

  // 지문 근거: 학생 연결 비교와 따로 둔다
  const passage = (r.links.passage ?? []).map(passageLine).filter(Boolean);
  if (passage.length) {
    box.append(h('div', { class: 'v2-link-group v2-passage-refs' },
      h('h4', {}, `지문 근거 ${passage.length}`),
      h('p', { class: 'v2-muted' }, '주석으로 만들지 않는 지문 구절 근거입니다. 위의 연결 비교에는 들어가지 않습니다.'),
      h('ul', {}, passage)));
  }
  return box;
}

// ── 독해 지도 ────────────────────────────────────────────

function renderMap() {
  const box = $('map');
  box.replaceChildren();
  const rows = E.readingMap(state, bundle);
  if (!rows.length) {
    box.append(h('p', { class: 'v2-muted' }, '찾은 주석이 사실 구절 → 핵심 주석 → 이은 구간 순서로 여기에 쌓입니다.'));
    return;
  }
  const grid = h('div', { class: 'v2-map', role: 'table', 'aria-label': '독해 지도' },
    h('div', { class: 'v2-map-row v2-map-head', role: 'row' },
      h('span', { role: 'columnheader' }, '사실 구절'), h('span', { role: 'columnheader' }, '해석'), h('span', { role: 'columnheader' }, '이은 구간')));
  for (const r of rows) {
    const segs = r.segments.map((seg) => {
      const owner = segmentOwner(seg);
      const x = t(seg);
      return x ? h('li', {}, owner ? `${circled(owner.number)} ` : '', x) : null;
    }).filter(Boolean);
    const dash = () => h('span', { class: 'v2-muted' }, '—');
    let fact;
    let interp;
    if (r.synthesis) {
      // 종합 행: 사실 = 묶인 주석들의 구절, 해석 = 종합 문장
      const spans = (r.from ?? []).map((a) => t(`${a}#span`)).filter(Boolean);
      fact = h('span', { role: 'cell', class: 'v2-map-fact' },
        h('span', { class: 'v2-map-kind' }, '종합'),
        spans.length ? h('ul', {}, spans.map((x) => h('li', {}, x))) : dash());
      interp = h('span', { role: 'cell', class: 'v2-map-core' }, t(r.interpretation) ?? dash());
    } else {
      // 주석 행: 해석 = 핵심 주석 + 이 문항의 덧붙임 문장
      const core = t(r.interpretation);
      const extra = t(r.extra);
      fact = h('span', { role: 'cell', class: 'v2-map-fact' },
        r.given ? h('span', { class: 'v2-map-kind is-given' }, '주어진 주석') : null,
        r.given ? h('span', { class: 'v2-map-fact-text' }, t(r.fact) ?? '') : t(r.fact) ?? '');
      interp = h('span', { role: 'cell', class: 'v2-map-core' },
        core || extra ? [core, extra ? h('span', { class: 'v2-map-extra' }, extra) : null] : dash());
    }
    grid.append(h('div', { class: `v2-map-row${r.synthesis ? ' is-syn' : ''}${r.given ? ' is-given' : ''}`, role: 'row' },
      fact, interp,
      h('span', { role: 'cell' }, segs.length ? h('ul', {}, segs) : dash())));
  }
  box.append(grid);
}

// ── 전체 그리기 ──────────────────────────────────────────

function nextStepText() {
  if (state.submitted && typeBundle) {
    return bundleStep >= typeBundle.items.length ? '결과를 확인한 뒤 묶음 결과로 가세요.' : '결과를 확인한 뒤 다음 문항으로 가세요.';
  }
  if (state.submitted) return '결과와 독해 지도를 확인하세요.';
  const found = foundIds();
  if (!found.length) return '문항을 확인한 뒤 지문에서 근거가 되는 문장을 누르세요.';
  if (ui.open && phaseOf(ui.open) === 'found') return '작업대에서 도구를 고르세요.';
  if (ui.open && phaseOf(ui.open) === 'tool') return '작업대에서 조건을 채우세요.';
  if (ui.armed) return '연결할 선지 구간을 누르세요.';
  if (E.synthesesFor(state, bundle).some((x) => x.open && !E.isSynthesisComplete(state, bundle, x.id))) return '작업대에서 종합을 채우세요.';
  return '주석을 더 찾거나, 완성한 주석을 선지 구간에 잇고 선지마다 판정과 확신도를 고르세요.';
}

function render() {
  renderFinder();
  renderPassage();
  renderBench();
  renderQuestion();
  renderMap();
  $('next-step').textContent = nextStepText();
  for (const b of document.querySelectorAll('#tabs [data-panel]')) {
    b.setAttribute('aria-pressed', b.dataset.panel === document.body.dataset.panel ? 'true' : 'false');
  }
}

function save() {
  const { answer, pending, open, order } = ui;
  const draft = state.submitted ? undefined : { answer, pending, open, order, time: Date.now() };
  try { localStorage.setItem(STORAGE_KEY, E.serialize({ ...state, draft })); }
  catch { $('storage-warning').hidden = false; }
}

function setPanel(name) {
  document.body.dataset.panel = name;
}

// ── 동작 ─────────────────────────────────────────────────

const actions = {
  guide() {
    const remaining = hints.filter(x => !isFound(x.id));
    const target = remaining.find(x => x.id === ui.guide) ?? remaining[0];
    if (!target) return;
    ui.guide = target.id;
    if (!annState(ui.guide)?.help) E.nextHint(state, bundle, ui.guide);
    // 도움 기록은 보존하되 다시 열 때는 언제나 질문부터 보여 준다.
    ui.narrow = false;
    ui.showClue = false;
    if (MOBILE.matches) setPanel('passage');
  },
  otherHint() {
    const remaining = hints.filter(x => !isFound(x.id));
    const i = remaining.findIndex(x => x.id === ui.guide);
    ui.guide = remaining[(i + 1) % remaining.length]?.id;
    actions.guide();
  },
  closeHint() { ui.guide = null; ui.narrow = false; ui.showClue = false; },
  narrow() {
    ui.narrow = true;
    E.recordRangeHelp(state, ui.guide);
  },
  showZone() {},
  jumpClue() {},
  clue() {
    if (annState(ui.guide)?.help === 1) E.nextHint(state, bundle, ui.guide);
    ui.showClue = true;
  },
  panel(el) {
    const name = el.dataset.panel;
    setPanel(document.body.dataset.panel === name && name !== 'passage' ? 'passage' : name);
  },
  sentence(el) {
    const start = Number(el.dataset.start);
    const end = Number(el.dataset.end);
    ui.selected = { start, end };
    const r = E.selectSpan(state, bundle, passageText.slice(start, end), ui.guide);
    ui.hit = r.status === 'found';
    if (ui.hit) {
      ui.open = r.annotation;
      if (r.annotation === ui.guide) actions.closeHint();
      ui.findMsg = r.already ? '이미 찾은 구절입니다. 작업대에서 이어 가세요.' : '근거 구절을 찾았습니다. 작업대에서 주석을 만드세요.';
      if (MOBILE.matches) setPanel('bench');
    } else {
      ui.findMsg = ui.guide ? '이 문장에 연결된 주석은 없습니다. 질문을 떠올리며 앞뒤 문장도 살펴보세요.'
        : '이 문장에 연결된 주석은 없습니다. 막히면 지문 위의 ‘찾기 도움’을 눌러 보세요.';
    }
  },
  open(el) {
    ui.open = ui.open === el.dataset.ann ? null : el.dataset.ann;
  },
  tool(el) {
    const id = el.dataset.ann;
    const r = E.chooseTool(state, bundle, id, el.dataset.tool);
    ui.toolWrong[id] = r.ok ? null : el.dataset.tool;
  },
  option(el) {
    answerValue(el.dataset, { valueId: el.dataset.value });
  },
  more(el) {
    ui.more[moreKey(el.dataset.ann, el.dataset.tool)] = el.getAttribute('aria-expanded') !== 'true';
  },
  orderPick(el) {
    const k = orderKey(el.dataset);
    const line = ui.order[k] ?? [];
    const v = el.dataset.value;
    ui.order[k] = line.includes(v) ? line.filter((x) => x !== v) : [...line, v];
  },
  orderReset(el) {
    ui.order[orderKey(el.dataset)] = [];
  },
  orderSubmit(el) {
    const line = ui.order[orderKey(el.dataset)] ?? [];
    if (line.length) answerValue(el.dataset, { order: [...line] });
  },
  candidate(el) {
    answerValue(el.dataset, { valueId: el.dataset.value, via: 'candidate' });
  },
  hint(el) {
    const id = el.dataset.ann;
    E.nextHint(state, bundle, id);
  },
  arm(el) {
    const id = el.dataset.src;
    ui.armed = ui.armed === id ? null : id;
    ui.linkMsg = '';
    if (ui.armed && MOBILE.matches) setPanel('question');
  },
  segment(el) {
    if (!ui.armed) { ui.linkMsg = '먼저 연결할 주석을 고르세요.'; return; }
    const r = E.toggleLink(state, bundle, ui.armed, el.dataset.seg);
    ui.linkMsg = r.ok ? (r.on ? '연결했습니다.' : '연결을 풀었습니다.') : '완성한 주석이나 종합만 연결할 수 있습니다.';
    ui.armed = null;
  },
  verdict(el) { judge(Number(el.dataset.n), { verdict: el.dataset.v }); },
  conf(el) { judge(Number(el.dataset.n), { confidence: Number(el.dataset.k) }); },
  answer(el) { ui.answer = Number(el.dataset.n); },
  submit() {
    if (ui.answer == null || state.submitted) return;
    actions.closeHint();
    ui.result = E.submit(state, bundle, ui.answer);
    ui.armed = null;
    ui.linkMsg = '';
  },
  reset() {
    if (!window.confirm('처음부터 다시 할까요? 이 문항의 기록이 지워집니다.')) return;
    try { localStorage.removeItem(STORAGE_KEY); } catch { $('storage-warning').hidden = false; }
    state = E.createSession(bundle, tools, { support: 1, mode: 'exam' });
    actions.closeHint();
    Object.assign(ui, { open: null, selected: null, findMsg: '', toolWrong: {}, armed: null, linkMsg: '', pending: {}, order: {}, more: {}, answer: null, result: null });
    setPanel('passage');
    document.querySelectorAll('.v2-pane, .v2-side').forEach(pane => { pane.scrollTop = 0; });
    window.scrollTo(0, 0);
  },
  exportRecord() {
    // 교사용 기록(G5 ③). 이 기기에 파일로만 저장한다. 외부로 보내지 않는다
    const record = E.exportRecord(state, bundle);
    downloadJSON(record, `${FILE}-record-${record.exported_at.slice(0, 10)}.json`);
  },
};

/** 이 기기에 JSON 파일로 저장한다. 외부로 보내지 않는다 */
function downloadJSON(obj, name) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** 조건(data-ann·tool·key) 또는 종합(data-syn)에 답한다 */
function answerValue(target, input) {
  if (target.syn) return E.answerSynthesis(state, bundle, target.syn, input);
  return E.answerCondition(state, bundle, target.ann, target.key, { ...input, tool: target.tool });
}

function judge(n, change) {
  const cur = { ...(state.choices[n] ?? {}), ...(ui.pending[n] ?? {}), ...change };
  if (cur.verdict && cur.confidence) {
    E.judgeChoice(state, bundle, n, cur.verdict, cur.confidence);
    delete ui.pending[n];
  } else {
    ui.pending[n] = cur;
  }
}

/** 다시 그린 뒤 같은 동작의 같은 대상에 초점을 돌려준다(키보드 사용자) */
function focusSelector(el) {
  return Object.entries(el.dataset)
    .map(([k, v]) => `[data-${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}="${CSS.escape(v)}"]`)
    .join('');
}

let feedbackTimer;
function handle(el) {
  const fn = actions[el.dataset.action];
  if (!fn) return;
  const sel = el === document.activeElement ? focusSelector(el) : null;
  const previous = state;
  fn(el);
  if (['exportRecord', 'reset'].includes(el.dataset.action) && state === previous) return;
  if (!['panel', 'reset'].includes(el.dataset.action)) save();
  render();
  if (sel) document.querySelector(sel)?.focus({ preventScroll: true });
  if (el.dataset.action === 'submit') focusResult();
  if (['guide','otherHint','narrow','showZone','clue','jumpClue'].includes(el.dataset.action)) moveToHint(el.dataset.action);
  const feedback = $('selection-feedback');
  feedback.hidden = true;
  if (el.dataset.action === 'sentence') {
    if (ui.hit) {
      document.querySelector('.v2-work')?.scrollIntoView({ block: 'start' });
    } else {
      feedback.textContent = ui.findMsg;
      feedback.hidden = false;
      clearTimeout(feedbackTimer);
      feedbackTimer = setTimeout(() => { feedback.hidden = true; }, 3200);
    }
  }
}

function focusResult() {
  const result = document.querySelector('.v2-result');
  result?.focus({ preventScroll: true });
  result?.scrollIntoView({ block: 'start' });
}

function bindEvents() {
  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-action]');
    if (!el || el.tagName === 'FORM' || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
    handle(el);
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const el = ev.target.closest('[role="button"][data-action]');
    if (!el || el.getAttribute('aria-disabled') === 'true') return;
    ev.preventDefault();
    handle(el);
  });
  document.addEventListener('submit', (ev) => {
    const form = ev.target.closest('form[data-action="keyword"]');
    if (!form) return;
    ev.preventDefault();
    const value = form.elements.keyword.value;
    if (!value.trim()) return;
    answerValue(form.dataset, { keyword: value });
    save();
    render();
  });
}

// ── 시작 ─────────────────────────────────────────────────

function showLoadMessage(...children) {
  const box = $('load-message');
  box.replaceChildren(...children);
  box.hidden = false;
}

async function main() {
  const header = document.querySelector('.v2-top');
  header.hidden = false;
  if (MODE !== 'approved') $('preview-banner').hidden = false;
  if (BUNDLE_MODE) return startBundle();
  if (MODE === 'approved') {
    const library = await getJSON('../content/catalog.json');
    if (!params.has('work') && !params.has('q')) {
      if (params.get('view') === 'practice') {
        const { bundles } = await getJSON('../content/bundles.json');
        showPractice(library, bundles, h, storageKeyOf);
      } else if (params.get('view') === 'tools') {
        const data = await getJSON('../content/tools/tool-conditions.json');
        showTools(data.tools, h, params.get('tool'));
      } else showLibrary(library, h, storageKeyOf);
      header.hidden = true;
      return;
    }
    currentWork = library.find(w => w.work === params.get('work'));
    if (!currentWork || !/^\d{1,2}$/.test(params.get('q') ?? '') || !currentWork.questions.includes(QNO)) {
      return showLoadMessage(h('h2', {}, '목록에 없는 문항입니다.'), h('a', { href: './' }, '학습할 작품 고르기'));
    }
  }
  return startQuestion();
}

// ── 유형 묶음(W5-2) ──────────────────────────────────────

const GRADE_LABEL = { insufficient: '자료 부족', caution: '주의', stable: '안정' }; // LEARNING_MODEL 3-5 의 이름
const POINT_LABEL = { find: '발굴', tool: '선택', complete: '완성', apply: '연결·적용' };

const itemTitle = (it) => `${works?.works?.[it.work]?.title ?? it.work} ${it.q}번`;

function bundleError(message) {
  showLoadMessage(h('h2', {}, message));
}

async function startBundle() {
  if (!BUNDLE_ID) return bundleError('묶음을 찾을 수 없습니다');
  let catalog;
  try {
    [catalog, tools, works] = await Promise.all([
      getJSON('../content/bundles.json'),
      getJSON('../content/tools/tool-conditions.json'),
      getJSON('../content/works.json'),
    ]);
  } catch {
    return bundleError('묶음 자료를 읽지 못했습니다');
  }
  const found = catalog?.bundles && Object.hasOwn(catalog.bundles, BUNDLE_ID) ? catalog.bundles[BUNDLE_ID] : null;
  const items = Array.isArray(found?.items) ? found.items : [];
  if (!items.length || !items.every((it) => ID_RE.test(it.work ?? '') && Number.isInteger(it.q) && it.q > 0 && it.q < 100)) {
    return bundleError('묶음을 찾을 수 없습니다');
  }
  typeBundle = found;
  const back = document.querySelector('.home-link');
  back.href = '?view=practice#' + BUNDLE_ID;
  back.textContent = '← 묶음 목록';
  document.body.classList.add('v2-bundle-mode');

  if (params.get('view') === 'summary') return startSummary();

  let step;
  if (params.has('step')) {
    const raw = params.get('step') ?? '';
    step = /^[0-9]{1,2}$/.test(raw) ? Number(raw) : 0;
    if (step < 1 || step > items.length) {
      renderBundleBar(0);
      return bundleError('묶음에 없는 문항입니다');
    }
  } else {
    // 단계를 주지 않으면 아직 제출하지 않은 첫 문항. 모두 제출했으면 묶음 결과
    const parts = await loadParts();
    if (!parts) return undefined;
    const next = parts.findIndex((p) => !p.state.submitted);
    if (next < 0) {
      history.replaceState(null, '', bundleHref({ view: 'summary' }));
      return renderSummary(parts);
    }
    step = next + 1;
    history.replaceState(null, '', bundleHref({ step }));
  }

  bundleStep = step;
  const item = items[step - 1];
  WORK = item.work;
  QNO = item.q;
  FILE = `${WORK}-q${QNO}`;
  STORAGE_KEY = storageKeyOf(WORK, QNO);
  renderBundleBar(step);
  return startQuestion();
}

/** 묶음 진행 줄: '유형 묶음 · 유형 이름 · 1/2'와 문항·결과로 가는 고리 */
function renderBundleBar(step) {
  const bar = $('bundle-bar');
  const n = typeBundle.items.length;
  const where = step ? `${step}/${n}` : '결과';
  const links = typeBundle.items.map((it, i) => h('li', {},
    h('a', { href: bundleHref({ step: i + 1 }), 'aria-current': step === i + 1 ? 'page' : null }, `${i + 1}. ${itemTitle(it)}`)));
  links.push(h('li', {}, h('a', { href: bundleHref({ view: 'summary' }), 'aria-current': step === 0 ? 'page' : null }, '묶음 결과')));
  bar.replaceChildren(
    h('p', { class: 'v2-bundle-where' }, `유형 묶음 · ${typeBundle.type_label ?? typeBundle.type ?? ''} · ${where}`),
    h('ol', { class: 'v2-bundle-steps' }, links));
  bar.hidden = false;
}

/** 묶음의 모든 문항 데이터와 저장 상태. 저장본이 없거나 맞지 않으면 새 세션(제출 안 함)으로 센다 */
async function loadParts() {
  let bundles;
  try {
    bundles = await Promise.all(typeBundle.items.map((it) => getJSON(sourceOf(`${it.work}-q${it.q}`))));
  } catch {
    bundleError(MODE === 'approved' ? '묶음 문항의 승인된 학습 데이터가 없습니다' : '묶음 문항의 학습 데이터를 읽지 못했습니다');
    return null;
  }
  return bundles.map((b, i) => {
    const it = typeBundle.items[i];
    let saved = null;
    try {
      const raw = localStorage.getItem(storageKeyOf(it.work, it.q));
      if (raw) saved = E.restore(raw, b);
    } catch { saved = null; }
    return { bundle: b, state: saved ?? E.createSession(b, tools, { support: 1, mode: 'exam' }) };
  });
}

async function startSummary() {
  const parts = await loadParts();
  if (!parts) return;
  renderSummary(parts);
}

const toolLabel = (no) => {
  const x = tools?.tools?.find((tl) => tl.no === no);
  return x ? `${no} ${x.name}` : String(no);
};

function renderSummary(parts) {
  $('next-step').hidden = false;
  bundleStep = 0;
  renderBundleBar(0);
  const typeLabel = typeBundle.type_label ?? typeBundle.type ?? '';
  $('work-title').textContent = '유형 묶음 결과';
  $('work-sub').textContent = typeLabel;
  document.title = `유형 묶음 결과 — 센토어의 국어 영역 2.0`;
  $('next-step').textContent = '선지 판정과 도구별 기록을 확인하세요. 도구 이름을 누르면 개념을 복습할 수 있습니다.';
  document.querySelector('.v2-top .actions').hidden = true;

  const sum = E.bundleSummary(parts);
  const box = $('summary');
  box.replaceChildren();

  // 문항
  box.append(h('section', { class: 'v2-sum-block', 'aria-labelledby': 'h-sum-q' },
    h('h2', { id: 'h-sum-q' }, '문항'),
    h('ol', { class: 'v2-sum-questions' }, sum.questions.map((q, i) => {
      const it = typeBundle.items[i];
      const status = !q.submitted ? '제출 안 함' : q.correct ? '제출함 · 정답' : '제출함 · 오답';
      return h('li', {},
        h('span', { class: 'v2-sum-qtitle' }, itemTitle(it)),
        h('span', { class: `v2-sum-qstate${q.submitted ? (q.correct ? ' is-correct' : ' is-wrong') : ''}` }, status),
        h('a', { href: bundleHref({ step: i + 1 }) }, q.submitted ? '문항 다시 보기' : '문항 풀러 가기'));
    }))));

  // 도구별 실패 지점
  const toolBlock = h('section', { class: 'v2-sum-block', 'aria-labelledby': 'h-sum-tools' }, h('h2', { id: 'h-sum-tools' }, '도구별 실패 지점'));
  if (!sum.tools.length) {
    toolBlock.append(h('p', { class: 'v2-muted' }, '제출한 문항이 아직 없습니다.'));
  } else {
    // 판정을 도구 바로 뒤에 둔다: 좁은 화면에서 표를 밀지 않아도 판정이 보이게(W6-1 결함 D2)
    const head = h('tr', {}, h('th', { scope: 'col' }, '도구'), h('th', { scope: 'col' }, '판정'), h('th', { scope: 'col' }, '나온 문항'),
      ...['find', 'tool', 'complete', 'apply'].map((p) => h('th', { scope: 'col', class: 'v2-num-col' }, POINT_LABEL[p])));
    const rows = sum.tools.map((r) => h('tr', { class: `is-${r.grade}` },
      h('th', { scope: 'row' }, r.tool === 'unknown' ? toolLabel(r.tool) :
        h('a', { href: '?view=tools&tool=' + r.tool, target: '_blank', rel: 'noopener' }, toolLabel(r.tool))),
      h('td', {},
        h('span', { class: `v2-grade is-${r.grade}` }, GRADE_LABEL[r.grade] ?? r.grade),
        r.grade === 'caution' && r.repeated.length
          ? h('span', { class: 'v2-grade-why' }, `반복: ${r.repeated.map((p) => POINT_LABEL[p]).join(', ')}`) : null),
      h('td', {}, `${r.questions.length}문항`),
      ...['find', 'tool', 'complete', 'apply'].map((p) => h('td', { class: `v2-num-col${r.repeated.includes(p) ? ' is-repeated' : ''}` }, String(r.points[p] ?? 0)))));
    toolBlock.append(h('div', { class: 'v2-sum-scroll', role: 'region', tabindex: '0', 'aria-label': '도구별 실패 지점 표' },
      h('table', { class: 'v2-table v2-sum-table' }, h('thead', {}, head), h('tbody', {}, rows))));
  }
  toolBlock.append(h('ul', { class: 'v2-sum-rule' },
    h('li', {}, h('strong', {}, '자료 부족'), ' 이 도구를 사용한 제출 문항이 2개 미만입니다.'),
    h('li', {}, h('strong', {}, '주의'), ' 2개 이상의 문항에서 같은 단계에 어려움이 있었습니다.'),
    h('li', {}, h('strong', {}, '안정'), ' 2개 이상의 문항에서 같은 단계의 어려움이 반복되지 않았습니다.'),
    h('li', {}, '제출한 문항만 셉니다.'),
    h('li', {}, '완성은 꼭 채워야 하는 칸에서 다시 판단이 나온 횟수만 셉니다. 검토 필요로 저장된 입력은 세지 않습니다.'),
    h('li', {}, '연결·적용은 근거를 하나도 잇지 않은 선지 구간, 틀린 판정을 셉니다. 한 구간에 근거가 여럿이면 하나만 이어도 됩니다.')));
  toolBlock.append(h('p', { class: 'v2-muted' }, `어느 주석을 찾다 놓쳤는지 모르는 발굴 실패 ${sum.unknown.find}회`));
  if (sum.unknown.apply) toolBlock.append(h('p', { class: 'v2-muted' }, `어느 도구인지 정하지 못한 연결·적용 실패 ${sum.unknown.apply}회`));
  box.append(toolBlock);

  // 확신도
  const c = sum.confidence;
  box.append(h('section', { class: 'v2-sum-block', 'aria-labelledby': 'h-sum-conf' },
    h('h2', { id: 'h-sum-conf' }, '확신도'),
    h('p', {}, `판정한 선지 ${c.judged}개 가운데`),
    h('ul', { class: 'v2-sum-conf' },
      h('li', {}, `확신 3으로 틀린 판정 ${c.sure_wrong}`),
      h('li', {}, `확신 1로 맞힌 판정 ${c.unsure_right}`))));

  // 동작
  box.append(h('div', { class: 'v2-sum-actions' },
    h('a', { href: '?view=practice#' + BUNDLE_ID, class: 'editorial-primary' }, '다른 묶음 고르기'),
    h('button', { type: 'button', class: 'editorial-primary', dataset: { sumAction: 'exportBundle' } }, '묶음 기록 내보내기'),
    h('button', { type: 'button', class: 'v2-small', dataset: { sumAction: 'resetBundle' } }, '묶음 처음부터 다시 하기')));

  box.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-sum-action]');
    if (!el) return;
    if (el.dataset.sumAction === 'exportBundle') {
      const record = E.exportBundleRecord(BUNDLE_ID, parts);
      downloadJSON(record, `centaur-bundle-${BUNDLE_ID}-${record.exported_at.slice(0, 10).replace(/-/g, '')}.json`);
    } else if (el.dataset.sumAction === 'resetBundle') {
      if (!window.confirm(`묶음을 처음부터 다시 할까요? 이 묶음의 문항 ${typeBundle.items.length}개 기록이 모두 지워집니다.`)) return;
      for (const it of typeBundle.items) {
        try { localStorage.removeItem(storageKeyOf(it.work, it.q)); } catch { /* 무시 */ }
      }
      location.assign(bundleHref({ step: 1 }));
    }
  });
  box.hidden = false;
}

// ── 문항 하나 열기 ───────────────────────────────────────

async function startQuestion() {
  try {
    bundle = await getJSON(sourceOf(FILE));
  } catch {
    if (MODE === 'approved') showLoadMessage(h('h2', {}, '승인된 학습 데이터가 없습니다'));
    else if (MODE === 'review') {
      showLoadMessage(h('h2', {}, '검수 중인 학습 데이터가 아직 없습니다'),
        h('p', {}, h('a', { href: `?work=${WORK}&q=${QNO}&preview=example` }, '예시 데이터로 미리 보기')));
    } else showLoadMessage(h('h2', {}, '예시 데이터를 읽지 못했습니다'));
    return;
  }

  let extracted, bracketCatalog;
  try {
    [tools, works, extracted, bracketCatalog] = await Promise.all([
      tools ?? getJSON('../content/tools/tool-conditions.json'),
      works ?? getJSON('../content/works.json'),
      getJSON(`../content/extracted/${encodeURIComponent(bundle.work)}.json`),
      getJSON('../content/brackets.json').catch(() => null), // 괄선이 없어도 문항은 연다
    ]);
  } catch {
    showLoadMessage(h('h2', {}, '지문이나 도구 자료를 읽지 못했습니다'));
    return;
  }

  index = E.indexBundle(bundle);
  title = works.works?.[bundle.work]?.title ?? bundle.work;
  $('work-title').textContent = `${title} ${bundle.question.number}번`;
  $('work-sub').textContent = currentWork ? `${currentWork.author} · ${currentWork.year}학년도 ${currentWork.exam}` : '수능 실전 모드';
  if (currentWork) {
    const bar = $('bundle-bar');
    bar.setAttribute('aria-label', '같은 작품 문항');
    bar.replaceChildren(h('span', { class: 'v2-bundle-where' }, '같은 작품'),
      h('ol', { class: 'v2-bundle-steps' }, currentWork.questions.map(n =>
        h('li', {}, h('a', { href: questionHref(WORK, n), 'aria-current': n === QNO ? 'page' : null }, n + '번')))));
    bar.hidden = false;
  }
  document.title = `${title} ${bundle.question.number}번 — 센토어의 국어 영역 2.0`;

  // 지문: 문항 범위의 구간 prose 만(label·position·source·highlights 는 쓰지 않는다)
  const order = bundle.question.scope?.passage_segments ?? [];
  const scope = bundle.question.scope;
  if (scope?.kind === '지정 구간' && scope.label) $('h-passage').textContent = '지문 · ' + scope.label;
  passageText = order
    .map((o) => extracted.segments.find((sg) => sg.order === o)?.prose)
    .filter((x) => typeof x === 'string')
    .join('\n')
    .normalize('NFC');
  locate = makeLocator(passageText);
  sentences = splitSentences(passageText);
  hints = searchHints(bundle, index, sentences, locate);
  // 괄선: 작품 지문 전체(모든 구간)에서 첫 구절과 끝 구절을 찾고, 이 문항에 보이는 구간 부분만 남긴다.
  // 괄선이 두 구간에 걸치고 문항이 한 구간만 보이면 보이는 쪽만 그린다
  const list = bracketCatalog?.works && Object.hasOwn(bracketCatalog.works, bundle.work) ? bracketCatalog.works[bundle.work] : [];
  const allSegs = [...extracted.segments].filter((sg) => typeof sg.prose === 'string').sort((x, y) => x.order - y.order);
  const full = allSegs.map((sg) => sg.prose).join('\n').normalize('NFC');
  const fullCompact = buildCompact(full);
  const findIn = (text) => {
    const n = E.normalizeSpan(text);
    const k = n ? fullCompact.str.indexOf(n) : -1;
    return k < 0 ? null : { start: fullCompact.map[k], end: fullCompact.map[k + n.length - 1] + 1 };
  };
  // 보이는 구간마다 전체 지문에서의 시작 위치와 화면 지문에서의 시작 위치
  const shown = [];
  { let fullAt = 0; const fullStart = new Map();
    for (const sg of allSegs) { fullStart.set(sg.order, fullAt); fullAt += sg.prose.normalize('NFC').length + 1; }
    let at = 0;
    for (const o of order) {
      const sg = allSegs.find((x) => x.order === o);
      if (!sg) continue;
      const len = sg.prose.normalize('NFC').length;
      shown.push({ from: fullStart.get(o), to: fullStart.get(o) + len, at });
      at += len + 1;
    } }
  brackets = (Array.isArray(list) ? list : []).flatMap((b) => {
    if (!/^\[[A-Z]\]$/.test(b?.label ?? '')) return [];
    const p = findIn(b.first);
    const q = findIn(b.last);
    if (!p || !q || p.start >= q.end) return [];
    const parts = shown.filter((x) => x.from < q.end && x.to > p.start)
      .map((x) => ({ label: b.label, start: x.at + Math.max(p.start, x.from) - x.from, end: x.at + Math.min(q.end, x.to) - x.from }));
    // 이어지는 구간 조각은 하나로 합친다(화면에서 줄바꿈 한 글자만 사이에 있다)
    return parts.reduce((acc, x) => { const l = acc.at(-1); if (l && x.start <= l.end + 1) l.end = x.end; else acc.push(x); return acc; }, []);
  });

  // 엔진 판·작품·문항이 다른 저장본(예: engine/0)은 restore 가 null 을 준다. 그때는 알리지 않고 새로 시작한다.
  // 예전 저장본은 첫 저장 때 덮어쓴다.
  let saved = null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) saved = E.restore(raw, bundle);
  } catch { saved = null; }
  state = saved ?? E.createSession(bundle, tools, { support: 1, mode: 'exam' });
  if (saved?.draft && !saved.submitted) {
    const { answer, pending, open, order } = saved.draft;
    if (bundle.choices.some(c => c.number === answer)) ui.answer = answer;
    if (annotationById(open)) ui.open = open;
    ui.pending = pending ?? {};
    ui.order = order ?? {};
  }
  delete state.draft;
  state.support = 1; // W3: 지원 수준 1 고정

  if (state.submitted) {
    // 결과 화면을 다시 그린다. evaluate 는 상태와 기록을 바꾸지 않는다
    ui.answer = state.submitted.choice;
    ui.result = E.evaluate(state, bundle, state.submitted.choice);
  }

  setPanel(state.submitted ? 'question' : 'passage');

  document.querySelector('.v2-top .actions').hidden = false;
  $('next-step').hidden = false;
  $('app').hidden = false;
  $('tabs').hidden = false;
  bindEvents();
  render();
  if (state.submitted) focusResult();
  const syncHeight = () => document.body.style.setProperty('--v2-top', $('app').offsetTop + 'px');
  syncHeight();
  const observer = new ResizeObserver(syncHeight);
  document.querySelectorAll('.v2-top, #bundle-bar, #next-step, #storage-warning').forEach(el => observer.observe(el));
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
}

main().catch(error => {
  console.error(error);
  showLoadMessage(h('h2', {}, '학습 자료를 불러오지 못했습니다.'),
    h('a', { href: location.href }, '다시 시도'), ' · ', h('a', { href: './' }, '작품 목록'));
});
