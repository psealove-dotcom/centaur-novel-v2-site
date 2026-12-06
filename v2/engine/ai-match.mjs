// AI 후보 매칭의 계약과 서버 쪽 검사 (W4-2 준비). 실제 모델 호출은 넣지 않았다.
//
// 계약(DEV_PLAN W4-2, docs/AI_BOUNDARY.md 2절 ③)
//   입력: 학생 문장 + 이 조건의 후보 목록
//   출력: 후보 중 하나의 표지(token) 또는 none
// 서버가 지키는 것
//   - 모델에는 식별자 대신 무작위가 아닌 중립 표지(c1, c2, …)를 넘긴다. 식별자의 .v/.m 이 승인·오판을 드러내기 때문이다(G1 검토 C5).
//   - 후보 순서는 승인·오판이 섞이도록 식별자 해시로 정한다. 모델에 어느 쪽이 승인 값인지 알리지 않는다.
//   - 모델 출력은 표지 하나 또는 none 만 받는다. 그 밖의 모든 출력(문장, 식별자, 여러 표지, 형식 오류, 예외, 시간 초과)은 none 이다.
//   - 결과는 식별자로만 돌려준다. 확정은 엔진 ④(answerCondition)와 학생 확인을 거친다. 이 모듈은 아무것도 확정하지 않는다.
// 학생 입력의 외부 전송은 공개 범위·개인정보 확인 전에는 하지 않는다(DEV_PLAN 11절). 지금은 합성 입력 시험용이다.

const TBD = '[TBD]';

function hash(s) {
  let h = 2166136261;
  for (const ch of s) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h;
}

/**
 * 모델에 보낼 요청과, 서버만 갖는 표지 → 식별자 표를 만든다.
 * 오판이 등록되지 않은 조건은 요청하지 않는다(승인 값만 후보로 주면 관대한 매칭이 된다).
 * @returns {{request: {input: string, candidates: {token: string, label: string}[]}, table: Map<string,string>} | null}
 */
export function buildRequest(condition, input) {
  const live = (v) => v.label && v.label !== TBD;
  const ap = condition.approved.filter(live);
  const mj = condition.misjudgments.filter(live);
  const text = String(input ?? '').normalize('NFC').trim().slice(0, 200);
  if (!ap.length || !mj.length || !text) return null;
  const items = [...ap, ...mj].sort((x, y) => hash(x.id) - hash(y.id) || (x.id < y.id ? -1 : 1));
  const table = new Map();
  const candidates = items.map((v, i) => { const token = `c${i + 1}`; table.set(token, v.id); return { token, label: v.label }; });
  return { request: { input: text, candidates }, table };
}

/**
 * 모델 출력을 검사한다. 허용 형식: 표지 하나("c2") 또는 "none". 앞뒤 공백만 허용한다.
 * JSON 으로 {"choice": "c2"} 를 주는 경우도 받는다. 그 밖은 모두 none.
 * @returns {{valueId: string|null, reason: string}}
 */
export function parseResponse(raw, table) {
  let s = raw;
  if (typeof s !== 'string') return { valueId: null, reason: 'not_string' };
  s = s.trim();
  if (s.startsWith('{')) {
    try { const o = JSON.parse(s); s = typeof o?.choice === 'string' && Object.keys(o).length === 1 ? o.choice.trim() : ''; } catch { return { valueId: null, reason: 'bad_json' }; }
  }
  if (s === 'none') return { valueId: null, reason: 'none' };
  if (!/^c[0-9]{1,2}$/.test(s)) return { valueId: null, reason: 'format' };
  const id = table.get(s);
  return id ? { valueId: id, reason: 'ok' } : { valueId: null, reason: 'out_of_list' };
}

/**
 * 한 번의 매칭. model 은 (request) => Promise<string> 인 함수다(실제 호출, 시험용 가짜 모두 이 모양).
 * @returns {Promise<{valueId: string|null, reason: string, needsConfirmation: boolean}>}
 *   valueId 가 있어도 학생 확인 전에는 확정하지 않는다(needsConfirmation 은 항상 true).
 */
export async function aiMatch(condition, input, model, { timeoutMs = 4000 } = {}) {
  const built = buildRequest(condition, input);
  if (!built) return { valueId: null, reason: 'not_eligible', needsConfirmation: true };
  let raw;
  try {
    raw = await Promise.race([
      Promise.resolve().then(() => model(built.request)),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), timeoutMs)),
    ]);
  } catch (e) {
    return { valueId: null, reason: e?.message === 'timeout' ? 'timeout' : 'error', needsConfirmation: true };
  }
  return { ...parseResponse(raw, built.table), needsConfirmation: true };
}
