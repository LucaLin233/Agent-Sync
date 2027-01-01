// Shared fail-safe child-process scenario runners for lock concurrency tests.
// Every child has its own hard deadline; every parent scenario reaps all children
// and removes its private scenario directory in finally (even on assertion failure).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MOD_URL = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), '..', 'claude-daemon-sync.mjs')).href;
const ORIGIN = 'https://a-gateway.example.invalid';

function cfgJson(lockFile) {
  return JSON.stringify({
    pidFile: join(lockFile, '..', 'unused.pid'),
    lockFile,
    clientModule: join(lockFile, '..', 'unused-client.mjs'),
    staleLockMs: 60000,
    providers: [{ provider: 'claude-a', origin: ORIGIN, apiKey: undefined, apiKeyEnv: 'KEY_A' }],
  });
}

function spawnTracked(children, args, env) {
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const entry = { child, settled: false, result: null };
  entry.done = new Promise((resolve) => {
    let out = '', err = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.once('error', (e) => { err += String(e.message || e); });
    child.once('close', (code, signal) => {
      entry.settled = true;
      entry.result = { code, signal, out, err };
      resolve(entry.result);
    });
  });
  children.push(entry);
  return entry;
}

async function reapAll(children) {
  const unsettled = [];
  await Promise.all(children.map(async (entry) => {
    if (!entry.settled) {
      try { entry.child.kill('SIGKILL'); } catch {}
    }
    await new Promise((resolve) => {
      if (entry.settled) return resolve();
      const t = setTimeout(resolve, 3000);
      entry.done.then(() => { clearTimeout(t); resolve(); });
    });
    if (!entry.settled) unsettled.push(entry);
  }));
  return unsettled;
}

function baseEnv(dir) {
  return { PATH: '/usr/bin:/bin', TMPDIR: dir, HOME: dir };
}


function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function reviewDriverSrc(brokenLock) {
  return [
    `import { runSync } from ${JSON.stringify(MOD_URL)};`,
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
    'const [cfgText, lockFile, patchCountFile, startedMarker, gateFile, role] = process.argv.slice(1);',
    'const cfg = JSON.parse(cfgText); cfg.lockFile = lockFile;',
    'const state = { models: [{ id: "claude-old-1", label: "Old", isDefault: true }] };',
    'const fakeClient = {',
    '  async connect() {}, async close() {},',
    '  async getDaemonStatus() { return { serverId: "srv_synthetic01" }; },',
    '  async getDaemonConfig() { return { config: { providers: { "claude-a": { extends: "claude", models: state.models } } } }; },',
    '  async patchDaemonConfig(p) {',
    '    if (role === "A") {',
    '      state.models = p.providers["claude-a"].models;',
    '      writeFileSync(patchCountFile, String(Number(readFileSync(patchCountFile, "utf8")) + 1));',
    '      writeFileSync(startedMarker, "started\\n");',
    '      const t0 = Date.now();',
    '      while (!existsSync(gateFile)) {',
    '        if (Date.now() - t0 > 8000) process.exit(7);',
    '        await new Promise((r) => setTimeout(r, 10));',
    '      }',
    '    } else {',
    '      writeFileSync(patchCountFile, readFileSync(patchCountFile, "utf8") + "\\nB-WRITTEN");',
    '      throw new Error("unexpected concurrent patch");',
    '    }',
    '  },',
    '};',
    ...(brokenLock ? [
      'const brokenLock = () => {',
      '  const release = () => {};',
      '  release.stillHeld = () => true;',
      '  return release;',
      '};',
    ] : []),
    'const res = await runSync({',
    '  config: cfg, apply: true,',
    `  env: { ORIGIN_A_URL: "${ORIGIN}", KEY_A: "fake-key" },`,
    '  fetchImpl: async () => new Response(JSON.stringify({ has_more: false, data: [{ id: "claude-sonnet-5-6" }] }), { status: 200, headers: { "content-type": "application/json" } }),',
    '  createClient: async () => fakeClient,',
    '  readIdentity: () => ({ endpoint: "unix:///fake.sock", serverId: "srv_synthetic01" }),',
    '  log: () => {},',
    ...(brokenLock ? ['  acquireLockImpl: brokenLock,'] : []),
    '});',
    'process.stdout.write(JSON.stringify(res));',
  ].join('\n');
}

export async function runReviewRaceScenario({ brokenLock = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cds-race-'));
  const lockFile = join(dir, 'review-race.lock');
  const patchCountFile = join(dir, 'patch-count');
  const startedMarker = join(dir, 'a-patch-in-flight');
  const gateFile = join(dir, 'release-a-gate');
  const children = [];
  let failed = false;
  try {
    writeFileSync(patchCountFile, '0');
    writeFileSync(lockFile, 'old-stale-looking-content\n', { mode: 0o600 });
    const past = new Date(Date.now() - 3600000);
    utimesSync(lockFile, past, past);
    const lockIno = statSync(lockFile).ino;
    const cfgText = cfgJson(lockFile);

    const a = spawnTracked(children, ['--input-type=module', '-e', reviewDriverSrc(brokenLock), cfgText, lockFile, patchCountFile, startedMarker, gateFile, 'A'], baseEnv(dir));
    const tWait = Date.now();
    while (!existsSync(startedMarker)) {
      if (Date.now() - tWait > 5000) throw new Error('A never entered in-flight patch');
      if (a.settled) throw new Error(`A exited early: ${a.result?.code} ${a.result?.err}`);
      await new Promise((r) => setTimeout(r, 15));
    }

    utimesSync(lockFile, past, past);
    const roles = brokenLock ? ['B'] : ['B', 'C'];
    const others = roles.map((role) => spawnTracked(children,
      ['--input-type=module', '-e', reviewDriverSrc(false), cfgText, lockFile, patchCountFile, startedMarker, gateFile, role],
      baseEnv(dir)));

    const otherResults = await withTimeout(Promise.all(others.map((o) => o.done)), 5000, 'other drivers timed out');
    if (brokenLock) {
      // Negative control: the broken mutex must let B write while A is still
      // in-flight. Do not treat an early A exit, timeout, or a locked B result
      // as the expected mutex failure: prove A is still in-flight after B
      // wrote, then release the gate and require A to exit cleanly with its
      // patch completed before triggering the designated mutual-exclusion
      // assertion.
      const r = otherResults[0];
      assert.equal(r.code, 0, `contender exited non-zero: ${r.err}`);
      const parsed = JSON.parse(r.out);
      assert.equal(readFileSync(patchCountFile, 'utf8'), '1\nB-WRITTEN',
        'R11 broken-lock fixture did not let the contender bypass mutual exclusion');
      assert.equal(parsed.skipped, undefined,
        'R11 negative control invalid: broken lock still returned locked');
      if (a.settled) {
        throw new Error(`R11 negative control invalid: A exited before gate release (code ${a.result?.code})`);
      }
      assert.equal(a.result, null, 'A must still be in-flight after B wrote');
      assert.equal(a.child.exitCode, null, 'A process must not have exited before gate release');
      assert.equal(existsSync(startedMarker), true, 'A in-flight marker disappeared after B wrote');

      writeFileSync(gateFile, 'go\n');
      const aRes = await withTimeout(a.done, 6000, 'A timed out after gate release');
      assert.equal(aRes.code, 0, `A driver failed after gate release: ${aRes.err}`);
      const aJson = JSON.parse(aRes.out);
      assert.equal(aJson.ok, true, 'A sync did not finish successfully after gate release');
      assert.equal(aJson.results[0].action, 'updated', 'A patch did not complete after gate release');
      assert.equal(readFileSync(patchCountFile, 'utf8'), '1\nB-WRITTEN',
        'A patch completion state changed unexpectedly after gate release');

      assert.fail('R11 expected mutex failure: broken lock allowed contender past mutual exclusion');
    }
    for (const r of otherResults) {
      assert.equal(r.code, 0, `contender exited non-zero: ${r.err}`);
      const parsed = JSON.parse(r.out);
      assert.deepEqual(parsed, { ok: true, skipped: 'locked' });
    }
    assert.equal(readFileSync(patchCountFile, 'utf8'), '1', 'contenders wrote while A patch in-flight');
    assert.equal(statSync(lockFile).ino, lockIno, 'lock inode replaced during in-flight patch');
    assert.equal(readFileSync(lockFile, 'utf8'), 'old-stale-looking-content\n', 'lock content modified');

    writeFileSync(gateFile, 'go\n');
    const aRes = await withTimeout(children[0].done, 5000, 'A timed out after gate release');
    assert.equal(aRes.code, 0, `A driver failed: ${aRes.err}`);
    const aJson = JSON.parse(aRes.out);
    assert.equal(aJson.ok, true);
    assert.equal(aJson.results[0].action, 'updated');
  } catch (err) {
    failed = true;
    throw err;
  } finally {
    try { writeFileSync(gateFile, 'release\n'); } catch {}
    const unsettled = await reapAll(children);
    rmSync(dir, { recursive: true, force: true });
    if (existsSync(dir)) throw new Error(`scenario temp dir remained: ${dir}`);
    if (unsettled.length) throw new Error(`scenario children did not close: ${unsettled.length}`);
  }
}

export async function runSigkillRecoveryScenario() {
  const dir = mkdtempSync(join(tmpdir(), 'cds-sigkill-'));
  const lockFile = join(dir, 'sigkill.lock');
  const startedMarker = join(dir, 'patch-started');
  const children = [];
  try {
    const driverSrc = [
      `import { runSync } from ${JSON.stringify(MOD_URL)};`,
      "import { writeFileSync } from 'node:fs';",
      'const [cfgJson, lockFile, marker] = process.argv.slice(1);',
      'const cfg = JSON.parse(cfgJson); cfg.lockFile = lockFile;',
      'const client = {',
      '  async connect() {}, async close() {},',
      '  async getDaemonStatus() { return { serverId: "srv_synthetic01" }; },',
      '  async getDaemonConfig() { return { config: { providers: { "claude-a": { extends: "claude", models: [{ id: "claude-old-1", label: "O" }] } } } }; },',
      '  async patchDaemonConfig() { writeFileSync(marker, "patch-entered\\n"); setTimeout(() => process.exit(9), 15000); await new Promise(() => {}); },',
      '};',
      'await runSync({',
      '  config: cfg, apply: true, env: { ORIGIN_A_URL: "' + ORIGIN + '", KEY_A: "k" },',
      '  fetchImpl: async () => new Response(JSON.stringify({ has_more: false, data: [{ id: "claude-new-2" }] }), { status: 200, headers: { "content-type": "application/json" } }),',
      '  createClient: async () => client,',
      '  readIdentity: () => ({ endpoint: "unix:///fake.sock", serverId: "srv_synthetic01" }), log: () => {},',
      '});',
    ].join('\n');
    const cfgText = cfgJson(lockFile);
    const child = spawnTracked(children, ['--input-type=module', '-e', driverSrc, cfgText, lockFile, startedMarker], baseEnv(dir));
    const t0 = Date.now();
    while (!existsSync(startedMarker)) {
      if (Date.now() - t0 > 10000) throw new Error('child never entered patch');
      if (child.settled) throw new Error('child exited before patch marker');
      await new Promise((r) => setTimeout(r, 15));
    }
    const { acquireLock } = await import(MOD_URL);
    const probe = acquireLock(lockFile, 240000);
    if (probe) { probe(); assert.fail('lock must be held by child before SIGKILL'); }

    const tKill = Date.now();
    child.child.kill('SIGKILL');
    const died = await withTimeout(child.done, 3000, 'child did not die');
    assert.equal(died.signal, 'SIGKILL');

    let reacquired = null;
    while (Date.now() - tKill < 2000 && !reacquired) {
      reacquired = acquireLock(lockFile, 240000);
      if (!reacquired) await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(reacquired, 'kernel flock released after parent SIGKILL');
    reacquired();
  } finally {
    const unsettled = await reapAll(children);
    rmSync(dir, { recursive: true, force: true });
    if (existsSync(dir)) throw new Error(`scenario temp dir remained: ${dir}`);
    if (unsettled.length) throw new Error(`scenario children did not close: ${unsettled.length}`);
  }
}

export async function runBurstBarrierScenario() {
  const dir = mkdtempSync(join(tmpdir(), 'cds-burst-'));
  const lockFile = join(dir, 'burst.lock');
  const marker = join(dir, 'in-critical-marker');
  const logFile = join(dir, 'log');
  const goFile = join(dir, 'go');
  const children = [];
  try {
    writeFileSync(logFile, '');
    writeFileSync(lockFile, 'persistent-inode\n');
    const initialIno = statSync(lockFile).ino;
    const workerSrc = [
      `import { acquireLock } from ${JSON.stringify(MOD_URL)};`,
      "import { appendFileSync, closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';",
      'const [lockFile, marker, logFile, goFile] = process.argv.slice(1);',
      'const startWait = Date.now();',
      'while (!existsSync(goFile)) {',
      '  if (Date.now() - startWait > 8000) process.exit(9);',
      '  await new Promise((r) => setTimeout(r, 15));',
      '}',
      'const deadline = Date.now() + 15000;',
      'let got = false;',
      'while (Date.now() < deadline) {',
      '  const rel = acquireLock(lockFile, 60000);',
      '  if (rel) {',
      '    let overlap = false;',
      '    try { closeSync(openSync(marker, "wx")); } catch { overlap = true; }',
      '    appendFileSync(logFile, `S${overlap ? "OVERLAP:" : ""}${process.pid}\\n`);',
      '    const t0 = Date.now();',
      '    while (Date.now() - t0 < 40) { if (!rel.stillHeld()) break; await new Promise((r) => setTimeout(r, 5)); }',
      '    if (!overlap) unlinkSync(marker);',
      '    appendFileSync(logFile, `E${process.pid}\\n`);',
      '    rel();',
      '    got = true; break;',
      '  }',
      '  await new Promise((r) => setTimeout(r, 3));',
      '}',
      'process.exitCode = got ? 0 : 3;',
    ].join('\n');
    const N = 8;
    for (let i = 0; i < N; i += 1) {
      spawnTracked(children, ['--input-type=module', '-e', workerSrc, lockFile, marker, logFile, goFile], baseEnv(dir));
    }
    await new Promise((r) => setTimeout(r, 400));
    writeFileSync(goFile, '1');
    const results = await withTimeout(Promise.all(children.map((c) => c.done)), 20000, 'burst workers timed out');
    for (const r of results) assert.equal(r.code, 0, r.err);
    const lines = readFileSync(logFile, 'utf8').trim().split('\n');
    assert.equal(lines.length, N * 2, `expected ${N} pairs: ${lines.join(',')}`);
    assert.equal(lines.some((l) => l.includes('OVERLAP')), false);
    for (let i = 0; i < lines.length; i += 2) {
      assert.ok(lines[i].startsWith('S') && lines[i + 1] === 'E' + lines[i].slice(1), `non-serialized: ${lines.join(',')}`);
    }
    assert.equal(statSync(lockFile).ino, initialIno);
    assert.equal(readFileSync(lockFile, 'utf8'), 'persistent-inode\n');
  } finally {
    try { writeFileSync(goFile, 'finally'); } catch {}
    const unsettled = await reapAll(children);
    rmSync(dir, { recursive: true, force: true });
    if (existsSync(dir)) throw new Error(`scenario temp dir remained: ${dir}`);
    if (unsettled.length) throw new Error(`scenario children did not close: ${unsettled.length}`);
  }
}
