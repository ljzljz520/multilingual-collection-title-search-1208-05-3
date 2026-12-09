// Deterministic synthetic catalog generator.
//
// Each work is first generated as a concept (a set of aligned vocabulary
// rows), then rendered into one translation per language. Translation
// equivalence is structural: the same concept carries the same aligned words
// in every language, so cross-language assertions are checkable against a
// known ground truth.
//
// Invariants relied on downstream:
//   * Each title is a short translated name, zh "雪壶", en "snow pot". The
//     palette/object pairing is frequent enough that a short-name query
//     resolves to dozens of distinct works.
//   * Each intro is exactly 60 whitespace fields in every language, and the
//     final field is a distinctive aligned compound noun (e.g. 梅壶,
//     plum-pot). No field is dropped by tokenisation.
//   * Accession numbers are unique across the catalog. The primary accession
//     is exposed as every candidate's 原馆藏号.
//   * A handful of works deliberately carry an empty title in one translation
//     so empty-title handling is exercised against real catalog data.

const V = require('./vocabulary');

const WORKS = 6000;
const INTRO_TOKENS = 60;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Skewed draw: deterministic and concentrates choices on frequent terms so
// postings lists have a meaningful shape without zero-weight noise.
function pick(table, rand, skew = 1.6) {
  const u = rand();
  const idx = Math.floor(Math.pow(u, skew) * table.length);
  return table[Math.min(idx, table.length - 1)];
}

function conceptFor(i, rand) {
  return {
    palette: pick(V.PALETTES, rand, 2.0),
    object: pick(V.OBJECTS, rand, 1.2),
    motif: pick(V.MOTIFS, rand, 1.5),
    material: pick(V.MATERIALS, rand, 1.2),
    craft: pick(V.CRAFTS, rand, 1.4),
    shape: pick(V.SHAPES, rand, 1.8),
    use: pick(V.USES, rand, 1.6),
    era: pick(V.ERAS, rand, 1.3),
    condition: pick(V.CONDITIONS, rand, 1.7),
    source: i % V.SOURCES.length,
    serial: i,
    room: 1 + Math.floor(rand() * 9),
    shelf: 1 + Math.floor(rand() * 40),
    proseA: 2 + ((i * 7) % (V.PROSE.length - 2)),
    proseB: 2 + ((i * 11 + 5) % (V.PROSE.length - 2)),
  };
}

// The primary accession is the displayed 原馆藏号. It is derived from the
// globally unique serial, so the numeric part identifies exactly one work.
function primaryAccession(c) {
  return `${V.SOURCES[c.source][0]}${1000000 + c.serial}`;
}

function accessionsFor(c, primary) {
  const p = V.SOURCES[c.source][0];
  return [
    primary,
    `${p}${String(200000 + c.serial).slice(0, 6)}.${String(c.room).padStart(2, '0')}.${String(c.shelf).padStart(2, '0')}`,
    `${p}藏${String(1000 + c.serial).padStart(5, '0')}`,
    `${p}-${String(c.serial + 1).padStart(6, '0')}`,
    `${p}${String((c.serial * 13 + 7) % 1000000).padStart(6, '0')}号`,
  ];
}

function titleFor(c, lang) {
  const k = V.L.indexOf(lang);
  const p = c.palette[k];
  const o = c.object[k];
  switch (lang) {
    case 'zh':
    case 'ja':
      return `${p}${o}`;
    case 'de':
    case 'en':
      return `${p} ${o.replace(/\s+/g, '-')}`;
    case 'fr':
      return `${o.replace(/\s+/g, '-')} ${p}`;
    default:
      throw new Error(`unknown language: ${lang}`);
  }
}

// The final intro field is a compound of the work's motif and object. It is
// one whitespace-delimited field in every language, so the "60th word"
// assertion holds identically for CJK and Latin scripts.
function tailFor(c, lang) {
  const k = V.L.indexOf(lang);
  const m = c.motif[k];
  const o = c.object[k];
  const compact = (s) => s.replace(/\s+/g, '-');
  switch (lang) {
    case 'zh':
    case 'ja':
    case 'de':
      return `${compact(m)}${compact(o)}`;
    case 'en':
      return `${compact(m)}-${compact(o)}`;
    case 'fr':
      return `${compact(o)}-${compact(m)}`;
    default:
      throw new Error(`unknown language: ${lang}`);
  }
}

function introWordsFor(c, lang, workIndex, limit) {
  const k = V.L.indexOf(lang);
  const glue = V.GLUE[lang];
  const rand = mulberry32((0x9e3779b1 ^ (workIndex * 2654435761) ^ (k * 40503)) >>> 0);

  const sentences = [
    [c.palette[k], c.material[k], c.object[k], V.PROSE[0][k]],
    [c.motif[k], c.craft[k], c.shape[k], V.PROSE[1][k]],
    [c.era[k], c.use[k], c.object[k], V.PROSE[2][k]],
    [c.condition[k], c.material[k], c.palette[k], V.PROSE[3][k]],
    [V.SOURCES[c.source][k + 1], c.motif[k], c.craft[k], V.PROSE[4][k]],
    [V.PROSE[c.proseA][k], c.shape[k], c.era[k], V.PROSE[c.proseB][k]],
  ];

  const toks = [];
  for (let s = 0; s < sentences.length; s++) {
    const fact = sentences[s];
    toks.push(fact[0]);
    toks.push(glue[(workIndex + toks.length) % glue.length]);
    toks.push(fact[1]);
    if (rand() < 0.5) toks.push(glue[(workIndex + toks.length + 3) % glue.length]);
    toks.push(fact[2]);
    toks.push(fact[3]);
  }

  while (toks.length < limit) {
    const row = pick(V.PROSE, rand, 1.8)[k];
    const isCjk = lang === 'zh' || lang === 'ja';
    if (isCjk && Array.from(row).length > 1) {
      for (const ch of Array.from(row)) {
        if (toks.length >= limit) break;
        toks.push(ch);
      }
    } else {
      toks.push(row);
    }
  }
  toks.length = limit;
  return toks.map((t) => t.replace(/\s+/g, '_'));
}

// A small, deterministic set of works with an empty title in one language.
function emptiesFor(serial) {
  if (serial % 1000 !== 0) return null;
  const lang = ['fr', 'de', 'en'][Math.floor(serial / 1000) % 3];
  return lang;
}

function build() {
  const works = [];
  const byId = new Map();
  const accessionOwner = new Map();

  for (let i = 0; i < WORKS; i++) {
    const rand = mulberry32((i + 1) * 0x85ebca6b);
    const c = conceptFor(i, rand);
    const primary = primaryAccession(c);
    const emptyLang = emptiesFor(i);
    const translations = {};

    for (const lang of V.LANGUAGES) {
      const words = introWordsFor(c, lang, i, INTRO_TOKENS - 1);
      words.push(tailFor(c, lang));
      const title = emptyLang === lang ? '' : titleFor(c, lang);
      translations[lang] = {
        lang,
        title,
        intro: words.join(' '),
        introWords: words,
        tail: words[INTRO_TOKENS - 1],
      };
    }

    const accessions = accessionsFor(c, primary);
    for (const a of accessions) {
      if (accessionOwner.has(a)) {
        throw new Error(`accession collision ${a} between ${accessionOwner.get(a)} and W${i}`);
      }
      accessionOwner.set(a, `W${i}`);
    }

    const sourceRow = V.SOURCES[c.source];
    const sourceName = {};
    for (const lang of V.LANGUAGES) sourceName[lang] = sourceRow[V.L.indexOf(lang) + 1];

    const work = {
      id: `W${String(i).padStart(6, '0')}`,
      concept: c,
      translations,
      accessions,
      primaryAccession: primary,
      source: sourceRow[0],
      sourceName,
    };
    works.push(work);
    byId.set(work.id, work);
  }

  return { works, byId };
}

module.exports = { build, mulberry32, WORKS, INTRO_TOKENS, primaryAccession, tailFor, titleFor };
