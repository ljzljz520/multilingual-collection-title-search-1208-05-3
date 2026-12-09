// Executes public/app.js inside a minimal DOM shim and drives all three query
// modes against a live server. This exercises the UI's request bodies and its
// response rendering without a browser.
//
// Run with: node test/ui-harness.js http://127.0.0.1:8612

const vm = require('vm');
const fs = require('fs');
const path = require('path');

const BASE = process.argv[2] || 'http://127.0.0.1:8612';

function Node(tag) {
  this.tag = tag;
  this.children = [];
  this.className = '';
  this._text = '';
  this.dataset = {};
  this.hidden = false;
  this.value = '';
  this.rows = 0;
  this.listeners = {};
  this.placeholder = '';
  this.id = '';
}
Node.prototype.appendChild = function (c) { this.children.push(c); return c; };
Object.defineProperty(Node.prototype, 'textContent', {
  get() { return this._text + this.children.map((c) => c.textContent).join(''); },
  set(v) { this._text = String(v); this.children = []; },
});
Node.prototype.addEventListener = function (t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); };
Node.prototype.querySelectorAll = function () { return []; };

const ids = {};
function node(id) {
  if (!ids[id]) { const n = new Node('div'); n.id = id; ids[id] = n; }
  return ids[id];
}
for (const n of ['status', 'results', 'single-text', 'single-lang', 'single-limit', 'single-go',
  'equal-inputs', 'mixed-inputs', 'equal-add', 'mixed-add', 'equal-shuffle', 'mixed-shuffle',
  'equal-go', 'mixed-go', 'modes', 'single-pane', 'equal-pane', 'mixed-pane']) node(n);
node('single-lang').value = 'zh';
node('single-limit').value = '60';
node('single-text').value = '雪壶';
node('equal-lang').value = 'zh';

const modeButtons = ['single', 'equal', 'mixed'].map((m) => {
  const b = new Node('button');
  b.dataset.mode = m;
  return b;
});

const document = {
  createElement: (t) => new Node(t),
  getElementById: (id) => node(id),
  querySelectorAll: (sel) => (sel === '#modes button' ? modeButtons : []),
};

const context = { document, console, setTimeout, fetch: (url, opts) => globalThis.fetch(BASE + url, opts) };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8'), context, { filename: 'app.js' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Type into a member row's textarea and fire its input listener.
function type(row, text) {
  const ta = row.children.find((c) => c.tag === 'textarea');
  ta.value = text;
  for (const f of ta.listeners.input || []) f();
}

function groupCardSummary(results) {
  const cards = results.children.filter((c) => c.tag === 'section');
  return cards.map((card) => {
    const h = card.children[0];
    const table = card.children.find((c) => c.tag === 'table');
    return {
      heading: h ? h.textContent : '',
      rows: table ? table.children.length - 1 : 0,
    };
  });
}

// The app labels each member card with its id and renders that member's text.
// Collecting id -> rendered text lets a test compare results across a shuffle
// without depending on the visual order of the cards.
function cardByMemberId(results, idPrefix) {
  const cards = results.children.filter((c) => c.tag === 'section');
  const map = new Map();
  for (const card of cards) {
    const heading = card.children[0] ? card.children[0].textContent : '';
    if (heading.includes(idPrefix)) map.set(heading, card.textContent);
  }
  return map;
}

let failures = 0;
function check(cond, msg) {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) failures++;
}

async function main() {
  // ---- single
  node('single-go').listeners.click[0]();
  await sleep(1200);
  check(/完成/.test(node('status').textContent), 'single status reports completion');
  const single = groupCardSummary(node('results'));
  check(single.length === 1 && single[0].rows === 10, 'single renders one card with ten candidates');
  check(/单查/.test(single[0].heading), 'single heading names the mode');

  // ---- equal group: defaults are g0 "雪壶" and g1 empty
  const eqRows = node('equal-inputs').children;
  check(eqRows.length === 2, 'equal group starts with two member rows');
  node('equal-go').listeners.click[0]();
  await sleep(1500);
  const eq = groupCardSummary(node('results'));
  // Two member cards plus one merged card.
  check(eq.length === 3, 'equal group renders two member cards plus merged');
  check(eq[0].rows === 10, 'equal member with short name has ten candidates');
  check(eq[1].rows === 0, 'equal member with empty input has no candidates');
  check(/（空译名）|没有候选/.test(node('results').textContent), 'empty member is clearly marked');

  // Re-run after shuffling: each member's result must be unchanged, matched
  // by member id rather than by the position of its card.
  const before = cardByMemberId(node('results'), 'g');
  node('equal-shuffle').listeners.click[0]();
  await sleep(200);
  node('equal-go').listeners.click[0]();
  await sleep(1500);
  const after = cardByMemberId(node('results'), 'g');
  check(before.size === after.size && before.size === 2, 'both member ids still present after shuffle');
  let same = true;
  for (const [id, text] of before) {
    if (after.get(id) !== text) same = false;
  }
  check(same, 'shuffled equal group keeps each member’s result by id');

  // ---- mixed group: defaults are zh "雪壶" and en "snow pot"
  node('mixed-go').listeners.click[0]();
  await sleep(1500);
  const mix = groupCardSummary(node('results'));
  check(mix.length === 3, 'mixed group renders two member cards plus merged');
  check(mix[0].rows === 10 && mix[1].rows === 10, 'both mixed members have ten candidates');

  console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'}: ${failures} failures`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
