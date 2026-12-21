/**
 * Micro-benchmark: old vs new recommendation engine.
 *
 *   node scripts/bench-recommend.mjs [iterations]
 *
 * The old engine is extracted from git HEAD into tmp/old-recommend.mjs so this
 * can be re-run without touching the working tree. It is a benchmark, not a
 * test: run it when changing the engine, and read the printed ratio rather than
 * asserting on timings (CI machines vary).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { hydrateDataset } from '../src/dataset.mjs';
import { mergeDatasets } from '../src/merge.mjs';
import { recommend as recommendNew } from '../src/recommend.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const iterations = Number(process.argv[2]) || 200;

// --- build the old engine next to src/ so its relative imports resolve ---
mkdirSync(join(root, 'tmp'), { recursive: true });
const oldPath = join(root, 'tmp', 'old-recommend.mjs');
let oldSource;
try {
  oldSource = readFileSync(oldPath, 'utf8');
} catch {
  oldSource = execFileSync('git', ['show', 'HEAD:src/recommend.mjs'], {
    cwd: root,
    encoding: 'utf8',
  });
  writeFileSync(oldPath, oldSource);
}
const { recommend: recommendOld } = await import(`../tmp/old-recommend.mjs?t=${Date.now()}`);

// --- real merged dataset ---
const load = (f) => hydrateDataset(JSON.parse(readFileSync(join(root, 'public/data', f), 'utf8')));
const ds = hydrateDataset(mergeDatasets(load('data.json'), load('data-stratz.json'), { label: 'bench' }));

const scenarios = [
  { enemyPicks: [], ourPicks: [] },
  { enemyPicks: [36], ourPicks: [] },               // NEC
  { enemyPicks: [36, 94], ourPicks: [1, 2] },        // NEC + Medusa
  { enemyPicks: [36, 94, 9, 15, 21], ourPicks: [1, 2, 3] },
];
const opts = (s) => ({ ...s, banned: [], mode: 'counter', limit: 200 });

// Correctness gate: both engines must return the same hero ids and scores.
for (const s of scenarios) {
  const a = recommendOld(ds, opts(s));
  const b = recommendNew(ds, opts(s));
  if (a.length !== b.length) throw new Error('engine output length differs');
  for (let i = 0; i < a.length; i++) {
    if (a[i].heroId !== b[i].heroId || Math.abs(a[i].total - b[i].total) > 1e-9) {
      throw new Error(`engine output differs at ${i}: ${a[i].heroId}/${a[i].total} vs ${b[i].heroId}/${b[i].total}`);
    }
  }
}

function bench(fn, s, n) {
  for (let i = 0; i < 10; i++) fn(ds, opts(s)); // warm-up
  const t0 = performance.now();
  for (let i = 0; i < n; i++) fn(ds, opts(s));
  return performance.now() - t0;
}

let totalOld = 0;
let totalNew = 0;
console.log(`iterations per scenario: ${iterations}   (dataset: ${ds.meta?.label ?? 'merged'}, ${Object.keys(ds.matchups).length} heroes)`);
console.log('scenario                      old ms/op   new ms/op   speedup');
for (const [i, s] of scenarios.entries()) {
  const oldMs = bench(recommendOld, s, iterations) / iterations;
  const newMs = bench(recommendNew, s, iterations) / iterations;
  totalOld += oldMs;
  totalNew += newMs;
  console.log(
    `${String(i + 1).padEnd(3)} enemy=${String(s.enemyPicks.length)} our=${String(s.ourPicks.length)}          ` +
      `${oldMs.toFixed(3).padStart(8)}   ${newMs.toFixed(3).padStart(8)}   ${(oldMs / newMs).toFixed(2)}x`
  );
}
console.log(
  `TOTAL (sum of per-op averages)  ${totalOld.toFixed(3).padStart(8)}   ${totalNew.toFixed(3).padStart(8)}   ` +
    `${(totalOld / totalNew).toFixed(2)}x`
);
