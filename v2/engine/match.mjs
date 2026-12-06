// 핵심어 규칙 매칭 (W4-1). AI 없음.
//
// 목표(DEV_PLAN W4-1): 표현 정규화(띄어쓰기, 조사, 동의 표현)와 허용 표현 사전으로
// 승인 값·사전 등록 오판·해당 없음을 가른다. 맞는 것이 없으면 후보 2~3개를 보여 학생이 고르게 한다.
//
// 오승인(틀린 입력을 승인 값으로 확정)을 가장 나쁜 실패로 본다(AI_BOUNDARY 1절, G4 ①).
// - 정규화는 공백·문장 부호 제거와 끝 조사 하나 떼기뿐이다. 어미 변화는 다루지 않는다.
// - 동의 표현은 데이터의 accept 목록에만 있다. 코드는 동의어를 만들지 않는다.
// - 일치는 정규화한 문자열 전체가 같을 때만이다. 부분 일치는 쓰지 않는다(부정 표현 "~가 아니다" 방지, G1 검토 C1).
// - 승인 값과 오판에 동시에 맞거나, 서로 다른 값 여럿에 맞으면 확정하지 않는다.

const TBD = '[TBD]';

// 끝에서 떼어 볼 조사. 긴 것부터 본다. 뗀 뒤 2자 이상 남을 때만 뗀다('평가' → '평' 방지).
const PARTICLES = ['으로서', '으로써', '에게서', '이라고', '으로', '에게', '에서', '라고', '처럼', '까지', '부터', '이랑',
  '은', '는', '이', '가', '을', '를', '의', '에', '로', '와', '과', '도', '만'];
// 가운뎃점은 세 글자를 모두 지운다: · (U+00B7), ․ (U+2024, 정본 "8․15"), ㆍ (U+318D, 정본 "8ㆍ15")
const PUNCT = /[\s.,!?;:'"‘’“”·․ㆍ…~()\[\]〈〉「」『』-]/g;

/** 공백과 문장 부호를 지운다 */
export function squash(s) {
  return String(s ?? '').normalize('NFC').replace(PUNCT, '');
}

/** 정규화한 형태들: 원형과, 끝 조사 하나를 뗀 형태 */
export function forms(s) {
  const base = squash(s);
  const out = new Set(base ? [base] : []);
  for (const p of PARTICLES) {
    if (base.endsWith(p) && base.length - p.length >= 2) { out.add(base.slice(0, -p.length)); break; }
  }
  return out;
}

const live = (v) => v.label !== TBD;
const acceptForms = (v) => {
  const set = new Set();
  for (const a of [v.label, ...(v.accept ?? [])]) if (a && a !== TBD) for (const f of forms(a)) set.add(f);
  return set;
};

/**
 * 조건 하나에 대한 핵심어 판정.
 * @param {{approved: object[], misjudgments: object[]}} condition 문항 묶음의 conditions[] 하나
 * @param {string} input 학생 입력
 * @returns {{status: 'approved'|'misjudgment'|'none', valueId?: string, reason?: string}}
 *   none 은 '해당 없음'이다. 화면은 후보 제시(candidates)로 넘기고, 거기서도 정해지지 않으면 검토 필요로 저장한다.
 */
export function matchKeyword(condition, input) {
  const mine = forms(input);
  if (mine.size === 0) return { status: 'none', reason: 'empty' };
  const hits = (list) => list.filter(live).filter((v) => { const f = acceptForms(v); return [...mine].some((x) => f.has(x)); });
  const ap = hits(condition.approved);
  const mj = hits(condition.misjudgments);
  if (ap.length && mj.length) return { status: 'none', reason: 'both' };
  if (ap.length > 1 || mj.length > 1) return { status: 'none', reason: 'several' };
  if (ap.length === 1) return { status: 'approved', valueId: ap[0].id };
  if (mj.length === 1) return { status: 'misjudgment', valueId: mj[0].id };
  return { status: 'none', reason: 'unlisted' };
}

function hash(s) {
  let h = 2166136261;
  for (const ch of s) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h;
}

/**
 * 맞는 것이 없을 때 보여 줄 후보 2~3개의 식별자.
 * 사전 등록 오판이 하나도 없으면 후보를 내지 않는다(승인 값만 보여 주면 선택지 추측이 된다. LEARNING_MODEL 3-8, AI_BOUNDARY 2절).
 * 승인 값 1개 이상과 오판 1개 이상을 넣고, 순서는 식별자에서 정해지는 결정론적 순서다.
 * 화면은 식별자를 보이지 않고 label만 보인다(식별자의 .v/.m이 정답을 드러낸다. G1 검토 C5).
 */
export function candidates(condition, max = 3) {
  const ap = condition.approved.filter(live);
  const mj = condition.misjudgments.filter(live);
  if (!ap.length || !mj.length) return [];
  const byHash = (x, y) => hash(x.id) - hash(y.id) || (x.id < y.id ? -1 : 1);
  const pick = [ap.sort(byHash)[0], mj.sort(byHash)[0]];
  const rest = [...ap.slice(1), ...mj.slice(1)].sort(byHash);
  while (pick.length < max && rest.length) pick.push(rest.shift());
  return pick.map((v) => v.id).sort((x, y) => hash(x) - hash(y) || (x < y ? -1 : 1));
}
