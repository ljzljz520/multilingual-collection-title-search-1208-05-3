// Query orchestration.
//
// Modes:
//   single - one input scored against one language index.
//   equal  - an equal-member batch (up to GROUP_CAPACITY inputs) sharing one
//            language. Every member is scored independently against the same
//            language index.
//   mixed  - a cross-language batch. Every member is scored against its own
//            language index.
//
// Batch invariance is true by construction: each input is evaluated from its
// own terms only. The only reusable state is a per-language score buffer that
// is zeroed before every member, so a neighbour's length or position cannot
// influence a candidate's order or work attribution.

const { tokenizeFields, detectLanguage, normalizeForCompare } = require('./tokenizer');
const { searchLanguage } = require('./index');

const TOP_K = 10;
const GROUP_CAPACITY = 8;

function makeBuffers(index) {
  const buffers = new Map();
  for (const [lang, idx] of index) buffers.set(lang, new Float64Array(idx.n));
  return buffers;
}

function resolveLang(input, groupLang) {
  if (groupLang && groupLang !== 'auto') return groupLang;
  if (input.lang && input.lang !== 'auto') return input.lang;
  return detectLanguage(input.text || '');
}

function candidateRecord(catalog, work, score, lang) {
  const tr = work.translations[lang] || work.translations.zh;
  const intro = tr.intro || '';
  return {
    rank: 0,
    workId: work.id,
    score: Math.round(score * 1e6) / 1e6,
    title: tr.title,
    lang,
    source: work.source,
    sourceName: work.sourceName.zh,
    accession: work.primaryAccession,
    accessions: work.accessions,
    snippet: intro ? intro.split(' ').slice(0, 12).join(' ') : '',
  };
}

// Score one input. Pure with respect to the batch: reads only the input and
// the immutable index, and borrows a buffer that it zeroes first.
function scoreInput(index, buffers, catalog, input, groupLang) {
  const lang = resolveLang(input, groupLang);
  const idx = index.get(lang);
  if (!idx) throw { status: 400, message: `unsupported language: ${lang}` };

  const fieldLimit =
    typeof input.fieldLimit === 'number' && input.fieldLimit > 0 ? input.fieldLimit : 0;
  const { terms, fields } = tokenizeFields(input.text, fieldLimit);
  const queryNorm = normalizeForCompare(input.text || '');
  const scores = buffers.get(lang);
  scores.fill(0);

  const hits = searchLanguage(idx, terms, queryNorm, TOP_K, scores);
  const candidates = hits.map((h, i) => {
    const rec = candidateRecord(catalog, catalog.byId.get(idx.docs[h.doc]), h.score, lang);
    rec.rank = i + 1;
    return rec;
  });
  return { lang, termCount: terms.length, fieldCount: fields.length, candidates };
}

function validateInput(input, i) {
  if (!input || typeof input.text !== 'string') {
    throw { status: 400, message: `input ${i} must have a string text` };
  }
}

function run(catalog, index, request) {
  const buffers = makeBuffers(index);
  const mode = request.mode || 'single';

  if (mode === 'single') {
    const input = Object.assign({ text: '' }, request.input || {});
    if (request.text !== undefined) input.text = request.text;
    if (request.lang !== undefined) input.groupLang = request.lang;
    validateInput(input, 0);
    const r = scoreInput(index, buffers, catalog, input, request.lang && request.lang !== 'auto' ? request.lang : null);
    return {
      mode: 'single',
      lang: r.lang,
      termCount: r.termCount,
      fieldCount: r.fieldCount,
      candidates: r.candidates,
    };
  }

  if (mode === 'equal' || mode === 'mixed') {
    const inputs = Array.isArray(request.inputs) ? request.inputs : [];
    if (inputs.length === 0) throw { status: 400, message: 'group must contain at least one input' };
    if (inputs.length > GROUP_CAPACITY) {
      throw { status: 400, message: `group exceeds capacity ${GROUP_CAPACITY}` };
    }
    if (mode === 'equal' && (!request.lang || request.lang === 'auto')) {
      // An equal-member batch must share a concrete language, because
      // identical scoring across members is the point of the mode.
      throw { status: 400, message: 'equal mode requires a concrete lang' };
    }
    const groupLang = mode === 'equal' ? request.lang : 'auto';
    const groups = inputs.map((input, i) => {
      validateInput(input, i);
      const r = scoreInput(index, buffers, catalog, input, groupLang);
      return {
        id: input.id != null ? input.id : i,
        lang: r.lang,
        termCount: r.termCount,
        fieldCount: r.fieldCount,
        candidates: r.candidates,
      };
    });

    const merged = mergeGroups(groups, TOP_K);
    return {
      mode,
      groupLength: groups.length,
      capacity: GROUP_CAPACITY,
      groupLang,
      groups,
      merged,
    };
  }

  throw { status: 400, message: `unknown mode: ${mode}` };
}

// Display-only union of the per-member candidates. Merging is not the
// structure under invariance test; the per-member `groups` arrays are.
function mergeGroups(groups, limit) {
  const seen = new Set();
  const flat = [];
  for (const g of groups) {
    for (const c of g.candidates) {
      if (seen.has(c.workId)) continue;
      seen.add(c.workId);
      flat.push(c);
    }
  }
  flat.sort((a, b) => (b.score - a.score) || (a.workId < b.workId ? -1 : 1));
  return flat.slice(0, limit).map((c, i) => Object.assign({}, c, { rank: i + 1 }));
}

module.exports = { run, scoreInput, TOP_K, GROUP_CAPACITY, makeBuffers };
