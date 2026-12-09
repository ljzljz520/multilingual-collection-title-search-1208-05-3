// Builds the 40 fixed comparison queries from the generated catalog.
//
// Coverage: short translated names in every language, full sixty-word
// introductions, records whose translated title is empty, and one batch of
// each group kind that exactly fills the group capacity. Each fixture stores
// the expected top candidates, so the file is a contract rather than a list
// of inputs.
//
// Run: node tools/make-fixtures.js

const fs = require('fs');
const path = require('path');
const generator = require('../src/catalog/generator');
const vocabulary = require('../src/catalog/vocabulary');
const { buildIndex } = require('../src/search/index');
const engine = require('../src/search/engine');

const OUT = path.join(__dirname, '..', 'fixtures');
const WORKS = generator.WORKS;
const LANGS = vocabulary.LANGUAGES;

// Choose the most frequently generated palette/object concept so that the
// literal short name built from it exists in every language.
function shortNameConcept(catalog) {
  const tally = new Map();
  for (const work of catalog.works) {
    const key = `${work.concept.palette[0]}/${work.concept.object[0]}`;
    tally.set(key, (tally.get(key) || 0) + 1);
  }
  let best = null;
  for (const [key, count] of tally) {
    if (!best || count > best.count) best = { key, count };
  }
  return catalog.works.find(
    (w) => `${w.concept.palette[0]}/${w.concept.object[0]}` === best.key
  ).concept;
}

function shortNameQueries(catalog) {
  const concept = shortNameConcept(catalog);
  const out = [];
  for (const lang of LANGS) {
    const text = generator.titleFor(concept, lang);
    out.push({
      id: `short-${lang}`,
      label: `短译名 ${lang}: ${text}`,
      mode: 'single',
      lang,
      text,
    });
  }
  return out;
}

function introQueries(catalog) {
  const serials = [3, 77, 1201, 2048, 4567, 5900];
  const out = [];
  for (const serial of serials) {
    for (const lang of LANGS) {
      out.push({
        id: `intro-${serial}-${lang}`,
        label: `六十词介绍 ${lang}: W${String(serial).padStart(6, '0')}`,
        mode: 'single',
        lang,
        text: catalog.works[serial].translations[lang].intro,
        fieldLimit: 60,
      });
    }
  }
  return out;
}

// Records whose translated title is empty must still be reachable by their
// introduction, and their candidate title must render as the empty string.
function emptyTitleQueries(catalog) {
  const out = [];
  for (let serial = 0; serial < WORKS && out.length < 3; serial += 1000) {
    const work = catalog.works[serial];
    for (const lang of LANGS) {
      if (work.translations[lang].title === '') {
        out.push({
          id: `empty-title-${serial}-${lang}`,
          label: `空译名 ${lang}: W${String(serial).padStart(6, '0')}`,
          mode: 'single',
          lang,
          text: work.translations[lang].intro,
          fieldLimit: 60,
        });
        break;
      }
    }
  }
  return out;
}

function equalGroupQuery(catalog) {
  const members = [];
  for (let i = 0; i < engine.GROUP_CAPACITY; i++) {
    const work = catalog.works[(i * 731 + 11) % WORKS];
    members.push({ id: `g${i}`, text: work.translations.zh.intro });
  }
  // Neighbour lengths deliberately differ: one empty member and one short
  // name. The other members' results must not move because of it.
  members[2] = { id: 'g2', text: '' };
  members[5] = { id: 'g5', text: '青环' };
  return {
    id: 'equal-full-zh',
    label: '等长小组 zh，恰好满组（含空译名与短名成员）',
    mode: 'equal',
    lang: 'zh',
    inputs: members,
  };
}

function mixedGroupQuery(catalog) {
  const inputs = [];
  for (let i = 0; i < engine.GROUP_CAPACITY; i++) {
    const lang = LANGS[i % LANGS.length];
    const work = catalog.works[(601 + i * 419) % WORKS];
    inputs.push({ id: `m${i}`, lang, text: work.translations[lang].intro });
  }
  return {
    id: 'mixed-full',
    label: '跨语种混组，恰好满组',
    mode: 'mixed',
    inputs,
  };
}

function runQuery(catalog, index, q) {
  if (q.mode === 'single') {
    const input = { text: q.text };
    if (q.fieldLimit) input.fieldLimit = q.fieldLimit;
    const r = engine.run(catalog, index, { mode: 'single', lang: q.lang, input });
    return r.candidates.map((c) => ({
      rank: c.rank,
      workId: c.workId,
      accession: c.accession,
      title: c.title,
      score: c.score,
    }));
  }
  const r = engine.run(catalog, index, { mode: q.mode, lang: q.lang, inputs: q.inputs });
  return r.groups.map((g) => ({
    id: g.id,
    lang: g.lang,
    candidates: g.candidates.map((c) => ({
      rank: c.rank,
      workId: c.workId,
      accession: c.accession,
      title: c.title,
      score: c.score,
    })),
  }));
}

function main() {
  const catalog = generator.build();
  const index = buildIndex(catalog, LANGS);

  const queries = [
    ...shortNameQueries(catalog),
    ...introQueries(catalog),
    ...emptyTitleQueries(catalog),
    equalGroupQuery(catalog),
    mixedGroupQuery(catalog),
  ];

  if (queries.length !== 40) {
    throw new Error(`expected 40 fixtures, built ${queries.length}`);
  }

  const seen = new Set();
  const fixtures = [];
  for (const q of queries) {
    if (seen.has(q.id)) throw new Error(`duplicate fixture id ${q.id}`);
    seen.add(q.id);
    fixtures.push(Object.assign({}, q, { expected: runQuery(catalog, index, q) }));
  }

  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(
    path.join(OUT, 'queries.json'),
    JSON.stringify(
      { description: '40 fixed comparison queries over the deterministic catalog', count: fixtures.length, queries: fixtures },
      null,
      2
    )
  );
  console.log(`wrote ${fixtures.length} fixtures to ${path.join(OUT, 'queries.json')}`);
}

main();
