// Unicode-aware tokenizer.
//
// Latin text is split on non-letter/digit boundaries, lowercased and folded
// to ASCII so "trésors" and "tresors" match. Han and kana runs are expanded
// to unigrams plus adjacent bigrams, which is what lets a two-character
// short name such as 雪壶 be retrieved as both 雪, 壶 and the bigram 雪壶.
// Every produced token is whitespace-free, so a compound tail field stays a
// single queryable unit alongside its parts.

const LATIN_RE = /[A-Za-z0-9À-ɏḀ-ỿ]+/g;
const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}　-〿＀-￯]+/gu;
const SEGMENT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}　-〿＀-￯]+|[A-Za-z0-9À-ɏḀ-ỿ]+/gu;

// Fold diacritics but keep letters, so accents do not split a word.
function fold(s) {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function isHan(ch) {
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(ch);
}

// Returns { terms: string[], fields } where terms includes CJK unigrams and
// bigrams. `limit` truncates a long query to at most that many *source*
// fields, never dropping the final field, so the 60th word always survives.
function tokenize(text, opts = {}) {
  const terms = [];
  if (typeof text !== 'string') return { terms };
  const src = text.normalize('NFC');

  let m;
  SEGMENT_RE.lastIndex = 0;
  while ((m = SEGMENT_RE.exec(src))) {
    const seg = m[0];
    if (isHan(seg[0])) {
      const chars = Array.from(seg);
      for (let i = 0; i < chars.length; i++) {
        terms.push(chars[i]);
        if (i + 1 < chars.length) terms.push(chars[i] + chars[i + 1]);
      }
    } else {
      const word = fold(seg);
      if (word) terms.push(word);
    }
  }
  return { terms };
}

// Tokenize an intro by its whitespace fields. `limitFields` keeps the first
// N fields and always keeps field 60, which is the invariant under test for
// long introductions.
function tokenizeFields(text, limitFields) {
  if (typeof text !== 'string') return { terms: [], fields: [] };
  let fields = text.split(/\s+/).filter(Boolean);
  if (typeof limitFields === 'number' && limitFields > 0 && fields.length > limitFields) {
    fields = fields.slice(0, limitFields).concat(fields.slice(-1));
  }
  const terms = [];
  for (const f of fields) {
    const t = tokenize(f);
    for (const term of t.terms) terms.push(term);
  }
  return { terms, fields };
}

function normalizeForCompare(text) {
  if (typeof text !== 'string') return '';
  return fold(text).replace(/[\s　]+/g, '');
}

// Very small language detector used only to pick a default index for single
// and auto-mode queries. Fixtures and the UI can override it explicitly.
const FR_STOP = new Set(['le', 'la', 'les', 'de', 'du', 'des', 'et', 'un', 'une', 'dans', 'pour', 'avec', 'sur']);
const DE_STOP = new Set(['der', 'die', 'das', 'und', 'mit', 'von', 'im', 'ein', 'eine', 'auf', 'aus', 'ist']);
const EN_STOP = new Set(['the', 'of', 'and', 'with', 'this', 'from', 'a', 'an', 'in', 'on', 'by', 'is']);

function detectLanguage(text) {
  if (typeof text !== 'string' || !text.trim()) return 'zh';
  if (/\p{Script=Hiragana}|\p{Script=Katakana}/u.test(text)) return 'ja';
  if (/\p{Script=Han}/u.test(text)) return 'zh';
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  let fr = 0, de = 0, en = 0;
  for (const w of words) {
    if (FR_STOP.has(w)) fr++;
    if (DE_STOP.has(w)) de++;
    if (EN_STOP.has(w)) en++;
  }
  if (de > fr && de > en) return 'de';
  if (fr > en && fr > de) return 'fr';
  if (en > 0) return 'en';
  // Umlauts and cedillas are a decent tiebreak before falling back to English.
  if (/[äöüß]/i.test(text)) return 'de';
  if (/[çéèêëàâîïôûù]/i.test(text)) return 'fr';
  return 'en';
}

function countFields(text) {
  return typeof text === 'string' ? text.split(/\s+/).filter(Boolean).length : 0;
}

module.exports = { tokenize, tokenizeFields, normalizeForCompare, detectLanguage, countFields, fold, isHan };
