// Offline tests for claude-daemon-sync.mjs and exec-whitelist.py. Fake fetch,
// fake daemon clients, synthetic origins/keys, temp lock files only. NEVER
// connects to a real Paseo socket or a real gateway.
// R12 budget: 46,228 UTF-8 bytes (design budget 20,480), retained by publisher
// ruling with local-parity.test.mjs sharing fixtures and cross-process fault
// regressions; see platforms/paseo/codex-catalog/README.md test section for
// measured environment, full-entry timing and the split-by-feature fallback.
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync,
  unlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { basename as basenameOf, dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cleanupRoots, tempRoot } from './helpers.mjs';
import { runBurstBarrierScenario, runReviewRaceScenario, runSigkillRecoveryScenario } from './lock-race-fixtures.mjs';
import {
  isClaudeId, fallbackLabel, labelFor, parseHttpsOrigin, buildModelsUrl, fetchClaudeModels,
  mergeClaudeModels, stableModels, parsePaseoIdentity, readPaseoIdentity, validateSyncConfig,
  syncProvider, runSync, runCli, loadSyncConfig, acquireLock, MIN_STALE_LOCK_MS,
} from '../claude-daemon-sync.mjs';

after(() => cleanupRoots());

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'claude-daemon-sync.mjs');
const WRAPPER = join(dirname(fileURLToPath(import.meta.url)), '..', 'exec-whitelist.py');
const ORIGIN_A = 'https://a-gateway.example.invalid';
const ORIGIN_B = 'https://b-gateway.example.invalid';
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const SERVER_ID = 'srv_synthetic01';

const jsonRes = (obj, status = 200, ct = 'application/json') =>
  new Response(typeof obj === 'string' || obj instanceof Uint8Array ? obj : JSON.stringify(obj),
    { status, headers: ct ? { 'content-type': ct } : undefined });

function baseConfig(overrides = {}) {
  const dir = tempRoot();
  return {
    pidFile: join(dir, 'paseo.pid'),
    lockFile: join(dir, 'sync.lock'),
    clientModule: join(dir, 'unused-client-module.mjs'),
    expectedUid: 0,
    providers: [
      { provider: 'claude-a', baseUrlEnv: 'ORIGIN_A_URL', apiKeyEnv: 'KEY_A', originSha256: sha256(ORIGIN_A) },
      { provider: 'claude-b', baseUrlEnv: 'ORIGIN_B_URL', apiKeyEnv: 'KEY_B' },
    ],
    ...overrides,
  };
}
const envOk = () => ({ ORIGIN_A_URL: `${ORIGIN_A}/`, KEY_A: 'fake-key-a-123', ORIGIN_B_URL: ORIGIN_B, KEY_B: 'fake-key-b-456' });
const fullBody = (ids) => ({ has_more: false, data: ids.map((id) => (typeof id === 'string' ? { id } : id)) });

function fakeClient(initial, opts = {}) {
  let cfg = structuredClone(initial);
  let reads = 0;
  let patches = 0;
  const patchesSeen = [];
  return {
    get patches() { return patches; },
    get patchesSeen() { return patchesSeen; },
    async connect() {},
    async close() {},
    async getDaemonStatus() { return { serverId: opts.wrongServerId ? 'srv_other999' : SERVER_ID }; },
    async getDaemonConfig() {
      reads += 1;
      if (opts.failReadAt && opts.failReadAt.includes(reads)) throw new Error('readback-network-failure');
      if (opts.driftOnSecondRead && reads === 2) {
        cfg.providers['claude-a'].models.push({ id: 'claude-concurrent', label: 'C' });
      }
      return { config: structuredClone(cfg) };
    },
    async patchDaemonConfig(patch) {
      if (opts.applyThenThrow) {
        for (const [id, v] of Object.entries(patch.providers)) {
          cfg.providers[id] = { ...cfg.providers[id], ...structuredClone(v) };
        }
        patches += 1;
        throw new Error('secret-leak-attempt after apply');
      }
      if (opts.throwOnPatch) throw new Error(`secret-leak-attempt ${patch && 'x'}`);
      patches += 1;
      patchesSeen.push(structuredClone(patch));
      for (const [id, v] of Object.entries(patch.providers)) {
        cfg.providers[id] = { ...cfg.providers[id], ...structuredClone(v) };
        if (opts.corruptReadback) cfg.providers[id].models = [];
      }
      return { config: structuredClone(cfg) };
    },
  };
}

const initCfg = () => ({ providers: {
  'claude-a': { extends: 'claude', models: [
    { id: 'claude-opus-5-6', label: 'Opus 5.6', description: 'keep me', thinkingOptions: [{ id: 'high' }], isDefault: true, extraField: 42 },
  ] },
  'claude-b': { extends: 'claude', models: [{ id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', isDefault: true }] },
} });

describe('Claude daemon sync pure validation and merge', () => {
  test('strict Claude ID, labels and HTTPS origin rules', () => {
    for (const id of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-4-5']) assert.equal(isClaudeId(id), true, id);
    for (const id of ['gpt-6', 'claude-', 'claude-A', 'claude-a b', 'claude-a/b', 'claude-a-', 'claude-' + 'a'.repeat(100), '']) {
      assert.equal(isClaudeId(id), false, id);
    }
    assert.equal(fallbackLabel('claude-opus-5-6'), 'Opus 5.6');
    assert.equal(labelFor('claude-new-1-2', '  New\n\t 1.2  '), 'New 1.2');
    assert.equal(labelFor('claude-new-1-2', 'x'.repeat(81)), 'New 1.2');
    assert.equal(parseHttpsOrigin(`${ORIGIN_A}/`), ORIGIN_A);
    assert.equal(buildModelsUrl(ORIGIN_A), `${ORIGIN_A}/v1/models?limit=1000`);
    for (const bad of [`${ORIGIN_A}/path`, `http://${ORIGIN_A.slice(8)}`, `https://u:p@${ORIGIN_A.slice(8)}`,
      `${ORIGIN_A}?x=1`, `${ORIGIN_A}#f`, '', 'not a url']) {
      assert.throws(() => parseHttpsOrigin(bad), undefined, bad);
    }
  });

  test('config schema rejects bad paths, env names, duplicates and unpinned bad digest without echoing', () => {
    const good = baseConfig();
    assert.equal(validateSyncConfig(good).providers.length, 2);
    const bad = [
      { ...good, pidFile: 'relative.pid' },
      { ...good, unknown: 1 },
      { ...good, staleLockMs: -1 },
      { ...good, staleLockMs: 1 },
      { ...good, fetchTimeoutMs: 30000 },
      { ...good, staleLockMs: 3600001 },
      { ...good, fetchTimeoutMs: 1234 },
      { ...good, clientId: 'bad id!' },
      { ...good, providers: [{ ...good.providers[0] }, { ...good.providers[1], provider: 'claude-a' }] },
      { ...good, providers: [{ ...good.providers[0], origin: 'https://static.example.invalid', baseUrlEnv: 'X' }] },
      { ...good, providers: [{ ...good.providers[0], originSha256: 'ABCD' }] },
      { ...good, providers: [{ ...good.providers[0], baseUrlEnv: 'same_name', apiKeyEnv: 'same_name' }] },
    ];
    for (const b of bad) assert.throws(() => validateSyncConfig(b), /^Error: config_invalid$/, JSON.stringify(Object.keys(b)));
  });

  test('fetch requires auth header contract, complete has_more=false, bounded JSON and strict rows', async () => {
    let seenInit = null;
    const ok = await fetchClaudeModels({
      origin: ORIGIN_A, apiKey: 'test-key-abc',
      fetchImpl: async (url, init) => {
        seenInit = { url, ...init };
        return jsonRes({ data: [{ id: 'claude-opus-5-6', display_name: 'Opus 5.6' }, { id: 'gpt-6' }, { id: 'claude-opus-5-6' }, { id: 'claude-new' }], has_more: false });
      },
    });
    assert.deepEqual(ok, { ok: true, models: [{ id: 'claude-opus-5-6', label: 'Opus 5.6' }, { id: 'claude-new', label: 'New' }] });
    assert.equal(seenInit.url, `${ORIGIN_A}/v1/models?limit=1000`);
    assert.equal(seenInit.headers.authorization, 'Bearer test-key-abc');
    assert.equal(seenInit.headers['anthropic-version'], '2023-06-01');
    assert.equal(seenInit.redirect, 'error');

    const cases = [
      [jsonRes({ data: [{ id: 'claude-a-1' }] }), 'partial_has_more'],
      [jsonRes({ data: [{ id: 'claude-a-1' }], has_more: true }), 'partial_has_more'],
      [jsonRes(fullBody([])), 'empty'],
      [jsonRes(fullBody([{ id: 'gpt-6' }])), 'no_claude_models'],
      [jsonRes(fullBody(Array.from({ length: 201 }, (_, i) => `gpt-${i}`))), 'too_many_models'],
      [jsonRes({ data: [{ id: 'claude-a-1' }, null], has_more: false }), 'invalid_row'],
      [jsonRes({ data: [{ id: 'claude-a-1' }, { id: 'bad id with spaces' }], has_more: false }), 'invalid_row'],
      [jsonRes({ data: [{ id: 'claude-a-1', display_name: 5 }], has_more: false }), 'invalid_row'],
      [jsonRes('{bad'), 'invalid_json'],
      [jsonRes(new Uint8Array([0xff, 0xfe])), 'invalid_utf8'],
      [jsonRes({ data: [] }, 200, 'text/html'), 'invalid_content_type'],
      [jsonRes({ error: 1 }, 503), 'http_503'],
    ];
    for (const [res, reason] of cases) {
      const r = await fetchClaudeModels({ origin: ORIGIN_A, apiKey: 'k', fetchImpl: async () => res });
      assert.equal(r.ok, false);
      assert.equal(r.reason, reason);
    }
    const tooBig = await fetchClaudeModels({
      origin: ORIGIN_A, apiKey: 'k', fetchImpl: async () => jsonRes('x'.repeat(512 * 1024 + 1)),
    });
    assert.equal(tooBig.reason, 'body_too_large');
    let fetched = false;
    const noKey = await fetchClaudeModels({ origin: ORIGIN_A, apiKey: '', fetchImpl: async () => { fetched = true; } });
    assert.equal(noKey.reason, 'missing_or_invalid_key');
    assert.equal(fetched, false);
    const timeout = await fetchClaudeModels({
      origin: ORIGIN_A, apiKey: 'k', fetchImpl: async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; },
    });
    assert.equal(timeout.reason, 'timeout');
  });

  test('exact merge delists and canonicalizes retained rows, default chain and stableModels diff', () => {
    const existing = [
      { id: 'claude-opus-5-6', label: 'Old Label', description: 'd', thinkingOptions: [{ id: 'high' }], isDefault: true, custom: 1 },
      { id: 'claude-haiku-4-5', label: 'H' },
    ];
    const merged = mergeClaudeModels(existing, [{ id: 'claude-haiku-4-5', label: 'New H' }, { id: 'claude-sonnet-5-6', label: 'S' }]);
    assert.deepEqual(merged, [
      { id: 'claude-haiku-4-5', label: 'H', isDefault: true },
      { id: 'claude-sonnet-5-6', label: 'S' },
    ]);
    const withOpus = mergeClaudeModels(existing, [{ id: 'claude-haiku-4-5', label: 'H' }, { id: 'claude-opus-5-7', label: 'O7' }]);
    assert.equal(withOpus.find((m) => m.isDefault).id, 'claude-opus-5-7');
    // custom field and old default dropped, retained label preserved over upstream label.
    const kept = mergeClaudeModels(existing, [{ id: 'claude-opus-5-6', label: 'Upstream' }, { id: 'claude-haiku-4-5', label: 'H' }]);
    assert.deepEqual(kept[0], { id: 'claude-opus-5-6', label: 'Old Label', description: 'd', thinkingOptions: [{ id: 'high' }], isDefault: true });
    assert.equal(Object.hasOwn(kept[1], 'isDefault'), false);
    const a = [{ id: 'claude-a', label: 'A', isDefault: true }, { id: 'claude-b', label: 'B', isDefault: false }];
    const b = [{ id: 'claude-a', label: 'A' }, { id: 'claude-b', label: 'B', isDefault: true }];
    assert.notEqual(stableModels(a), stableModels(b));
    assert.equal(stableModels(a), stableModels([{ id: 'claude-a', label: 'A', isDefault: true }, { id: 'claude-b', label: 'B' }]));
  });

  test('Paseo identity parser and non-socket rejection never touch production sockets', () => {
    const id = parsePaseoIdentity(JSON.stringify({ ownerEndpoint: '/tmp/paseo-0/owner-abc123.sock', serverId: SERVER_ID }));
    assert.equal(id.endpoint, 'unix:///tmp/paseo-0/owner-abc123.sock');
    assert.throws(() => parsePaseoIdentity('not json'), /pid_file_invalid/);
    assert.throws(() => parsePaseoIdentity('{"ownerEndpoint":"/tmp/other.sock","serverId":"srv_synthetic01"}'), /owner_endpoint_invalid/);
    assert.throws(() => parsePaseoIdentity('{"ownerEndpoint":"/tmp/paseo-0/owner-abc.sock","serverId":"bad"}'), /server_id_invalid/);
    const dir = tempRoot();
    const pidFile = join(dir, 'paseo.pid');
    writeFileSync(pidFile, JSON.stringify({ ownerEndpoint: '/tmp/paseo-999999/owner-nosuch.sock', serverId: SERVER_ID }));
    assert.throws(() => readPaseoIdentity(pidFile), /owner_socket_untrusted/);
  });
});

describe('Claude daemon sync lifecycle, drift, locks and failure protection', () => {
  test('syncProvider preview default never patches; apply patches RPC and verifies readback and drift', async () => {
    const fetchResult = { ok: true, models: [{ id: 'claude-opus-5-6' }, { id: 'claude-new-1' }] };
    const c1 = fakeClient(initCfg());
    const prev = await syncProvider({ client: c1, providerId: 'claude-a', fetchResult });
    assert.equal(prev.action, 'would_update');
    assert.equal(c1.patches, 0);

    const c2 = fakeClient(initCfg());
    const up = await syncProvider({ client: c2, providerId: 'claude-a', fetchResult, apply: true });
    assert.equal(up.action, 'updated');
    assert.deepEqual(Object.keys(c2.patchesSeen[0]), ['providers']);
    assert.deepEqual(Object.keys(c2.patchesSeen[0].providers), ['claude-a']);

    const c3 = fakeClient(initCfg(), { driftOnSecondRead: true });
    const dr = await syncProvider({ client: c3, providerId: 'claude-a', fetchResult, apply: true });
    assert.deepEqual(dr, { provider: 'claude-a', action: 'skip', reason: 'config_drift' });
    assert.equal(c3.patches, 0);

    const c4 = fakeClient(initCfg(), { corruptReadback: true });
    const rb = await syncProvider({ client: c4, providerId: 'claude-a', fetchResult, apply: true });
    assert.equal(rb.action, 'readback_mismatch');

    const badProv = fakeClient({ providers: { 'claude-a': { extends: 'gpt' } } });
    assert.equal((await syncProvider({ client: badProv, providerId: 'claude-a', fetchResult })).reason, 'provider_invalid');
  });

  test('runSync default preview writes nothing; apply updates both providers independently and keeps old rows on partial failure', async () => {
    const cfg = baseConfig();
    const fetchCalls = [];
    const fetchImpl = async (url) => {
      fetchCalls.push(url);
      if (url.startsWith(ORIGIN_A)) return jsonRes({ has_more: true, data: [{ id: 'claude-opus-5-6' }] });
      return jsonRes(fullBody(['claude-sonnet-5-6', { id: 'claude-haiku-4-5', display_name: 'Haiku 4.5' }]));
    };
    const cPrev = fakeClient(initCfg());
    const prevLogs = [];
    const prev = await runSync({
      config: cfg, env: envOk(), apply: false, fetchImpl,
      createClient: async () => cPrev, readIdentity: () => ({ endpoint: 'unix:///fake.sock', serverId: SERVER_ID }),
      log: (l) => prevLogs.push(l),
    });
    assert.equal(prev.ok, true);
    assert.equal(cPrev.patches, 0);
    assert.equal(prev.results[0].action, 'skip'); // CCHP/A partial_has_more
    assert.equal(prev.results[0].reason, 'partial_has_more');
    assert.equal(prev.results[1].action, 'would_update');
    assert.equal(JSON.stringify(prevLogs).includes('fake-key'), false);

    fetchCalls.length = 0;
    const cApply = fakeClient(initCfg());
    const applied = await runSync({
      config: cfg, env: envOk(), apply: true, fetchImpl,
      createClient: async () => cApply, readIdentity: () => ({ endpoint: 'unix:///fake.sock', serverId: SERVER_ID }),
      log: () => {},
    });
    assert.equal(applied.ok, true);
    assert.equal(applied.results[0].action, 'skip'); // gateway A failed -> old rows kept
    assert.equal(applied.results[1].action, 'updated'); // gateway B still synced
    assert.equal(cApply.patches, 1);
    assert.equal(cApply.patchesSeen[0].providers['claude-b'].models.length, 2);
    assert.deepEqual(fetchCalls, [`${ORIGIN_A}/v1/models?limit=1000`, `${ORIGIN_B}/v1/models?limit=1000`]);
  });

  test('origin SHA-256 mismatch and cross-provider origin collision never fetch wrong target', async () => {
    const cfg = baseConfig();
    cfg.providers[0].originSha256 = sha256('https://other-origin.example.invalid');
    const urls = [];
    const c = fakeClient(initCfg());
    const res = await runSync({
      config: cfg, env: envOk(), apply: true,
      fetchImpl: async (url) => { urls.push(url); return jsonRes(fullBody(['claude-opus-5-6'])); },
      createClient: async () => c, readIdentity: () => ({ endpoint: 'unix:///fake.sock', serverId: SERVER_ID }),
      log: () => {},
    });
    assert.equal(res.ok, true);
    assert.equal(res.degraded, 'origin_mismatch');
    assert.equal(res.results[0].action, 'skip');
    assert.equal(res.results[0].reason, 'origin_mismatch');
    assert.equal(res.results[1].action, 'updated');
    assert.deepEqual(urls, [`${ORIGIN_B}/v1/models?limit=1000`]);

    // Both point to ORIGIN_B -> collision skips both without any fetch.
    const cfg2 = baseConfig();
    cfg2.providers[1].baseUrlEnv = 'ORIGIN_A_URL';
    let fetches = 0;
    const res2 = await runSync({
      config: cfg2, env: envOk(), apply: true,
      fetchImpl: async () => { fetches += 1; return jsonRes(fullBody(['claude-opus-5-6'])); },
      createClient: async () => fakeClient(initCfg()),
      readIdentity: () => ({ endpoint: 'unix:///fake.sock', serverId: SERVER_ID }), log: () => {},
    });
    assert.equal(fetches, 0);
    assert.equal(res2.results.every((r) => r.reason === 'provider_origin_collision'), true);
  });

  test('serverId mismatch, readback mismatch and RPC exceptions fail closed with safe codes and safe logs', async () => {
    const cfg = baseConfig();
    const goodFetch = async () => jsonRes(fullBody(['claude-opus-5-6', 'claude-sonnet-5-6']));
    const logs = [];
    const wrongId = await runSync({
      config: cfg, env: envOk(), apply: true, fetchImpl: goodFetch,
      createClient: async () => fakeClient(initCfg(), { wrongServerId: true }),
      readIdentity: () => ({ endpoint: 'unix:///fake.sock', serverId: SERVER_ID }),
      log: (l) => logs.push(l),
    });
    assert.deepEqual(wrongId, { ok: false, error: 'server_id_mismatch' });

    const badReadback = await runSync({
      config: cfg, env: envOk(), apply: true, fetchImpl: goodFetch,
      createClient: async () => fakeClient(initCfg(), { corruptReadback: true }),
      readIdentity: () => ({ endpoint: 'unix:///fake.sock', serverId: SERVER_ID }), log: (l) => logs.push(l),
    });
    assert.equal(badReadback.ok, false);
    assert.equal(badReadback.results.some((r) => r.action === 'readback_mismatch'), true);

    const failedPatch = await runSync({
      config: cfg, env: envOk(), apply: true, fetchImpl: goodFetch,
      createClient: async () => fakeClient(initCfg(), { throwOnPatch: true }),
      readIdentity: () => ({ endpoint: 'unix:///fake.sock', serverId: SERVER_ID }), log: (l) => logs.push(l),
    });
    assert.equal(failedPatch.ok, false);
    assert.equal(failedPatch.results[0].action, 'patch_failed');
    assert.equal(failedPatch.results[0].reason, 'rpc_failed');
    assert.equal(logs.some((l) => l.includes('secret-leak-attempt')), false);
    assert.equal(logs.some((l) => l.includes('readback-network-failure')), false);
    assert.equal(logs.some((l) => l.includes('fake-key-a-123')), false);
  });

  test('lock busy skips without fetching; unknown pre-existing file untouched; displaced path fences off writes', async () => {
    const cfg = baseConfig({ staleLockMs: 60000 });
    writeFileSync(cfg.lockFile, 'foreign-old-non-lock-content\n', { mode: 0o600 });
    const oldTime = new Date(Date.now() - 3600000);
    utimesSync(cfg.lockFile, oldTime, oldTime);

    // Another writer (or this process) holds flock on this exact inode:
    const hold = acquireLock(cfg.lockFile, 60000);
    assert.ok(hold);
    let fetchCount = 0;
    const busy = await runSync({
      config: cfg, env: envOk(), fetchImpl: async () => { fetchCount += 1; },
      createClient: async () => fakeClient(initCfg()),
      readIdentity: () => ({ endpoint: 'unix:///fake.sock', serverId: SERVER_ID }), log: () => {},
    });
    assert.deepEqual(busy, { ok: true, skipped: 'locked' });
    assert.equal(fetchCount, 0);
    hold();
    hold(); // idempotent release
    // Unknown file content is NEVER modified or deleted by acquire/release/run.
    assert.equal(readFileSync(cfg.lockFile, 'utf8'), 'foreign-old-non-lock-content\n');

    // An external actor replacing lockFile mid-run makes stillHeld false and fences patches.
    const fc = fakeClient(initCfg());
    const res2 = await runSync({
      config: cfg, env: envOk(), apply: true,
      fetchImpl: async () => {
        unlinkSync(cfg.lockFile);
        writeFileSync(cfg.lockFile, 'replacement-owner\n');
        return jsonRes(fullBody(['claude-opus-5-6']));
      },
      createClient: async () => fc,
      readIdentity: () => ({ endpoint: 'unix:///fake.sock', serverId: SERVER_ID }), log: () => {},
    });
    assert.equal(res2.ok, false);
    assert.equal(res2.error, 'lock_lost');
    assert.equal(res2.stage, 'lock_fence');
    assert.equal(fc.patches, 0, 'no daemon write after losing lock inode');
    assert.equal(readFileSync(cfg.lockFile, 'utf8'), 'replacement-owner\n', 'external replacement file never unlinked by release');
  });

  test('runSync loads clientModule lazily when createClient is not injected and staleLockMs=0 disables reclaim', async () => {
    const cfg = baseConfig({ staleLockMs: 0 });
    const held = acquireLock(cfg.lockFile, 0);
    assert.ok(held);
    let fetched = 0;
    try {
      const busy = await runSync({ config: cfg, env: envOk(), fetchImpl: async () => { fetched += 1; },
        readIdentity: () => ({ endpoint: 'unix:///fake.sock', serverId: SERVER_ID }), log: () => {} });
      assert.deepEqual(busy, { ok: true, skipped: 'locked' });
      assert.equal(fetched, 0);
    } finally {
      held();
    }

    const modPath = join(tempRoot(), 'fake-paseo-client.mjs');
    writeFileSync(modPath, `export function createHostClient(endpoint, opts) {
      globalThis.__parityClientArgs = { endpoint, opts };
      return {
        async connect() {}, async close() {},
        async getDaemonStatus() { return { serverId: ${JSON.stringify(SERVER_ID)} }; },
        async getDaemonConfig() { return { config: { providers: {} } }; },
        async patchDaemonConfig() { throw new Error('must not patch'); },
      };
    }\n`);
    const c2 = baseConfig({ clientModule: modPath });
    const res = await runSync({ config: c2, env: envOk(),
      fetchImpl: async () => jsonRes(fullBody(['claude-opus-5-6'])),
      readIdentity: () => ({ endpoint: 'unix:///lazy.sock', serverId: SERVER_ID }), log: () => {} });
    assert.equal(res.ok, true);
    assert.equal(globalThis.__parityClientArgs.endpoint, 'unix:///lazy.sock');
    assert.deepEqual(globalThis.__parityClientArgs.opts, { clientId: 'claude-daemon-sync', clientType: 'cli', reconnect: { enabled: false } });
    assert.equal(res.results.every((r) => r.action === 'skip' && r.reason === 'provider_invalid'), true);
    delete globalThis.__parityClientArgs;
  });

  test('CLI strict option handling and exit codes without touching network or daemon', () => {
    const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], {
      env: { PATH: '/usr/bin:/bin', HOME: tempRoot() }, encoding: 'utf8', timeout: 10000,
    });
    for (const args of [[], ['--bogus'], ['--apply', '--apply'], ['--config', '--apply'], ['--config', 'rel.json'], ['--config', join(tempRoot(), 'missing.json')]]) {
      assert.equal(run(args).status, 2, args.join(' '));
    }
    assert.equal(run(['--help']).status, 0);
  });

  test('exec-whitelist.py sync forwards only whitelisted keys and test mode gets zero credentials', () => {
    const dir = tempRoot();
    const wdir = join(dir, 'app');
    const bindir = join(dir, 'bin');
    mkdirSync(wdir, { recursive: true });
    mkdirSync(bindir, { recursive: true });
    const wrapperCopy = join(wdir, 'exec-whitelist.py');
    copyFileSync(WRAPPER, wrapperCopy);
    const stub = join(bindir, 'node');
    writeFileSync(stub, [
      '#!/usr/bin/python3',
      'import json, os, sys',
      'keys = [k for k in ("HOME","PATH","TMPDIR","CCHP_BASE_URL","CCHP_LLM_KEY","CCH_BASE_URL","CCH_LLM_KEY","OUTSIDE_KEY") if k in os.environ]',
      'print(json.dumps({"keys": keys, "argv": sys.argv[1:]}))',
    ].join('\n') + '\n', { mode: 0o755 });

    const outerEnv = {
      PATH: bindir, HOME: dir, OUTSIDE_KEY: 'not-for-child',
      CCHP_BASE_URL: 'https://cchp-config.example.invalid', CCHP_LLM_KEY: 'fake-key-cchp-123',
      CCH_BASE_URL: 'https://b.example.invalid', CCH_LLM_KEY: 'fake-key-cch-456', TMPDIR: dir,
    };
    const syncRun = spawnSync('/usr/bin/python3', ['-IBS', wrapperCopy, 'sync', '--config', '/abs/cfg.json', '--apply'], {
      env: outerEnv, encoding: 'utf8',
    });
    assert.equal(syncRun.status, 0, syncRun.stderr);
    const sOut = JSON.parse(syncRun.stdout);
    assert.deepEqual(sOut.keys.sort(), ['CCHP_BASE_URL', 'CCHP_LLM_KEY', 'CCH_BASE_URL', 'CCH_LLM_KEY', 'HOME', 'PATH'].sort());
    assert.equal(sOut.argv[0], join(wdir, 'claude-daemon-sync.mjs'));
    assert.deepEqual(sOut.argv.slice(1), ['--config', '/abs/cfg.json', '--apply']);
    assert.equal(syncRun.stdout.includes('fake-secret-value'), false);

    const testRun = spawnSync('/usr/bin/python3', ['-IBS', wrapperCopy, 'test'], { env: outerEnv, encoding: 'utf8' });
    assert.equal(testRun.status, 0, testRun.stderr);
    const tOut = JSON.parse(testRun.stdout);
    assert.deepEqual(tOut.keys.sort(), ['HOME', 'PATH', 'TMPDIR']);
    assert.deepEqual(tOut.argv, ['--test', join(wdir, 'test/claude-daemon-sync.test.mjs')]);
    assert.equal(spawnSync('/usr/bin/python3', ['-IBS', wrapperCopy, 'test', '--extra'], { env: outerEnv }).status, 2);
    assert.equal(spawnSync('/usr/bin/python3', ['-IBS', wrapperCopy, 'other'], { env: outerEnv }).status, 2);
  });
});


describe('R01-R03, R08 closed offline regressions', () => {
  test('R01: loadSyncConfig -> runSync and runCli full chain for origin/env/pin combinations in preview and apply', async () => {
    const dir = tempRoot();
    const origins = [0, 1, 2, 3].map((i) => `https://gw-${i}.example.invalid`);
    const providers = [
      { provider: 'claude-p0', origin: origins[0], apiKeyEnv: 'K_0', originSha256: sha256(origins[0]) },
      { provider: 'claude-p1', origin: origins[1], apiKeyEnv: 'K_1' },
      { provider: 'claude-p2', baseUrlEnv: 'U_2', apiKeyEnv: 'K_2', originSha256: sha256(origins[2]) },
      { provider: 'claude-p3', baseUrlEnv: 'U_3', apiKeyEnv: 'K_3' },
    ];
    const cfgPath = join(dir, 'sync.json');
    const rawCfg = {
      pidFile: join(dir, 'paseo.pid'), lockFile: join(dir, 'sync.lock'),
      clientModule: join(dir, 'client.mjs'), fetchTimeoutMs: 8000, staleLockMs: 240000, providers,
    };
    writeFileSync(cfgPath, JSON.stringify(rawCfg));
    writeFileSync(rawCfg.pidFile, '{"synthetic":true}\n');
    const env = { U_2: `${origins[2]}/`, U_3: origins[3] };
    for (let i = 0; i < 4; i++) env[`K_${i}`] = `synthetic-key-${i}`;

    const makeInit = () => ({ providers: Object.fromEntries(providers.map((p) => [p.provider, {
      extends: 'claude', models: [{ id: 'claude-old-1', label: 'Old', isDefault: true }],
    }])) });
    const fetchImpl = async (url) => {
      const idx = origins.findIndex((o) => url.startsWith(o));
      assert.ok(idx >= 0, 'fetch only configured origins');
      return jsonRes(fullBody(['claude-opus-5-6', 'claude-sonnet-5-6']));
    };
    const depsFor = (client, logs) => ({
      fetchImpl,
      createClient: async () => client,
      readIdentity: () => ({ endpoint: 'unix:///fake.sock', serverId: SERVER_ID }),
      log: (l) => logs.push(l),
    });

    const loaded = loadSyncConfig(cfgPath);
    assert.deepEqual(validateSyncConfig(loaded), loaded, 'validateSyncConfig must be idempotent');
    assert.equal(Object.hasOwn(loaded.providers[1], 'originSha256'), false);
    assert.equal(Object.hasOwn(loaded.providers[1], 'baseUrlEnv'), false);

    const cPrev = fakeClient(makeInit());
    const prevCli = await runCli({ argv: ['--config', cfgPath], env, deps: depsFor(cPrev, []) });
    assert.equal(prevCli.code, 0);
    assert.equal(prevCli.result.results.every((r) => r.action === 'would_update'), true);
    assert.equal(cPrev.patches, 0);

    const logsApply = [];
    const cApply = fakeClient(makeInit());
    const applyCli = await runCli({ argv: ['--apply', '--config', cfgPath], env, deps: depsFor(cApply, logsApply) });
    assert.equal(applyCli.code, 0);
    assert.equal(applyCli.result.results.every((r) => r.action === 'updated'), true);
    assert.equal(cApply.patches, 4);

    const cEnv = fakeClient(makeInit());
    const envCli = await runCli({
      argv: [], env: { ...env, CLAUDE_DAEMON_SYNC_CONFIG: cfgPath }, deps: depsFor(cEnv, []),
    });
    assert.equal(envCli.code, 0);
    const direct = await runSync({ config: loaded, env, apply: true, ...depsFor(cEnv, []) });
    assert.equal(direct.ok, true);
    assert.equal(existsSync(rawCfg.lockFile), true, 'persistent lock inode is never unlinked');
    const probeAfter = acquireLock(rawCfg.lockFile);
    assert.ok(probeAfter, 'kernel flock released after success');
    probeAfter();
    assert.equal(readFileSync(rawCfg.pidFile, 'utf8'), '{"synthetic":true}\n');
    assert.equal(JSON.stringify(logsApply).includes('synthetic-key-'), false);

    for (const badApply of ['false', 'true', 1, 0, {}, [], null]) {
      const fc = fakeClient(makeInit());
      const r = await runSync({ config: loaded, env, apply: badApply, ...depsFor(fc, []) });
      assert.equal(r.ok, true);
      assert.equal(r.results.every((x) => x.action === 'would_update'), true, `apply=${String(badApply)}`);
      assert.equal(fc.patches, 0);
      const sp = await syncProvider({
        client: fc, providerId: 'claude-p0', fetchResult: { ok: true, models: [{ id: 'claude-opus-5-6' }] }, apply: badApply,
      });
      assert.equal(sp.action, 'would_update');
      assert.equal(fc.patches, 0);
    }
  });

  test('R02: protected paths and lexical/symlink/hardlink aliases rejected; PID and config files preserved', async () => {
    const cfg = baseConfig({ staleLockMs: 60000 });
    const dir = dirname(cfg.pidFile);
    mkdirSync(join(dir, 'sub'), { recursive: true });
    const cfgPath = join(dir, 'sync.json');
    writeFileSync(cfgPath, JSON.stringify(cfg));
    writeFileSync(cfg.pidFile, 'pid-content\n');
    writeFileSync(cfg.clientModule, 'export const x = 1;\n');
    const oldTime = new Date(Date.now() - 3600000);

    const lexAlias = join(dir, 'sub', '..', basenameOf(cfg.pidFile));
    const symAlias = join(dir, 'lock-symlink');
    const hardAlias = join(dir, 'lock-hardlink');
    const danglingAlias = join(dir, 'lock-dangling-symlink');
    symlinkSync(cfg.pidFile, symAlias);
    linkSync(cfg.pidFile, hardAlias);
    symlinkSync(join(dir, 'does-not-exist.pid'), danglingAlias);
    const badPaths = [cfg.pidFile, cfg.clientModule, lexAlias, symAlias, hardAlias, danglingAlias];

    for (const lp of badPaths) {
      utimesSync(cfg.pidFile, oldTime, oldTime);
      const c = { ...cfg, lockFile: lp };
      assert.throws(() => validateSyncConfig(c), /config_invalid/, `validateSyncConfig must reject ${lp}`);
      const res = await runSync({ config: c, env: envOk(), log: () => {} });
      assert.deepEqual(res, { ok: false, error: 'config_invalid' });
      assert.equal(readFileSync(cfg.pidFile, 'utf8'), 'pid-content\n');
      assert.equal(readFileSync(cfg.clientModule, 'utf8'), 'export const x = 1;\n');
    }

    const sameCfg = { ...cfg, lockFile: cfgPath };
    writeFileSync(cfgPath, JSON.stringify(sameCfg));
    assert.throws(() => loadSyncConfig(cfgPath), /config_invalid/);
    const cliRes = await runCli({ argv: ['--config', cfgPath, '--apply'], env: envOk(), log: () => {} });
    assert.equal(cliRes.code, 2);
    assert.equal(JSON.parse(readFileSync(cfgPath, 'utf8')).lockFile, cfgPath);

    const otherFile = join(dir, 'unrelated.txt');
    writeFileSync(otherFile, 'keep\n');
    const symLock = join(dir, 'sym-lock');
    symlinkSync(otherFile, symLock);
    assert.throws(() => validateSyncConfig({ ...cfg, lockFile: symLock }), /config_invalid/);
    assert.equal(readFileSync(otherFile, 'utf8'), 'keep\n');
  });

  test('R02: active holder flock never reclaimed regardless of file age/mtime and staleLockMs bounds', () => {
    const dir = tempRoot();
    const lf = join(dir, 'active.lock');
    const hold = acquireLock(lf, MIN_STALE_LOCK_MS);
    assert.ok(hold);
    const past = new Date(Date.now() - 3600000);
    utimesSync(lf, past, past);
    assert.throws(() => acquireLock(lf, MIN_STALE_LOCK_MS - 1), /lock_error/);
    assert.equal(acquireLock(lf, MIN_STALE_LOCK_MS), null);
    assert.equal(acquireLock(lf, 0), null);
    assert.equal(hold.stillHeld(), true);
    hold();
    // Released flock is immediately acquirable synchronously even with old mtime.
    const next = acquireLock(lf, MIN_STALE_LOCK_MS);
    assert.ok(next);
    assert.equal(hold.stillHeld(), false);
    next();
    assert.equal(readFileSync(lf, 'utf8'), '', 'lock file never truncated/written');
  });

  test('R02 deterministic review counterexample: contenders after stale view cannot override A in-flight patch', async () => {
    await runReviewRaceScenario();
  });

  test('R11 negative control: broken mutex fails with exact assertion, closes all children and cleans dedicated TMPDIR', async () => {
    const fxUrl = pathToFileURL(resolvePath(dirname(fileURLToPath(import.meta.url)), 'lock-race-fixtures.mjs')).href;
    const dedicated = tempRoot();
    const childScript = [
      `import { runReviewRaceScenario } from ${JSON.stringify(fxUrl)};`,
      'try {',
      '  await runReviewRaceScenario({ brokenLock: true });',
      '  process.stdout.write("R11_NO_FAILURE\\n");',
      '  process.exitCode = 3;',
      '} catch (err) {',
      '  process.stdout.write("R11_FAILURE:" + JSON.stringify({',
      '    name: err && err.name,',
      '    message: String(err && err.message || err),',
      '  }) + "\\n");',
      '  process.exitCode = 1;',
      '}',
    ].join('\n');
    const t0 = Date.now();
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', childScript], {
      env: { PATH: '/usr/bin:/bin', TMPDIR: dedicated, HOME: dedicated },
      encoding: 'utf8',
      timeout: 30000,
      killSignal: 'SIGKILL',
    });
    const elapsed = Date.now() - t0;
    assert.equal(r.error, undefined, `negative control child timed out: ${r.error}`);
    assert.equal(r.status, 1, `expected assertion-driven child exit 1, got ${r.status}: ${r.stdout}${r.stderr}`);
    assert.ok(elapsed < 27000, `negative control took too long: ${elapsed}ms`);
    assert.equal(r.stdout.includes('R11_NO_FAILURE'), false, 'broken mutex unexpectedly passed');
    const failureLine = r.stdout.split('\n').find((line) => line.startsWith('R11_FAILURE:'));
    assert.ok(failureLine, `missing structured failure marker: ${r.stdout}${r.stderr}`);
    const failure = JSON.parse(failureLine.slice('R11_FAILURE:'.length));
    assert.equal(failure.name, 'AssertionError', failure.message);
    assert.match(failure.message, /R11 expected mutex failure/);
    assert.deepEqual(readdirSync(dedicated), [], 'dedicated TMPDIR contains leftover scenario directories');
  });

  test('R02 process-death recovery: SIGKILL of Node runSync mid-patch releases kernel flock immediately', async () => {
    await runSigkillRecoveryScenario();
  });

  test('R02 deterministic barrier-contended cross-process mutual exclusion and stillHeld across patch', async () => {
    await runBurstBarrierScenario();
  });

  test('acquireLock holds flock after one-shot helper exit and leaks zero fds on release/busy/displaced', () => {
    const countFds = () => readdirSync('/proc/self/fd').length;
    const dir = tempRoot();
    const lf = join(dir, 'fd.lock');
    // Budget note: each acquire runs one short python fcntl call via spawnSync;
    // 40 normal+busy (80 spawns) + 20 displaced cycles (~100 spawns) dominate this
    // test. The repository entry sets no per-test timeout; see README test section
    // for measured full-entry timing and the split-by-feature fallback.
    const warm = acquireLock(lf);
    assert.ok(warm);
    warm();
    warm();
    const baseline = countFds();

    for (let i = 0; i < 40; i++) {
      const rel = acquireLock(lf);
      assert.ok(rel);
      assert.equal(rel.stillHeld(), true);
      // Busy contender on another fd acquires nothing and closes its own fd immediately.
      assert.equal(acquireLock(lf), null);
      assert.equal(countFds(), baseline + 1, 'only our lock fd open while busy contender returned null');
      rel();
      rel();
      assert.equal(rel.stillHeld(), false);
      assert.equal(countFds(), baseline, `fd leak on normal+busy cycle ${i}`);
    }

    // Displaced path: stillHeld false; release closes own fd without unlinking replacement.
    for (let i = 0; i < 20; i++) {
      const rel = acquireLock(lf);
      assert.ok(rel);
      unlinkSync(lf);
      writeFileSync(lf, 'displacer\n');
      assert.equal(rel.stillHeld(), false);
      rel();
      rel();
      assert.equal(readFileSync(lf, 'utf8'), 'displacer\n');
      unlinkSync(lf);
      assert.equal(countFds(), baseline);
    }

    for (let i = 0; i < 20; i++) {
      assert.throws(() => acquireLock(lf, 1), /lock_error/);
      assert.throws(() => acquireLock(join(dir, 'no-such-dir', 'x.lock')), /lock_error/);
      assert.equal(countFds(), baseline, 'fd leak on error paths');
    }
  });

  test('R08: missing key and single-route HTTP failure set top-level degraded while other route syncs', async () => {
    const cfg = baseConfig();
    const envMissingKey = { ORIGIN_A_URL: ORIGIN_A, ORIGIN_B_URL: ORIGIN_B, KEY_B: 'fake-key-b-456' };
    const c = fakeClient(initCfg());
    const logs = [];
    const r = await runSync({
      config: cfg, env: envMissingKey, apply: true,
      fetchImpl: async (url) => url.startsWith(ORIGIN_B)
        ? jsonRes(fullBody(['claude-sonnet-5-6', 'claude-haiku-4-5']))
        : (() => { throw new Error('must not fetch A'); })(),
      createClient: async () => c, readIdentity: () => ({ endpoint: 'unix:///fake.sock', serverId: SERVER_ID }),
      log: (l) => logs.push(l),
    });
    assert.equal(r.ok, true);
    assert.equal(r.degraded, 'missing_or_invalid_key');
    assert.deepEqual(r.results[0], { provider: 'claude-a', action: 'skip', reason: 'missing_or_invalid_key' });
    assert.equal(r.results[1].action, 'updated');
    assert.equal(c.patches, 1);
    assert.equal(JSON.parse(logs.at(-1)).degraded, 'missing_or_invalid_key');

    const r2 = await runSync({
      config: cfg, env: envOk(), apply: true,
      fetchImpl: async (url) => url.startsWith(ORIGIN_A) ? jsonRes({ error: 'x' }, 503) : jsonRes(fullBody(['claude-sonnet-5-6', 'claude-haiku-4-5'])),
      createClient: async () => fakeClient(initCfg()),
      readIdentity: () => ({ endpoint: 'unix:///fake.sock', serverId: SERVER_ID }), log: () => {},
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.degraded, 'http_503');
    assert.equal(r2.results[0].reason, 'http_503');
    assert.equal(r2.results[1].action, 'updated');
  });

  test('R08: applied-write then readback failure returns ok=false and next run converges without extra patch', async () => {
    const cfg = baseConfig();
    const sharedClient = fakeClient(initCfg(), { failReadAt: [3] });
    const fetchImpl = async () => jsonRes(fullBody(['claude-opus-5-6', 'claude-new-1']));
    const deps = {
      fetchImpl,
      createClient: async () => sharedClient,
      readIdentity: () => ({ endpoint: 'unix:///fake.sock', serverId: SERVER_ID }),
      log: () => {},
    };
    const r1 = await runSync({ config: cfg, env: envOk(), apply: true, ...deps });
    assert.equal(r1.ok, false);
    assert.equal(r1.results[0].action, 'readback_failed');
    assert.equal(r1.results[1].action, 'updated');
    assert.equal(sharedClient.patches, 2);
    const r2 = await runSync({ config: cfg, env: envOk(), apply: true, ...deps });
    assert.equal(r2.ok, true);
    assert.equal(r2.results.every((x) => x.action === 'unchanged'), true);
    assert.equal(sharedClient.patches, 2);

    const unverClient = fakeClient(initCfg(), { throwOnPatch: true, failReadAt: [3] });
    const r3 = await runSync({ config: cfg, env: envOk(), apply: true, ...deps, createClient: async () => unverClient });
    assert.equal(r3.ok, false);
    assert.equal(r3.results[0].action, 'write_unverified');

    // Patch threw AFTER applying, readback confirms desired state -> reported updated with flag.
    const appliedErrClient = fakeClient(initCfg(), { applyThenThrow: true });
    const r4 = await runSync({ config: cfg, env: envOk(), apply: true, ...deps, createClient: async () => appliedErrClient });
    assert.equal(r4.ok, true);
    assert.equal(r4.results.every((x) => x.action === 'updated' && x.recoveredAfterError === true), true);

    const runExit = await runCli({
      argv: ['--config', (() => {
        const dir = tempRoot();
        const p = join(dir, 'c.json');
        writeFileSync(p, JSON.stringify(cfg));
        return p;
      })(), '--apply'],
      env: envOk(),
      deps: { ...deps, createClient: async () => fakeClient(initCfg(), { failReadAt: [3] }) },
    });
    assert.equal(runExit.code, 1, 'runCli exit code 1 on readback failure');
  });

  test('R08: provider 2 pre-read (read #4) or pre-write (read #5) RPC failure preserves provider 1 confirmed results', async () => {
    const goodFetch = async (url) => url.startsWith(ORIGIN_A)
      ? jsonRes(fullBody(['claude-opus-5-6', 'claude-sonnet-5-6']))
      : jsonRes(fullBody(['claude-haiku-4-5', 'claude-sonnet-5-6']));

    for (const [failAt, expectedStage] of [[4, 'pre_read'], [5, 'pre_write']]) {
      const sharedClient = fakeClient(initCfg(), { failReadAt: [failAt] });
      const logs = [];
      const cfgPath = (() => {
        const d = tempRoot();
        const pth = join(d, 'sync.json');
        writeFileSync(pth, JSON.stringify(baseConfig()));
        return pth;
      })();
      const cli = await runCli({
        argv: ['--config', cfgPath, '--apply'],
        env: envOk(),
        deps: {
          fetchImpl: goodFetch,
          createClient: async () => sharedClient,
          readIdentity: () => ({ endpoint: 'unix:///fake.sock', serverId: SERVER_ID }),
          log: (l) => logs.push(l),
        },
      });
      assert.equal(cli.code, 1, `read #${failAt} failure must exit 1`);
      const r = cli.result;
      assert.equal(r.ok, false);
      assert.equal(r.error, 'rpc_failed');
      assert.equal(r.failedProvider, 'claude-b');
      assert.equal(r.stage, expectedStage);
      assert.deepEqual(r.unexecuted, []);
      assert.equal(r.results.length, 1, 'only provider A result completed');
      assert.equal(r.results[0].provider, 'claude-a');
      assert.equal(r.results[0].action, 'updated');
      assert.equal(sharedClient.patches, 1, 'only provider A patch applied before failure');
      const logged = JSON.parse(logs.at(-1));
      assert.equal(logged.error, 'rpc_failed');
      assert.equal(logged.stage, expectedStage);
      assert.equal(logged.results[0].action, 'updated');
      assert.equal(logged.unexecuted.length, 0);
      assert.equal(JSON.stringify(logs).includes('readback-network-failure'), false, 'RPC error text never leaks');

      // Next run with healthy client converges: provider A unchanged, provider B now updates.
      const healthy = fakeClient(initCfg());
      // Pre-apply provider A desired state in fake initial config to emulate persisted A write.
      const persisted = initCfg();
      persisted.providers['claude-a'].models = [
        { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', isDefault: true },
        { id: 'claude-haiku-4-5', label: 'Haiku 4.5' },
      ];
      // Simpler: runSync with fresh client whose state is sharedClient's mutated internal state via next run on same client.
      const r2 = await runSync({
        config: baseConfig(), env: envOk(), apply: true, fetchImpl: goodFetch,
        createClient: async () => sharedClient,
        readIdentity: () => ({ endpoint: 'unix:///fake.sock', serverId: SERVER_ID }), log: () => {},
      });
      assert.equal(r2.ok, true);
      assert.equal(r2.results[0].action, 'unchanged', 'provider A already converged on daemon, zero extra patch');
      assert.equal(r2.results[1].action, 'updated', 'provider B recovers on next run');
      assert.equal(sharedClient.patches, 2);
      void healthy; void persisted;
    }
  });

  test('R08: lock loss on later provider preserves prior results and marks unexecuted remaining providers', async () => {
    const cfg = baseConfig();
    // Add a third provider to verify unexecuted list for C when B loses lock.
    cfg.providers.push({ provider: 'claude-c', baseUrlEnv: 'ORIGIN_C_URL', apiKeyEnv: 'KEY_C' });
    const env = { ...envOk(), ORIGIN_C_URL: 'https://c-gateway.example.invalid', KEY_C: 'fake-key-c' };
    let fetches = 0;
    const fc = fakeClient(initCfg());
    fc.close = async () => {};
    let calls = 0;
    const canWriteReal = fc;
    void canWriteReal;
    const r = await runSync({
      config: cfg, env, apply: true,
      fetchImpl: async () => { fetches += 1; return jsonRes(fullBody(['claude-sonnet-5-6', 'claude-haiku-4-5'])); },
      createClient: async () => ({
        ...fc,
        getDaemonStatus: fc.getDaemonStatus,
        getDaemonConfig: fc.getDaemonConfig,
        patchDaemonConfig: async (patch) => {
          await fc.patchDaemonConfig(patch);
          if (patch.providers['claude-a']) {
            // Displace lock file after provider A patch so B's fence sees lock_lost.
            unlinkSync(cfg.lockFile);
            writeFileSync(cfg.lockFile, 'external-takeover\n');
          }
        },
      }),
      readIdentity: () => ({ endpoint: 'unix:///fake.sock', serverId: SERVER_ID }), log: () => {},
    });
    void calls;
    assert.equal(r.ok, false);
    assert.equal(r.error, 'lock_lost');
    assert.equal(r.stage, 'lock_fence');
    assert.equal(r.failedProvider, 'claude-b');
    assert.deepEqual(r.unexecuted, ['claude-c']);
    assert.equal(r.results.length, 1);
    assert.equal(r.results[0].provider, 'claude-a');
    assert.equal(r.results[0].action, 'updated');
    assert.equal(readFileSync(cfg.lockFile, 'utf8'), 'external-takeover\n');
  });
});

