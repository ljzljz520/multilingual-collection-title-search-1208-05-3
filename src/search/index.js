// Inverted index over every translation of every work.
//
// One index per language. A work contributes one document per language, and
// every hit is keyed by the work id, so a work is attributed consistently no
// matter how a batch is arranged.
//
// Scoring is BM25 with a title weight. All ties break on work id, which makes
// candidate order fully deterministic. Query evaluation never mutates shared
// state: each call allocates its own score buffer.

const { tokenize, normalizeForCompare } = require('./tokenizer');

const K1 = 1.2;
const B = 0.75;
const TITLE_WEIGHT = 4.0;

function buildIndex(catalog, langs) {
  const indexes = new Map();
  const n = catalog.works.length;

  for (const lang of langs) {
    const postings = new Map();
    const docLen = new Float64Array(n);
    const docs = new Array(n);
    const titleNorm = new Map();

    for (let d = 0; d < n; d++) {
      const work = catalog.works[d];
      docs[d] = work.id;
      const tr = work.translations[lang];

      const titleTerms = tr.title ? tokenize(tr.title).terms : [];
      const introTerms = tr.intro ? tokenize(tr.intro).terms : [];
      // CJK titles collapse to unigrams plus a single bigram; weighting the
      // title terms keeps a short-name query ahead of intro-only matches.
      docLen[d] = titleTerms.length * TITLE_WEIGHT + introTerms.length;

      if (tr.title) {
        const norm = normalizeForCompare(tr.title);
        let ids = titleNorm.get(norm);
        if (!ids) titleNorm.set(norm, (ids = []));
        ids.push(d);
      }

      const add = (terms, weight) => {
        for (const t of terms) {
          let p = postings.get(t);
          if (!p) postings.set(t, (p = { docs: [], tf: [] }));
          const last = p.docs.length - 1;
          if (last >= 0 && p.docs[last] === d) {
            p.tf[last] += weight;
          } else {
            p.docs.push(d);
            p.tf.push(weight);
          }
        }
      };
      add(titleTerms, TITLE_WEIGHT);
      add(introTerms, 1.0);
    }

    const compact = new Map();
    let totalLen = 0;
    for (let d = 0; d < n; d++) totalLen += docLen[d];
    const avgLen = totalLen / n;

    for (const [term, p] of postings) {
      const m = p.docs.length;
      const docsArr = new Int32Array(m);
      const tfArr = new Float32Array(m);
      for (let i = 0; i < m; i++) {
        docsArr[i] = p.docs[i];
        tfArr[i] = p.tf[i];
      }
      const idf = Math.log(1 + (n - m + 0.5) / (m + 0.5));
      compact.set(term, { docs: docsArr, tf: tfArr, idf, df: m });
    }

    indexes.set(lang, { lang, n, postings: compact, docLen, avgLen, titleNorm, docs });
  }
  return indexes;
}

// Evaluate one query against one language index, returning up to `limit`
// ranked candidates. `scores` is the caller-owned, zero-filled buffer.
function searchLanguage(index, terms, queryNorm, limit, scores) {
  const { postings, docLen, avgLen } = index;
  const used = new Set();
  const seenTerm = new Set();

  for (const t of terms) {
    if (seenTerm.has(t)) continue;
    seenTerm.add(t);
    const p = postings.get(t);
    if (!p) continue;
    const { docs, tf, idf } = p;
    for (let i = 0; i < docs.length; i++) {
      const d = docs[i];
      const denom = tf[i] + K1 * (1 - B + B * (docLen[d] / avgLen));
      scores[d] += (idf * tf[i] * (K1 + 1)) / denom;
      used.add(d);
    }
  }

  // A query that is exactly a title should rank its titles first even if the
  // BM25 order already does; this is a stable secondary bonus.
  const touched = Array.from(used);
  if (queryNorm) {
    const exact = index.titleNorm.get(queryNorm);
    if (exact) {
      for (const d of exact) {
        scores[d] += 5.0;
        if (!used.has(d)) touched.push(d);
      }
    }
  }

  touched.sort((a, b) => (scores[b] - scores[a]) || (a - b));
  if (touched.length > limit) touched.length = limit;
  return touched.map((d) => ({ doc: d, score: scores[d] }));
}

module.exports = { buildIndex, searchLanguage, K1, B, TITLE_WEIGHT };
