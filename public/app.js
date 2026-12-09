// UI client. All rendering uses DOM APIs and textContent, never HTML string
// interpolation of server data, so catalog content cannot inject markup.

const LANGS = [
  ['auto', '自动识别'],
  ['zh', '中文'],
  ['en', 'English'],
  ['fr', 'Français'],
  ['de', 'Deutsch'],
  ['ja', '日本語'],
];
const CAPACITY = 8;

let mode = 'single';
const equalMembers = [{ id: 'g0', text: '雪壶' }, { id: 'g1', text: '' }];
const mixedMembers = [
  { id: 'm0', lang: 'zh', text: '雪壶' },
  { id: 'm1', lang: 'en', text: 'snow pot' },
];

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

function langLabel(code) {
  const hit = LANGS.find((l) => l[0] === code);
  return hit ? hit[1] : code;
}

function setStatus(msg, isErr) {
  const s = document.getElementById('status');
  s.textContent = msg || '';
  s.className = 'status' + (isErr ? ' err' : '');
}

function setMode(next) {
  mode = next;
  for (const b of document.querySelectorAll('#modes button')) {
    b.classList.toggle('on', b.dataset.mode === next);
  }
  document.getElementById('single-pane').hidden = next !== 'single';
  document.getElementById('equal-pane').hidden = next !== 'equal';
  document.getElementById('mixed-pane').hidden = next !== 'mixed';
  setStatus('');
}

// --------------------------------------------------------- member editors
function memberRow(data, needsLang, onRemove) {
  const row = el('div', 'member');
  row.dataset.needsLang = needsLang ? '1' : '0';
  row.appendChild(el('span', 'idx', data.id));

  if (needsLang) {
    const sel = el('select', 'lang-select');
    for (const [code, label] of LANGS.slice(1)) {
      const opt = el('option', null, label);
      opt.value = code;
      if (code === (data.lang || 'zh')) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.addEventListener('change', () => { data.lang = sel.value; });
    row.appendChild(sel);
  } else {
    row.appendChild(el('span'));
  }

  const ta = el('textarea');
  ta.rows = 2;
  ta.placeholder = '短译名或六十词介绍；可留空';
  ta.value = data.text || '';
  ta.addEventListener('input', () => { data.text = ta.value; });
  row.appendChild(ta);

  const rm = el('button', 'remove', '移除');
  rm.addEventListener('click', () => onRemove(data));
  row.appendChild(rm);
  return row;
}

function renderMembers() {
  const eq = document.getElementById('equal-inputs');
  eq.textContent = '';
  equalMembers.forEach((m) => eq.appendChild(memberRow(m, false, removeEqual)));
  const mix = document.getElementById('mixed-inputs');
  mix.textContent = '';
  mixedMembers.forEach((m) => mix.appendChild(memberRow(m, true, removeMixed)));
}

function nextId(list, prefix) {
  let n = 0;
  const used = new Set(list.map((m) => m.id));
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

function addEqual() {
  if (equalMembers.length >= CAPACITY) return setStatus(`小组已满 ${CAPACITY} 项`, true);
  equalMembers.push({ id: nextId(equalMembers, 'g'), text: '' });
  renderMembers();
}
function removeEqual(m) {
  const i = equalMembers.indexOf(m);
  if (i >= 0) equalMembers.splice(i, 1);
  renderMembers();
}
function addMixed() {
  if (mixedMembers.length >= CAPACITY) return setStatus(`混组已满 ${CAPACITY} 项`, true);
  mixedMembers.push({ id: nextId(mixedMembers, 'm'), lang: 'zh', text: '' });
  renderMembers();
}
function removeMixed(m) {
  const i = mixedMembers.indexOf(m);
  if (i >= 0) mixedMembers.splice(i, 1);
  renderMembers();
}

function shuffle(list) {
  // Swap positions only. Each member keeps its id and text, so a moved input
  // is still labelled with the same identity in the results.
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = list[i];
    list[i] = list[j];
    list[j] = t;
  }
  renderMembers();
}

// ------------------------------------------------------------- rendering
function candidateTable(candidates) {
  const table = el('table');
  const head = el('tr');
  for (const [label, cls] of [['序号', 'num'], ['题名', ''], ['题名语种', ''], ['原馆藏号', ''], ['其他馆藏号', ''], ['匹配依据', '']]) {
    const th = el('th', cls, label);
    head.appendChild(th);
  }
  table.appendChild(head);

  for (const c of candidates) {
    const tr = el('tr');
    tr.appendChild(el('td', 'num rank', c.rank));
    const titleCell = el('td');
    if (c.title) titleCell.textContent = c.title;
    else titleCell.appendChild(el('span', 'empty-title', '（空译名）'));
    tr.appendChild(titleCell);
    tr.appendChild(el('td', null, langLabel(c.lang)));
    tr.appendChild(el('td', 'acc', c.accession));
    tr.appendChild(el('td', 'mono', (c.accessions || []).slice(1).join(' · ')));
    tr.appendChild(el('td', 'snippet', c.snippet || '—'));
    table.appendChild(tr);
  }
  return table;
}

function groupCard(title, tag, candidates) {
  const box = el('section', 'group');
  const h = el('h2');
  h.appendChild(el('span', null, title));
  if (tag) h.appendChild(el('span', 'tag', tag));
  box.appendChild(h);
  if (!candidates || candidates.length === 0) {
    box.appendChild(el('p', 'hint', '没有候选：空输入不返回结果。'));
  } else {
    box.appendChild(candidateTable(candidates));
  }
  return box;
}

function renderSingle(r) {
  const root = document.getElementById('results');
  root.textContent = '';
  const title = `单查 · ${langLabel(r.lang)}`;
  const tag = `词项 ${r.termCount} · 字段 ${r.fieldCount}`;
  root.appendChild(groupCard(title, tag, r.candidates));
}

function renderGroups(result) {
  const root = document.getElementById('results');
  root.textContent = '';
  const heading = result.mode === 'equal'
    ? `等长小组 · ${langLabel(result.groupLang)} · ${result.groupLength}/${result.capacity} 项`
    : `跨语种混组 · ${result.groupLength}/${result.capacity} 项`;
  setStatus(heading);
  for (const g of result.groups) {
    root.appendChild(groupCard(`项 ${g.id}`, `${langLabel(g.lang)} · 词项 ${g.termCount} · 字段 ${g.fieldCount}`, g.candidates));
  }
  const merged = el('section', 'group');
  merged.appendChild(el('h2', null, '合并视图（仅供浏览）'));
  if (result.merged.length === 0) {
    merged.appendChild(el('p', 'hint', '没有候选。'));
  } else {
    const table = el('table');
    const head = el('tr');
    for (const label of ['序号', '作品', '语种', '分数', '原馆藏号']) head.appendChild(el('th', label === '序号' ? 'num' : '', label));
    table.appendChild(head);
    for (const c of result.merged) {
      const tr = el('tr');
      tr.appendChild(el('td', 'num rank', c.rank));
      tr.appendChild(el('td', 'mono', c.workId));
      tr.appendChild(el('td', null, langLabel(c.lang)));
      tr.appendChild(el('td', 'mono', c.score));
      tr.appendChild(el('td', 'acc', c.accession));
      table.appendChild(tr);
    }
    merged.appendChild(table);
  }
  root.appendChild(merged);
}

// --------------------------------------------------------------- requests
async function post(body) {
  const res = await fetch('/api/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function runSingle() {
  const text = document.getElementById('single-text').value;
  const lang = document.getElementById('single-lang').value;
  const limit = Number(document.getElementById('single-limit').value) || 60;
  setStatus('查询中…');
  try {
    const r = await post({ mode: 'single', lang, input: { text, fieldLimit: limit } });
    renderSingle(r);
    setStatus(`完成 · ${r.candidates.length} 个候选`);
  } catch (err) {
    setStatus(`查询失败：${err.message}`, true);
  }
}

async function runGroup(kind) {
  const list = kind === 'equal' ? equalMembers : mixedMembers;
  const inputs = list.map((m) => {
    const body = { id: m.id, text: m.text };
    if (kind === 'mixed') body.lang = m.lang;
    return body;
  });
  if (inputs.length === 0) return setStatus('小组至少需要一项', true);
  const req = { mode: kind, inputs };
  if (kind === 'equal') req.lang = document.getElementById('equal-lang').value;
  setStatus('查询中…');
  try {
    const r = await post(req);
    const named = r.groups.map((g) => {
      const m = list.find((x) => x.id === g.id);
      return {
        ...g,
        id: `${g.id}${m && m.text ? '' : '（空）'}`,
      };
    });
    renderGroups({ ...r, groups: named });
    setStatus(`完成 · ${r.groups.length} 项 · 每项前十候选`);
  } catch (err) {
    setStatus(`查询失败：${err.message}`, true);
  }
}

// ------------------------------------------------------------------ wire
function wire() {
  for (const b of document.querySelectorAll('#modes button')) {
    b.addEventListener('click', () => setMode(b.dataset.mode));
  }
  document.getElementById('single-go').addEventListener('click', runSingle);
  document.getElementById('equal-add').addEventListener('click', addEqual);
  document.getElementById('mixed-add').addEventListener('click', addMixed);
  document.getElementById('equal-shuffle').addEventListener('click', () => shuffle(equalMembers));
  document.getElementById('mixed-shuffle').addEventListener('click', () => shuffle(mixedMembers));
  document.getElementById('equal-go').addEventListener('click', () => runGroup('equal'));
  document.getElementById('mixed-go').addEventListener('click', () => runGroup('mixed'));
  document.getElementById('single-text').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) runSingle();
  });
  renderMembers();
}

wire();
