import { restore } from './engine/engine.mjs';

const $ = id => document.getElementById(id);
export const questionHref = (work, q) => `?work=${work}&q=${q}`;
const labels = { all: '전체', new: '미시작', doing: '풀이 중', wrong: '오답', right: '정답' };

export function progressOf(raw, work, q) {
  if (!raw) return { status: 'new' };
  try {
    const s = restore(raw, { work, question: { number: q } });
    if (!s || !Array.isArray(s.events)) return { status: 'new' };
    const status = s.submitted ? (s.submitted.correct ? 'right' : 'wrong')
      : s.events.length || s.draft?.answer || Object.keys(s.draft?.pending ?? {}).length ||
        Object.values(s.draft?.order ?? {}).some(line => line.length) ? 'doing' : 'new';
    return { status, time: s.draft?.time ?? 0 };
  } catch { return { status: 'new' }; }
}

export function showLibrary(works, h, storageKey) {
  const items = works.flatMap(w => w.questions.map(q => ({ ...w, q, href: questionHref(w.work, q) })));
  const search = $('search'), year = $('year');
  const years = [...new Set(works.map(w => w.year))];
  for (const y of years) year.add(new Option(y + '학년도', y));
  $('edition').textContent = `${years.at(-1)}–${years[0]}학년도  /  수능 · 모의평가`;
  const params = new URLSearchParams(location.search);
  search.value = params.get('search') ?? '';
  year.value = years.includes(params.get('year')) ? params.get('year') : '';
  let filter = Object.hasOwn(labels, params.get('status')) ? params.get('status') : 'all';
  const simplify = s => s.replace(/\s/g, '').toLowerCase();
  const done = i => ['right', 'wrong'].includes(i.status);
  function draw() {
    const matches = items.filter(i => (!year.value || year.value === i.year) &&
      simplify([i.title, i.author, i.year + '학년도', i.exam, i.exam.replace('모평', '모의평가'), i.q + '번'].join(' ')).includes(simplify(search.value)));
    const selected = matches.filter(i => filter === 'all' || i.status === filter);
    const cards = [];
    for (const w of works) {
      const qs = selected.filter(i => i.work === w.work);
      if (!qs.length) continue;
      const n = items.filter(i => w.work === i.work && done(i)).length;
      cards.push(h('article', { class: 'work-card' },
        h('div', { class: 'work-meta' }, `${w.year}학년도 ${w.exam}`, h('span', {}, `${n} / ${w.questions.length} 제출`)),
        h('h3', {}, w.title), h('p', {}, w.author),
        h('div', { class: 'work-qs' }, qs.map(i => h('a', {
          class: 'q-' + i.status, href: i.href, 'aria-label': `${i.title} ${i.q}번 ${labels[i.status]}`,
        }, i.q + '번', i.status === 'new' ? null : h('small', {}, labels[i.status]))))));
    }
    $('count').textContent = `${cards.length}작품 · ${selected.length}문항`;
    $('work-list').replaceChildren(...cards);
    if (!cards.length) {
      const reset = h('button', { type: 'button', class: 'v2-small' }, '전체 문항 보기');
      reset.onclick = () => { search.value = year.value = ''; filter = 'all'; update(); search.focus(); };
      $('work-list').append(h('div', { class: 'empty' }, h('p', {}, '조건에 맞는 문항이 없습니다.'), reset));
    }
    for (const button of $('statuses').children) button.setAttribute('aria-pressed', String(filter === button.value));
  }
  function update() {
    const p = new URLSearchParams();
    if (search.value) p.set('search', search.value);
    if (year.value) p.set('year', year.value);
    if (filter !== 'all') p.set('status', filter);
    history.replaceState(null, '', p.size ? '?' + p : './');
    draw();
  }
  for (const [value, label] of Object.entries(labels)) {
    const button = h('button', { type: 'button', value }, label);
    button.onclick = () => { filter = value; update(); };
    $('statuses').append(button);
  }
  function refresh() {
    for (const i of items) {
      let raw;
      try { raw = localStorage.getItem(storageKey(i.work, i.q)); }
      catch { $('storage-warning').hidden = false; }
      Object.assign(i, progressOf(raw, i.work, i.q));
    }
    const n = items.filter(done).length;
    $('progress').textContent = `${n} / ${items.length}문항 제출`;
    $('meter').max = items.length;
    $('meter').value = n;
    const recent = items.filter(i => i.status === 'doing').sort((a,b) => b.time - a.time)[0];
    const next = recent ?? items.find(i => i.status === 'new') ?? items.find(i => i.status === 'wrong') ?? items[0];
    const action = recent ? '이어 풀기' : n === items.length ? '복습하기' : n ? '다음 문항' : '시작하기';
    $('resume').textContent = `${n || recent ? action : '기출 풀기'}  ·  ${next.title} ${next.q}번  →`;
    $('resume').href = next.href;
    draw();
  }
  search.oninput = year.onchange = update;
  window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
  window.addEventListener('storage', refresh);
  refresh();
  document.title = '현대소설 기출 학습 — 센토어의 국어 영역';
  $('library').hidden = false;
  if (location.hash === '#works') $('works').scrollIntoView();
}
