// Test runner. No third-party dependencies: plain assertions, exits non-zero
// on the first failure. Run with `npm test`.

const path = require('path');
const assert = require('assert');

const generator = require('../src/catalog/generator');
const vocabulary = require('../src/catalog/vocabulary');
const { buildIndex } = require('../src/search/index');
const engine = require('../src/search/engine');
const tokenizer = require('../src/search/tokenizer');

const catalog = generator.build();
const index = buildIndex(catalog, vocabulary.LANGUAGES);
const LANGS = vocabulary.LANGUAGES;

// Deterministic signature of a candidate list: order plus work attribution
// plus the accession shown to the user.
function signature(candidates) {
  return candidates.map((c) => `${c.rank}:${c.workId}:${c.accession}`).join('|');
}

function groupSignatures(result) {
  return result.groups.map((g) => signature(g.candidates));
}

// -------------------------------------------------------------------------
// 1. Catalog invariants
// -------------------------------------------------------------------------
const cases = [];
function test(name, fn) {
  cases.push({ name, fn });
}

test('catalog has 6000 works with unique ids and accessions', () => {
  assert.strictEqual(catalog.works.length, generator.WORKS);
  const ids = new Set(catalog.works.map((w) => w.id));
  assert.strictEqual(ids.size, catalog.works.length);
  const acc = new Set();
  for (const w of catalog.works) {
    for (const a of w.accessions) {
      assert.ok(!acc.has(a), `duplicate accession ${a}`);
      acc.add(a);
    }
    assert.ok(w.accessions.includes(w.primaryAccession));
  }
});

test('every intro has exactly 60 fields in every language and the final field is a compound noun', () => {
  let checked = 0;
  for (const w of catalog.works) {
    for (const lang of LANGS) {
      const tr = w.translations[lang];
      const fields = tr.intro.split(' ');
      assert.strictEqual(fields.length, 60, `${w.id}/${lang} fields`);
      assert.strictEqual(fields[59], tr.tail, `${w.id}/${lang} tail`);
      assert.ok(!/\s/.test(tr.tail), `${w.id}/${lang} tail contains whitespace`);
      checked++;
    }
  }
  assert.ok(checked === 30000);
});

test('empty translated titles exist and stay empty', () => {
  const empties = [];
  for (const w of catalog.works) {
    for (const lang of LANGS) {
      if (w.translations[lang].title === '') empties.push(`${w.id}/${lang}`);
    }
  }
  assert.ok(empties.length >= 3, `expected several empty titles, saw ${empties.length}`);
});

test('short-name query resolves to many distinct works with that title', () => {
  const concept = catalog.works.find((w) => w.translations.zh.title === '雪壶');
  assert.ok(concept, 'expected at least one work titled 雪壶');
  const matching = catalog.works.filter((w) => w.translations.zh.title === '雪壶');
  assert.ok(matching.length >= 10, `expected >=10 distinct 雪壶 works, saw ${matching.length}`);
});

// -------------------------------------------------------------------------
// 2. Tokenisation
// -------------------------------------------------------------------------
test('CJK short name emits unigrams and a bigram', () => {
  const { terms } = tokenizer.tokenize('雪壶');
  assert.deepStrictEqual(new Set(terms), new Set(['雪', '壶', '雪壶']));
});

test('Latin words fold accents and lowercase', () => {
  const { terms } = tokenizer.tokenize('Trésors de Neige');
  assert.deepStrictEqual(terms, ['tresors', 'de', 'neige']);
});

test('field limit keeps one extra field so the last word survives', () => {
  const { terms, fields } = tokenizer.tokenizeFields(
    'a b c d e f g h i j k l m n o p q r s t u v w x y z A B C D E F G H I J K L M N O P Q R S T U V W X Y Z 末',
    5
  );
  assert.strictEqual(fields.length, 6);
  assert.ok(terms.includes('末'));
});

// -------------------------------------------------------------------------
// 3. Single-query determinism
// -------------------------------------------------------------------------
test('short name zh is reproducible and top ten all carry that title', () => {
  const a = engine.run(catalog, index, { mode: 'single', lang: 'zh', text: '雪壶' });
  const b = engine.run(catalog, index, { mode: 'single', lang: 'zh', text: '雪壶' });
  assert.strictEqual(signature(a.candidates), signature(b.candidates));
  assert.strictEqual(a.candidates.length, 10);
  for (const c of a.candidates) assert.strictEqual(c.title, '雪壶');
  const ids = new Set(a.candidates.map((c) => c.workId));
  assert.strictEqual(ids.size, 10);
});

test('empty input is handled without a crash and yields no candidates', () => {
  const r = engine.run(catalog, index, { mode: 'single', lang: 'zh', text: '' });
  assert.ok(Array.isArray(r.candidates));
  assert.strictEqual(r.candidates.length, 0);
  assert.strictEqual(r.fieldCount, 0);
});

test('sixty-word intro retrieves its own work first in every language', () => {
  const work = catalog.works[1201];
  for (const lang of LANGS) {
    const r = engine.run(catalog, index, { mode: 'single', lang, input: { text: work.translations[lang].intro, fieldLimit: 60 } });
    assert.strictEqual(r.candidates[0].workId, work.id, `${lang} owner first`);
    assert.strictEqual(r.fieldCount, 60);
  }
});

test('the final word participates: dropping it reduces the owner score', () => {
  const work = catalog.works[2048];
  const fields = work.translations.zh.intro.split(' ');
  const full = engine.run(catalog, index, { mode: 'single', lang: 'zh', text: work.translations.zh.intro });
  const without = engine.run(catalog, index, { mode: 'single', lang: 'zh', text: fields.slice(0, 59).join(' ') });
  const ownerFull = full.candidates.find((c) => c.workId === work.id);
  const ownerWithout = without.candidates.find((c) => c.workId === work.id) || { score: 0 };
  assert.ok(ownerFull, 'owner appears with full intro');
  assert.ok(ownerFull.score > ownerWithout.score, 'tail must add score');
});

test('truncation keeps the last field even when its content is the tail', () => {
  const work = catalog.works[1005];
  const r = engine.run(catalog, index, { mode: 'single', lang: 'zh', input: { text: work.translations.zh.intro, fieldLimit: 10 } });
  assert.strictEqual(r.fieldCount, 11);
  assert.ok(r.candidates.some((c) => c.workId === work.id), 'owner still retrieved from its tail');
});

// -------------------------------------------------------------------------
// 4. Batch invariance: position changes, neighbour lengths change
// -------------------------------------------------------------------------
test('equal group: rotating positions preserves each member’s candidates', () => {
  const members = [];
  for (let i = 0; i < 8; i++) {
    const w = catalog.works[(i * 731 + 11) % catalog.works.length];
    members.push({ id: `g${i}`, text: w.translations.zh.intro });
  }
  const forward = engine.run(catalog, index, { mode: 'equal', lang: 'zh', inputs: members });
  const reversed = engine.run(catalog, index, { mode: 'equal', lang: 'zh', inputs: members.slice().reverse() });
  const byId = new Map(forward.groups.map((g) => [g.id, signature(g.candidates)]));
  for (const g of reversed.groups) {
    assert.strictEqual(signature(g.candidates), byId.get(g.id), `member ${g.id} moved`);
  }
});

test('equal group: changing neighbour lengths does not move a member', () => {
  const work = catalog.works[42];
  const query = work.translations.zh.intro;
  const neighboursShort = [
    { id: 'a', text: '雪壶' },
    { id: 'b', text: '' },
    { id: 'c', text: query },
    { id: 'd', text: '青环' },
  ];
  const neighboursLong = [
    { id: 'a', text: catalog.works[77].translations.zh.intro },
    { id: 'b', text: catalog.works[512].translations.zh.intro },
    { id: 'c', text: query },
    { id: 'd', text: catalog.works[2048].translations.zh.intro },
  ];
  const runA = engine.run(catalog, index, { mode: 'equal', lang: 'zh', inputs: neighboursShort });
  const runB = engine.run(catalog, index, { mode: 'equal', lang: 'zh', inputs: neighboursLong });
  const sigA = runA.groups.find((g) => g.id === 'c').candidates;
  const sigB = runB.groups.find((g) => g.id === 'c').candidates;
  assert.strictEqual(signature(sigA), signature(sigB));
});

test('mixed group: each member’s candidates match its single-query result', () => {
  const inputs = [];
  for (let i = 0; i < 8; i++) {
    const lang = LANGS[i % LANGS.length];
    const w = catalog.works[(601 + i * 419) % catalog.works.length];
    inputs.push({ id: `m${i}`, lang, text: w.translations[lang].intro });
  }
  const mixed = engine.run(catalog, index, { mode: 'mixed', inputs });
  for (const g of mixed.groups) {
    const single = engine.run(catalog, index, { mode: 'single', lang: g.lang, text: inputs.find((x) => x.id === g.id).text });
    assert.strictEqual(signature(g.candidates), signature(single.candidates), g.id);
  }
});

test('exactly full group is accepted, one over capacity is rejected', () => {
  const members = Array.from({ length: engine.GROUP_CAPACITY }, (_, i) => ({ id: `${i}`, text: catalog.works[i].translations.zh.intro }));
  const ok = engine.run(catalog, index, { mode: 'equal', lang: 'zh', inputs: members });
  assert.strictEqual(ok.groupLength, 8);
  assert.throws(
    () => engine.run(catalog, index, { mode: 'equal', lang: 'zh', inputs: members.concat([{ id: 'x', text: '雪壶' }]) }),
    (err) => err.status === 400 && /capacity/.test(err.message)
  );
});

// -------------------------------------------------------------------------
// 5. Cross-language consistency: same concept ranks the same work
// -------------------------------------------------------------------------
test('the same concept query finds the same work in every language for a known intro', () => {
  const work = catalog.works[4567];
  const found = LANGS.map((lang) => {
    const r = engine.run(catalog, index, { mode: 'single', lang, text: work.translations[lang].intro });
    return r.candidates.findIndex((c) => c.workId === work.id) + 1;
  });
  for (let i = 1; i < found.length; i++) {
    assert.ok(found[i] >= 1 && found[i] <= 10, `work missing in ${LANGS[i]}`);
  }
});

// -------------------------------------------------------------------------
// 6. Strain: shuffled batch order across every fixture preserves results
// -------------------------------------------------------------------------
test('shuffling a group randomly never changes per-member results', () => {
  let seed = 12345;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let trial = 0; trial < 20; trial++) {
    const members = [];
    for (let i = 0; i < 8; i++) {
      const w = catalog.works[Math.floor(rand() * catalog.works.length)];
      const lang = LANGS[Math.floor(rand() * LANGS.length)];
      members.push({ id: `p${i}`, lang, text: w.translations[lang].intro });
    }
    const base = engine.run(catalog, index, { mode: 'mixed', inputs: members });
    const baseSig = new Map(base.groups.map((g) => [g.id, signature(g.candidates)]));
    for (let shuffle = 0; shuffle < 3; shuffle++) {
      const shuffled = members.slice().sort(() => rand() - 0.5);
      const run = engine.run(catalog, index, { mode: 'mixed', inputs: shuffled });
      for (const g of run.groups) {
        assert.strictEqual(signature(g.candidates), baseSig.get(g.id), `trial ${trial} ${g.id}`);
      }
    }
  }
});

// -------------------------------------------------------------------------
// 7. Fixed 40-query comparison file
// -------------------------------------------------------------------------
let fixtures = null;
try {
  fixtures = require('../fixtures/queries.json');
} catch (err) {
  fixtures = null;
}

test('the 40 fixed queries reproduce their stored expectations', () => {
  assert.ok(fixtures, 'fixtures/queries.json must exist; run node tools/make-fixtures.js');
  assert.strictEqual(fixtures.count, 40);
  assert.strictEqual(fixtures.queries.length, 40);
  for (const q of fixtures.queries) {
    let actual;
    if (q.mode === 'single') {
      const input = { text: q.text };
      if (q.fieldLimit) input.fieldLimit = q.fieldLimit;
      const r = engine.run(catalog, index, { mode: 'single', lang: q.lang, input });
      actual = r.candidates.map((c) => ({ rank: c.rank, workId: c.workId, accession: c.accession, title: c.title, score: c.score }));
    } else {
      const r = engine.run(catalog, index, { mode: q.mode, lang: q.lang, inputs: q.inputs });
      actual = r.groups.map((g) => ({
        id: g.id,
        lang: g.lang,
        candidates: g.candidates.map((c) => ({ rank: c.rank, workId: c.workId, accession: c.accession, title: c.title, score: c.score })),
      }));
    }
    assert.deepStrictEqual(actual, q.expected, `fixture ${q.id}`);
  }
});

// -------------------------------------------------------------------------
// Run
// -------------------------------------------------------------------------
let passed = 0;
let failed = 0;
for (const c of cases) {
  try {
    c.fn();
    passed++;
    console.log(`ok   ${c.name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${c.name}`);
    console.log(String(err && err.stack ? err.stack : err).split('\n').slice(0, 4).join('\n'));
  }
}
console.log(`\n${passed} passed, ${failed} failed, ${cases.length} total`);
process.exit(failed === 0 ? 0 : 1);
