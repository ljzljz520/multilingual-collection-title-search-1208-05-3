// Load benchmark: four workers, 50 queries per second, report P50/P99 latency
// for complete results.
//
// Starts the clustered server itself (four workers) on a private port, drives
// it with a fixed number of in-flight requests until the target rate is
// reached, then asserts the P99 budget. HTTP keep-alive is used, matching a
// real client.
//
// Run: node bench/load.js [--qps=50] [--seconds=30] [--workers=4]

const http = require('http');
const cluster = require('cluster');
const assert = require('assert');

function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? Number(hit.split('=')[1]) : fallback;
}

const QPS = arg('qps', 50);
const SECONDS = arg('seconds', 30);
const WORKERS = arg('workers', 4);
const PORT = arg('port', 8620);
const P99_BUDGET_MS = arg('p99', 240);

if (cluster.isPrimary) {
  const { spawn } = require('child_process');
  const started = Date.now();
  const child = spawn(process.execPath, [__dirname + '/../server.js'], {
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      WORKERS: String(WORKERS),
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const ready = new Promise((resolve) => {
    child.stdout.on('data', () => {});
    const probe = () => {
      const req = http.get(`http://127.0.0.1:${PORT}/healthz`, (res) => {
        res.resume();
        if (res.statusCode === 200) return resolve();
        setTimeout(probe, 50);
      });
      req.on('error', () => setTimeout(probe, 50));
    };
    probe();
  });

  ready.then(async () => {
    console.log(`server up on ${PORT} with ${WORKERS} workers in ${Date.now() - started} ms`);
    const client = new Client();
    const totals = { ok: 0, err: 0 };
    const latencies = [];
    const started2 = Date.now();

    // Fixed-rate dispatch on an absolute schedule, so timer drift cannot
    // silently lower the achieved rate.
    const tickMs = 1000 / QPS;
    let issued = 0;
    const deadline = started2 + SECONDS * 1000;
    const inflight = new Set();

    function tick() {
      const now = Date.now();
      if (now >= deadline) return;
      issued++;
      const body = client.nextBody();
      const t0 = process.hrtime.bigint();
      const p = client.request(body).then((res) => {
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        latencies.push(ms);
        if (res.ok) totals.ok++;
        else totals.err++;
        inflight.delete(p);
      }).catch(() => {
        totals.err++;
        inflight.delete(p);
      });
      inflight.add(p);
      const nextAt = started2 + issued * tickMs;
      setTimeout(tick, Math.max(0, nextAt - Date.now()));
    }

    tick();
    await new Promise((r) => setTimeout(r, SECONDS * 1000 + 2000));
    while (inflight.size > 0) await Promise.all(inflight);
    // Measure over the window in which the schedule actually ran, excluding
    // the tail drain, and report issues against the issued count so a
    // scheduling shortfall is visible rather than silently lowering qps.
    const elapsed = (deadline - started2) / 1000;

    latencies.sort((a, b) => a - b);
    const pct = (p) => latencies[Math.min(latencies.length - 1, Math.floor((latencies.length - 1) * p))];
    const summary = {
      workers: WORKERS,
      targetQps: QPS,
      achievedQps: Number((latencies.length / elapsed).toFixed(1)),
      issued,
      requests: latencies.length,
      errors: totals.err,
      p50: Number(pct(0.5).toFixed(2)),
      p95: Number(pct(0.95).toFixed(2)),
      p99: Number(pct(0.99).toFixed(2)),
      max: Number(latencies[latencies.length - 1].toFixed(2)),
      p99Budget: P99_BUDGET_MS,
    };
    console.log(JSON.stringify(summary, null, 2));
    child.kill('SIGTERM');
    if (totals.err > 0) {
      console.error(`FAIL: ${totals.err} request errors`);
      process.exit(1);
    }
    if (summary.p99 > P99_BUDGET_MS) {
      console.error(`FAIL: p99 ${summary.p99} ms exceeds ${P99_BUDGET_MS} ms`);
      process.exit(1);
    }
    console.log(`PASS: p99 ${summary.p99} ms <= ${P99_BUDGET_MS} ms at ${summary.achievedQps} qps on ${WORKERS} workers`);
    process.exit(0);
  }).catch((err) => {
    console.error(err);
    child.kill('SIGTERM');
    process.exit(1);
  });
}

// -------------------------------------------------------------------------
// Client with keep-alive and a rotating query set.
// -------------------------------------------------------------------------
function Client() {
  const generator = require('../src/catalog/generator');
  const catalog = generator.build();
  this.agent = new http.Agent({ keepAlive: true, maxSockets: QPS + 8 });
  this.queries = [];
  const langs = ['zh', 'en', 'fr', 'de', 'ja'];
  // Rotate short names, full intros, empty input and small groups. Full
  // intros dominate the mix because they are the expensive complete-result
  // case the budget is about.
  for (let i = 0; i < 64; i++) {
    const bim = i % 8;
    const lang = langs[i % langs.length];
    const work = catalog.works[(i * 379 + 17) % catalog.works.length];
    if (bim === 6) {
      this.queries.push({ mode: 'single', lang, input: { text: '' } });
    } else if (bim === 7) {
      const members = [];
      for (let m = 0; m < 6; m++) {
        const w2 = catalog.works[(i * 53 + m * 211) % catalog.works.length];
        members.push({ id: `m${m}`, lang: langs[(i + m) % langs.length], text: w2.translations[langs[(i + m) % langs.length]].intro });
      }
      this.queries.push({ mode: 'mixed', inputs: members });
    } else if (bim === 3) {
      this.queries.push({ mode: 'single', lang, text: work.translations[lang].title });
    } else {
      this.queries.push({ mode: 'single', lang, input: { text: work.translations[lang].intro, fieldLimit: 60 } });
    }
  }
  this.idx = 0;
}
Client.prototype.nextBody = function () {
  const q = this.queries[this.idx++ % this.queries.length];
  return Buffer.from(JSON.stringify(q));
};
Client.prototype.request = function (body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        path: '/api/search',
        method: 'POST',
        agent: this.agent,
        headers: { 'content-type': 'application/json', 'content-length': body.length },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ ok: res.statusCode === 200, status: res.statusCode }));
      }
    );
    req.on('error', reject);
    req.end(body);
  });
};
