// Zero-dependency HTTP service.
//
// Startup builds the catalog and all language indexes once, then serves
// queries from memory. One process per core is launched by scripts/serve.sh;
// the P99 target is measured against four such processes.

const http = require('http');
const fs = require('fs');
const path = require('path');
const cluster = require('cluster');
const os = require('os');
const generator = require('./src/catalog/generator');
const vocabulary = require('./src/catalog/vocabulary');
const { buildIndex } = require('./src/search/index');
const engine = require('./src/search/engine');

const PORT = Number(process.env.PORT || 8600);
const PUBLIC = path.join(__dirname, 'public');
const FIXTURE_FILE = path.join(__dirname, 'fixtures', 'queries.json');

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};

const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function loadCatalog() {
  const started = process.hrtime.bigint();
  const catalog = generator.build();
  const index = buildIndex(catalog, vocabulary.LANGUAGES);
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  return { catalog, index, buildMs: ms };
}

function loadFixtures() {
  try {
    const raw = fs.readFileSync(FIXTURE_FILE, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    return null;
  }
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, JSON_HEADERS);
  res.end(text);
}

function sendText(res, status, text, type) {
  res.writeHead(status, { 'content-type': type || 'text/plain; charset=utf-8' });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1e7) {
        reject({ status: 413, message: 'request body too large' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch (err) {
        reject({ status: 400, message: 'invalid JSON body' });
      }
    });
    req.on('error', reject);
  });
}

// Replay each fixed query and compare with its stored expectation. Scores are
// compared exactly because the engine is deterministic; identities are what
// the contract is really about, but the score check catches silent drift too.
function verifyFixtures(catalog, index, fixtures) {
  const simplify = (candidates) =>
    candidates.map((c) => `${c.rank}:${c.workId}:${c.accession}:${c.score}`).join('|');

  let passed = 0;
  const failures = [];
  for (const q of fixtures.queries) {
    let actual;
    if (q.mode === 'single') {
      const input = { text: q.text };
      if (q.fieldLimit) input.fieldLimit = q.fieldLimit;
      actual = engine.run(catalog, index, { mode: 'single', lang: q.lang, input }).candidates;
      const expected = q.expected;
      if (simplify(actual) === simplify(expected)) passed++;
      else failures.push({ id: q.id, firstDivergence: firstDiff(actual, expected) });
    } else {
      const r = engine.run(catalog, index, { mode: q.mode, lang: q.lang, inputs: q.inputs });
      const actualSig = r.groups.map((g) => `${g.id}:${simplify(g.candidates)}`).join('||');
      const expectedSig = q.expected.map((g) => `${g.id}:${simplify(g.candidates)}`).join('||');
      if (actualSig === expectedSig) passed++;
      else failures.push({ id: q.id });
    }
  }
  return { total: fixtures.queries.length, passed, failed: failures.length, failures };
}

function firstDiff(actual, expected) {
  const n = Math.max(actual.length, expected.length);
  for (let i = 0; i < n; i++) {
    const a = actual[i];
    const e = expected[i];
    if (!a || !e || a.workId !== e.workId || a.accession !== e.accession) {
      return { rank: i + 1, actual: a ? a.workId : null, expected: e ? e.workId : null };
    }
  }
  return null;
}

function serveStatic(req, res, pathname) {  const rel = pathname === '/' ? '/index.html' : pathname;
  // Only files directly under public/ are served; traversal is rejected.
  if (rel.includes('..')) return sendText(res, 400, 'bad path');
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC)) return sendText(res, 400, 'bad path');
  fs.readFile(file, (err, data) => {
    if (err) return sendText(res, 404, 'not found');
    const type = STATIC_TYPES[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'content-type': type });
    res.end(data);
  });
}

function start() {
  const { catalog, index, buildMs } = loadCatalog();
  const fixtures = loadFixtures();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(url.pathname);

    try {
      if (req.method === 'GET' && (pathname === '/healthz' || pathname === '/api/healthz')) {
        return sendJson(res, 200, {
          ok: true,
          works: catalog.works.length,
          languages: vocabulary.LANGUAGES,
          buildMs: Math.round(buildMs),
          pid: process.pid,
        });
      }

      if (req.method === 'GET' && pathname === '/api/languages') {
        return sendJson(res, 200, { languages: vocabulary.LANGUAGES, capacity: engine.GROUP_CAPACITY, topK: engine.TOP_K });
      }

      if (req.method === 'GET' && pathname === '/api/fixtures') {
        if (!fixtures) return sendJson(res, 404, { error: 'fixtures not generated; run node tools/make-fixtures.js' });
        return sendJson(res, 200, fixtures);
      }

      // Replays the 40 fixed queries against the live index and compares each
      // result with the stored expectation, so the fixture file is verified
      // rather than merely served.
      if (req.method === 'GET' && pathname === '/api/fixtures/verify') {
        if (!fixtures) return sendJson(res, 404, { error: 'fixtures not generated; run node tools/make-fixtures.js' });
        return sendJson(res, 200, verifyFixtures(catalog, index, fixtures));
      }

      if (req.method === 'POST' && pathname === '/api/search') {
        let body;
        try {
          body = await readBody(req);
        } catch (err) {
          return sendJson(res, err.status || 400, { error: err.message || 'bad request' });
        }
        let result;
        try {
          result = engine.run(catalog, index, body || {});
        } catch (err) {
          if (err && err.status) return sendJson(res, err.status, { error: err.message });
          throw err;
        }
        return sendJson(res, 200, result);
      }

      if (req.method === 'GET') return serveStatic(req, res, pathname);
      return sendJson(res, 405, { error: 'method not allowed' });
    } catch (err) {
      const message = err && err.message ? err.message : 'internal error';
      sendJson(res, 500, { error: message });
    }
  });

  server.keepAliveTimeout = 120000;
  server.headersTimeout = 125000;
  server.listen(PORT, '127.0.0.1', () => {
    process.stdout.write(`search service listening on 127.0.0.1:${PORT} (built in ${Math.round(buildMs)} ms)\n`);
  });

  return server;
}

if (require.main === module) {
  const workers = Number(process.env.WORKERS || 0);
  if (workers > 0 && cluster.isPrimary) {
    // One worker per core. Each worker owns a full copy of the catalog and
    // indexes, so no query ever crosses a process boundary.
    for (let i = 0; i < workers; i++) cluster.fork({ WORKER_INDEX: String(i) });
    cluster.on('exit', (worker) => {
      process.stderr.write(`worker ${worker.process.pid} exited; restarting\n`);
      cluster.fork();
    });
  } else {
    start();
  }
}

module.exports = { start, loadCatalog };
