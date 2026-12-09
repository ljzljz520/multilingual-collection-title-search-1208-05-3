// Fixture explorer. Loads the stored 40-query contract and offers a live
// verification run against the API. Rendering is DOM-based throughout.

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

function table(candidates) {
  const t = el('table');
  const head = el('tr');
  for (const label of ['序号', '作品', '题名', '原馆藏号', '分数']) {
    head.appendChild(el('th', label === '序号' || label === '分数' ? 'num' : '', label));
  }
  t.appendChild(head);
  for (const c of candidates) {
    const tr = el('tr');
    tr.appendChild(el('td', 'num', c.rank));
    tr.appendChild(el('td', 'mono', c.workId));
    const title = el('td');
    if (c.title) title.textContent = c.title;
    else title.appendChild(el('span', 'empty-title', '（空译名）'));
    tr.appendChild(title);
    tr.appendChild(el('td', 'acc', c.accession));
    tr.appendChild(el('td', 'num', c.score));
    t.appendChild(tr);
  }
  return t;
}

function fixtureCard(q, ok) {
  const box = el('section', 'group');
  const h = el('h2');
  h.appendChild(el('span', null, q.id));
  h.appendChild(el('span', 'tag', `${q.mode}${q.lang ? ' · ' + q.lang : ''}`));
  if (ok !== undefined) {
    h.appendChild(el('span', 'tag', ok ? '通过' : '不一致'));
  }
  box.appendChild(h);
  box.appendChild(el('p', 'hint', q.label));
  if (q.mode === 'single') {
    const shown = q.text && q.text.length > 140 ? q.text.slice(0, 140) + ' …' : q.text;
    box.appendChild(el('p', 'mono snippet', shown || '（空输入）'));
    box.appendChild(table(q.expected));
  } else {
    for (const g of q.expected) {
      box.appendChild(el('h3', 'tag', `项 ${g.id} · ${g.lang}`));
      box.appendChild(table(g.candidates));
    }
  }
  return box;
}

async function load() {
  const list = document.getElementById('list');
  let data;
  try {
    const res = await fetch('/api/fixtures');
    data = await res.json();
  } catch (err) {
    list.appendChild(el('p', 'status err', '无法加载对照文件，请先运行 node tools/make-fixtures.js'));
    return;
  }
  data.queries.forEach((q) => list.appendChild(fixtureCard(q)));
}

async function verify() {
  const status = document.getElementById('verify-status');
  status.textContent = '校验中…';
  status.className = 'hint';
  try {
    const res = await fetch('/api/fixtures/verify');
    const r = await res.json();
    if (r.failed === 0) {
      status.textContent = `全部通过：${r.passed}/${r.total}`;
    } else {
      status.textContent = `${r.failed} 条不一致：${r.failures.map((f) => f.id).join(', ')}`;
      status.className = 'hint err';
    }
  } catch (err) {
    status.textContent = `校验失败：${err.message}`;
    status.className = 'hint err';
  }
}

document.getElementById('verify').addEventListener('click', verify);
load();
