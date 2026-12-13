import { progressOf } from './library.js';

const types = [
  ['A', '위치 지정형', '발문이 지정한 구간이나 기호를 찾아 앞뒤 맥락과 연결하세요.'],
  ['B', '위치 탐색형', '발문이 묻는 인물이나 사건을 확인하고, 필요한 근거를 지문에서 직접 찾으세요.'],
  ['C', '〈보기〉 감상', '보기나 학습 활동에서 기준을 먼저 읽고, 그 기준이 적용되는 구절을 찾으세요.'],
];

function page(h, heading, intro, ...children) {
  const main = document.getElementById('library');
  const practice = heading === '유형 묶음 연습';
  document.title = heading + ' — 센토어의 국어 영역';
  main.replaceChildren(h('header', { class: 'library-top' },
    h('a', { href: './' }, '← 작품 목록'),
    h('a', { href: practice ? '?view=tools' : '?view=practice' }, practice ? '개념 도구 상자 →' : '유형 묶음 연습 →')),
  h('section', { class: 'hub-intro' }, h('h1', {}, heading), h('p', { class: 'lead' }, intro)),
  ...children);
  main.hidden = false;
  document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

export function showPractice(library, bundles, h, storageKey) {
  const titles = new Map(library.map(w => [w.work, w.title]));
  const all = Object.entries(bundles);
  const total = all.reduce((n, [, b]) => n + b.items.length, 0);
  const nav = h('nav', { class: 'hub-links', 'aria-label': '유형 선택' });
  const rows = [];
  const sections = types.map(([type, name, guide]) => {
    const list = all.filter(([,b]) => b.type === type);
    const n = list.reduce((sum, [, b]) => sum + b.items.length, 0);
    nav.append(h('a', { href: '#type-' + type }, type + ' ' + name, h('small', {}, ' ' + n + '문항')));
    const cards = list.map(([id, b], index) => {
      const url = '?bundle=' + id;
      const progress = h('span');
      const start = h('a', { class: 'set-start', href: url });
      const links = b.items.map(({work, q}, i) => h('a', { href: url + '&step=' + (i+1) },
        titles.get(work) + ' ' + q + '번', h('small')));
      rows.push(() => {
        let done = 0, active = false;
        b.items.forEach(({work, q}, i) => {
          let raw;
          try { raw = localStorage.getItem(storageKey(work, q, id)); }
          catch { document.getElementById('storage-warning').hidden = false; }
          const { status } = progressOf(raw, work, q);
          if (['right','wrong'].includes(status)) done++;
          if (status === 'doing') active = true;
          links[i].lastChild.textContent = { new: '', doing: '풀이 중', right: '정답', wrong: '오답' }[status];
          links[i].className = 'q-' + status;
        });
        progress.textContent = done + ' / ' + b.items.length + ' 제출';
        start.textContent = done === b.items.length ? '결과 보기 →' : active || done ? '이어 풀기 →' : '묶음 시작 →';
      });
      return h('article', { class: 'work-card set', id },
        h('div', {class:'work-meta'}, type + String(index+1).padStart(2, '0'), progress),
        h('h3', {}, b.type_label.split(' · ').at(-1)),
        h('div', { class: 'set-items' }, links), start);
    });
    return h('section', { class: 'hub-section', id: 'type-' + type },
      h('h2', {}, type + '　' + name), h('p', {}, guide), h('div', { class: 'hub-grid' }, cards));
  });
  const refresh = () => rows.forEach(fn => fn());
  refresh();
  window.addEventListener('pageshow', refresh);
  window.addEventListener('storage', refresh);
  page(h, '유형 묶음 연습', all.length + '묶음 · ' + total + '문항　서로 다른 작품을 이어 풀고 같은 단계에서 어려움이 반복되는지 확인하세요.',
    nav, h('p', { class: 'hub-note' }, '작품별 풀이와 묶음의 진도는 따로 저장됩니다. 보기와 지정 구간이 함께 나오면 C에서 연습합니다.'),
    ...sections);
}

export function showTools(tools, h, selected) {
  const external = h('a', { class: 'tool-source', href: 'https://seoksan-novel-toolbox.netlify.app/pages/toolbox#concepts',
    target: '_blank', rel: 'noopener noreferrer' }, '기존 독해 도구 상자에서 예시 보기 ↗');
  const nav = h('nav', { class: 'hub-links', 'aria-label': '개념 학습' },
    h('a', { href: '#cards' }, '개념 카드 ' + tools.length), h('a', { href: '#recall' }, '도구 맞히기'), external);
  const cards = tools.map(tool => h('details', { class: 'concept', id: 'tool-' + tool.no, open: selected === tool.no },
    h('summary', {}, h('span', {}, tool.no), tool.name),
    h('p', {}, tool.core_text),
    h('ol', {}, tool.conditions.map(c => h('li', {}, c.prompt || c.label)))));
  const quiz = h('section', { id: 'recall', class: 'recall' });
  let step = 0;
  function round() {
    const current = tools[step];
    const response = h('div', { role: 'status', class: 'recall-response' });
    const advance = h('button', { class: 'editorial-primary', hidden: true, type: 'button' }, '다음 도구 →');
    const prompt = h('h3', { tabindex: '-1' }, current.core_text);
    advance.onclick = () => {
      if (++step < tools.length) {
        round();
        quiz.querySelector('h3').focus();
      } else {
        const again = h('button', { class: 'v2-small', type: 'button' }, '다시 연습');
        again.onclick = () => { step = 0; round(); quiz.querySelector('h3').focus(); };
        quiz.replaceChildren(h('h2', {tabindex:'-1'}, '모든 도구를 확인했습니다.'),
          h('a', { class: 'editorial-primary', href: '?view=practice' }, '유형 묶음에 적용하기 →'), again);
        quiz.querySelector('h2').focus();
      }
    };
    const choices = [current, tools[(step+1)%tools.length], tools[(step+4)%tools.length]];
    for (let i = 2; i > 0; i--) {
      const j = Math.floor(Math.random()*(i+1));
      [choices[i],choices[j]] = [choices[j],choices[i]];
    }
    const options = h('div', {class:'v2-options'});
    for (const tool of choices) {
      const button = h('button', { type: 'button', class: 'v2-option' }, tool.name);
      button.onclick = () => {
        const match = tool === current;
        button.classList.add(match ? 'is-chosen' : 'is-wrong');
        response.replaceChildren(h('strong', {}, match ? '맞았습니다. 이 질문으로 확인해 보세요.' : '다시 생각해 보세요. 선택한 도구의 기준은 다음과 같습니다.'),
          h('p', {}, match ? current.conditions[0].prompt : tool.core_text));
        if (match) {
          for (const b of options.children) b.disabled = true;
          advance.hidden = false;
          advance.focus({preventScroll:true});
        }
      };
      options.append(button);
    }
    quiz.replaceChildren(h('h2', {}, '도구 맞히기　' + (step+1) + ' / ' + tools.length),
      h('p', {}, '다음 기준을 사용하는 도구는 무엇인가요?'), prompt, options, response, advance);
  }
  round();
  page(h, '현대소설 도구 상자', '카드를 열어 어떤 질문을 던질지 익히고, 기출을 풀기 전에 알맞은 도구를 골라 보세요.',
    nav, h('div', { id: 'cards', class: 'concept-list' }, cards),
    quiz, h('div', {class:'hub-links'}, h('a', { href: './#works' }, '작품별 기출 풀기 →'),
      h('a', { href: '?view=practice' }, '유형 묶음 연습 →')));
  if (selected) document.getElementById('tool-' + selected)?.scrollIntoView({block:'center'});
}
