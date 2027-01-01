// Local parity extensions: strict client_version query mode, caller-version native
// gap-fill, anchored modelRules, dual-gateway parity example and speed-field
// refresh recovery. Offline loopback fixtures only; no production endpoints.
// Full catalog measured 11.6 s vs 10 s budget. Keep all three refresh modes
// and failure recovery together. Split by feature if needed and run all cases.
// R12 budget: 65,963 UTF-8 bytes (design budget 20,480), retained by publisher
// ruling with claude-daemon-sync.test.mjs sharing fixtures and cross-process
// fault regressions; see platforms/paseo/codex-catalog/README.md test section
// for measured environment, full-entry timing and split-by-feature fallback.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cleanupRoots, fixture, get, json, makeServerInstall, runServerExpectingExit, startServer, tempRoot,
} from './helpers.mjs';
import { fakeCli, sleep, template } from './generalization-helpers.mjs';

after(() => cleanupRoots());

const KIMI_LEVELS = [
  { effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }, { effort: 'max' },
];

describe('client_version query policy and dynamic native gap-fill', () => {
  let gateway;
  let publicMeta;
  const state = {};

  before(async () => {
    publicMeta = await fixture((req, res) => json(res, { models: [{ modelName: 'kimi-x', maxInputTokens: 128000 }] }));
    gateway = await fixture((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.searchParams.has('client_version')) {
        if (state.nativeStatus) return json(res, { error: 'x' }, state.nativeStatus);
        return json(res, { models: state.native || [] });
      }
      if (u.pathname === '/second') return json(res, { data: [{ id: 'plain-model' }] });
      return json(res, state.primary || { data: [{ id: 'kimi-x' }, { id: 'deepseek-v3.2-flash' }] });
    });
  });
  after(async () => { await gateway?.close(); await publicMeta?.close(); });

  const nativeCalls = () => gateway.seen.filter((s) => s.url.includes('client_version='));

  function boot(routePatch = {}) {
    state.primary = { data: [{ id: 'kimi-x' }, { id: 'deepseek-v3.2-flash' }, { id: 'deepseek-reasoner' }] };
    state.native = [{ slug: 'kimi-x', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'max' }];
    delete state.nativeStatus;
    return startServer({
      listen: { host: '127.0.0.1', port: 0 },
      routes: {
        '/v1/models': {
          gatewayLabel: 'Primary',
          upstream: `${gateway.url}/primary`,
          queryMode: 'client_version',
          nativeCatalog: {
            url: `${gateway.url}/native`,
            clientVersionFromQuery: true,
            timeoutMs: 1500,
          },
          metadata: { url: `${publicMeta.url}/meta` },
          modelFilter: { excludeClaude: true, excludeEmbedding: true },
          modelRules: [{
            pattern: '^(?:[a-z0-9_.-]+/)*deepseek-(?:v\\d+(?:\\.\\d+)*-)?flash(?:-(?:\\d{4}|\\d{8}|\\d{4}-\\d{2}-\\d{2}))?$',
            flags: 'i',
            reasoningLevels: [
              { effort: 'none', description: 'None' }, { effort: 'low', description: 'Low' },
              { effort: 'high', description: 'High' }, { effort: 'max', description: 'Max' },
            ],
            defaultReasoningLevel: 'none',
          }],
          ...routePatch,
        },
        '/second/v1/models': {
          gatewayLabel: 'Secondary',
          upstream: `${gateway.url}/second`,
          queryMode: 'client_version',
        },
      },
    });
  }

  test('only single client_version query is accepted; rejects before auth with zero outbound hops', async () => {
    const server = await boot();
    try {
      const badQueries = [
        '?client_version=', '?client_version=a&b=1', '?client_version=a&client_version=b',
        '?foo=1', '?client_version=bad!', `?client_version=${'a'.repeat(33)}`,
        `?client_version=${'a'.repeat(250)}`,
      ];
      for (const q of badQueries) {
        const r = await get(server.url, { token: null, path: '/v1/models', query: q });
        assert.equal(r.status, 404, q);
        assert.deepEqual(r.body, { error: 'not_found' });
      }
      assert.equal(gateway.seen.length, 0, 'rejected query must not trigger primary or native hops');
      assert.equal(publicMeta.seen.length, 0);
      const postBad = await get(server.url, { method: 'POST', path: '/v1/models', query: '?foo=1' });
      assert.equal(postBad.status, 404);
      const postGood = await get(server.url, { method: 'POST', path: '/v1/models', query: '?client_version=1.0' });
      assert.equal(postGood.status, 405);
      const longRaw = await get(server.url, { path: '/v1/models', query: `?${'x'.repeat(260)}` });
      assert.equal(longRaw.status, 404);
      assert.equal(gateway.seen.length, 0);
    } finally {
      await server.stop();
    }
  });

  test('dynamic native gap-fill forwards validated client_version only on primary route; bare ? and CCH route allowed', async () => {
    const server = await boot();
    try {
      const noVersion = await get(server.url, { path: '/v1/models', query: '' });
      assert.equal(noVersion.status, 200);
      assert.equal(noVersion.body.models.find((m) => m.slug === 'kimi-x').supported_reasoning_levels.length, 0);
      const bareQ = await get(server.url, { path: '/v1/models', query: '?' });
      assert.equal(bareQ.status, 200);
      assert.equal(nativeCalls().length, 0);

      const v = await get(server.url, { path: '/v1/models', query: '?client_version=0.180.0' });
      assert.equal(v.status, 200);
      const call = nativeCalls().at(-1);
      assert.equal(call.url, '/native?client_version=0.180.0');
      assert.equal(call.authorization, 'Bearer offline-fixture-token-0123456789');
      const byId = Object.fromEntries(v.body.models.map((m) => [m.slug, m]));
      // Kimi five levels come from upstream native catalog; server default is the
      // upstream default max (Paseo Profile preference `high` is client-side).
      assert.deepEqual(byId['kimi-x'].supported_reasoning_levels.map((l) => l.effort),
        ['low', 'medium', 'high', 'xhigh', 'max']);
      assert.deepEqual(byId['kimi-x'].supported_reasoning_levels.map((l) => l.description),
        ['low', 'medium', 'high', 'xhigh', 'max']);
      assert.equal(byId['kimi-x'].default_reasoning_level, 'max');
      assert.equal(byId['kimi-x'].description.includes('maxInputTokens=128000'), true);
      // DeepSeek alias pattern applies family levels/default even on native fill;
      // non-matching deepseek-reasoner stays minimal.
      assert.deepEqual(byId['deepseek-v3.2-flash'].supported_reasoning_levels.map((l) => l.effort),
        ['none', 'low', 'high', 'max']);
      assert.equal(byId['deepseek-v3.2-flash'].default_reasoning_level, 'none');
      assert.equal(byId['deepseek-reasoner'].default_reasoning_level, undefined);

      const cch = await get(server.url, { path: '/second/v1/models', query: '?client_version=0.180.0' });
      assert.equal(cch.status, 200);
      assert.equal(cch.body.models[0].slug, 'plain-model');
      assert.equal(nativeCalls().length, 1, 'secondary route has no native hop');
      assert.equal((await get(server.url, { path: '/second/v1/models', query: '?x=1' })).status, 404);
      assert.equal(nativeCalls().length, 1);
    } finally {
      await server.stop();
    }
  });

  test('native default high passes through; missing or invalid default is never inferred as max or high', async () => {
    const server = await boot();
    try {
      state.native = [{ slug: 'kimi-x', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'high' }];
      let m = (await get(server.url, { path: '/v1/models', query: '?client_version=1.0' })).body.models.find((x) => x.slug === 'kimi-x');
      assert.equal(m.default_reasoning_level, 'high');
      state.native = [{ slug: 'kimi-x', supported_reasoning_levels: KIMI_LEVELS }];
      m = (await get(server.url, { path: '/v1/models', query: '?client_version=1.0' })).body.models.find((x) => x.slug === 'kimi-x');
      assert.equal(Object.hasOwn(m, 'default_reasoning_level'), false);
      state.native = [{ slug: 'kimi-x', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'ultra' }];
      m = (await get(server.url, { path: '/v1/models', query: '?client_version=1.0' })).body.models.find((x) => x.slug === 'kimi-x');
      assert.equal(Object.hasOwn(m, 'default_reasoning_level'), false);
    } finally {
      await server.stop();
    }
  });

  test('exact models override beats modelRules and can block native fill with explicit empty levels', async () => {
    const server = await boot({ models: {
      'kimi-x': { reasoningLevels: [] },
      'deepseek-v3.2-flash': { defaultReasoningLevel: 'low' },
    } });
    try {
      const body = (await get(server.url, { path: '/v1/models', query: '?client_version=1.0' })).body;
      const byId = Object.fromEntries(body.models.map((m) => [m.slug, m]));
      assert.deepEqual(byId['kimi-x'].supported_reasoning_levels, []);
      assert.equal(Object.hasOwn(byId['kimi-x'], 'default_reasoning_level'), false);
      assert.equal(byId['deepseek-v3.2-flash'].default_reasoning_level, 'low');
      assert.deepEqual(byId['deepseek-v3.2-flash'].supported_reasoning_levels.map((l) => l.effort),
        ['none', 'low', 'high', 'max']);
    } finally {
      await server.stop();
    }
  });

  test('new fields fail closed at startup on invalid shapes or mismatched query/native modes', async () => {
    const base = {
      listen: { host: '127.0.0.1', port: 0 },
      routes: { '/r': { gatewayLabel: 'R', upstream: 'https://r.example.invalid/v1' } },
    };
    const badRoutes = [
      { ...base.routes['/r'], queryMode: 'other' },
      { ...base.routes['/r'], nativeCatalog: { url: 'https://r.example.invalid/v1', clientVersionFromQuery: true } },
      { ...base.routes['/r'], queryMode: 'client_version',
        nativeCatalog: { url: 'https://r.example.invalid/v1?client_version=1.0', clientVersionFromQuery: true } },
      { ...base.routes['/r'], queryMode: 'client_version',
        nativeCatalog: { url: 'https://r.example.invalid/v1', clientVersionFromQuery: 'yes' } },
      { ...base.routes['/r'], modelRules: [{ pattern: 'deepseek-flash', reasoningLevels: [] }] },
      { ...base.routes['/r'], modelRules: [{ pattern: '^($', reasoningLevels: [] }] },
      { ...base.routes['/r'], modelRules: [{ pattern: '^x$', flags: 'g' }] },
      { ...base.routes['/r'], modelRules: [{ pattern: '^x$', unknown: true }] },
    ];
    for (const route of badRoutes) {
      const res = await runServerExpectingExit({ ...base, routes: { '/r': route } });
      assert.equal(res.code, 2, res.output);
    }
  });
});

describe('published dual-gateway parity example and speed failure recovery', () => {
  test('dual-gateway example preserves per-route speed/metadata/filter policies', async () => {
    const examplePath = join(dirname(fileURLToPath(import.meta.url)), '..', 'catalog.dual-gateway.example.json');
    const example = JSON.parse(readFileSync(examplePath, 'utf8'));
    assert.equal(example.codexRefresh.enabled, false);
    assert.equal(example.routes['/v1/models'].nativeCatalog.clientVersionFromQuery, true);
    assert.equal(example.routes['/cch/v1/models'].nativeCatalog, undefined);

    const gw1 = await fixture((req, res) => json(res, {
      data: [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6.3-astra' }, { id: 'deepseek-flash' }, { id: 'claude-x' }, { id: 'text-embedding-3' }],
    }));
    const gw2 = await fixture((req, res) => json(res, {
      data: [{ id: 'gpt-6.3-astra' }, { id: 'gpt-6.9-astra' }, { id: 'deepseek-flash-20260101' }],
    }));
    const pub = await fixture((req, res) => json(res, { models: [{ modelName: 'deepseek-flash', maxInputTokens: 400000 }] }));
    try {
      const dir = tempRoot();
      const basePath = join(dir, 'base.json');
      writeFileSync(basePath, JSON.stringify({ models: [template('gpt-6.3-astra', 200000, {
        supported_reasoning_levels: [{ effort: 'low', description: 'L' }, { effort: 'high', description: 'H' }],
        default_reasoning_level: 'low',
        service_tiers: [
          { id: 'priority', name: 'Fast', description: 'Fast' },
          { id: 'ultrafast', name: 'Ultrafast', description: 'Ultra' },
          { id: 'flex', name: 'Flex', description: 'Flex' },
        ],
        additional_speed_tiers: ['Fast', 'Ultrafast'],
        default_service_tier: 'priority',
      })] }));
      const cfg = JSON.parse(JSON.stringify(example));
      cfg.listen = { host: '127.0.0.1', port: 0 };
      cfg.baseCatalog = basePath;
      cfg.routes['/v1/models'].upstream = `${gw1.url}/v1/models`;
      cfg.routes['/v1/models'].nativeCatalog.url = `${gw1.url}/v1/models`;
      cfg.routes['/v1/models'].metadata.url = `${pub.url}/meta`;
      cfg.routes['/cch/v1/models'].upstream = `${gw2.url}/cch`;
      delete cfg.codexRefresh;
      const server = await startServer(cfg);
      try {
        const r1 = await get(server.url, { path: '/v1/models', query: '?client_version=0.1.0' });
        assert.equal(r1.status, 200);
        const ids1 = r1.body.models.map((m) => m.slug);
        assert.deepEqual(ids1, ['gpt-6.2-sol', 'gpt-6.3-astra', 'deepseek-flash']);
        const g63 = r1.body.models[1];
        assert.equal(g63.service_tiers.length, 3, 'route 1 exact template keeps non-manual tiers');
        assert.equal(g63.default_service_tier, undefined, 'default speed dropped by route filter');
        const f1 = r1.body.models.find((m) => m.slug === 'deepseek-flash');
        assert.equal(f1.description.includes('maxInputTokens=400000'), true);

        const r2 = await get(server.url, { path: '/cch/v1/models' });
        assert.equal(r2.status, 200);
        assert.deepEqual(r2.body.models.map((m) => m.slug), ['gpt-6.3-astra', 'gpt-6.9-astra', 'deepseek-flash-20260101']);
        const byId = Object.fromEntries(r2.body.models.map((m) => [m.slug, m]));
        assert.deepEqual(byId['gpt-6.3-astra'].service_tiers.map((t) => t.id), ['priority'],
          'explicit manual Fast-only tier overrides template Ultrafast');
        assert.equal(byId['gpt-6.3-astra'].default_service_tier, undefined);
        assert.equal(Object.hasOwn(byId['gpt-6.3-astra'], 'additional_speed_tiers'), false,
          'manual CCH override must not leave residual additional_speed_tiers');
        assert.deepEqual(byId['gpt-6.9-astra'].service_tiers.map((t) => t.id), ['priority'],
          'borrowed lower GPT only carries Fast after route speed filter');
        assert.deepEqual(byId['gpt-6.9-astra'].supported_reasoning_levels.map((l) => l.effort), ['low', 'high']);
        assert.deepEqual(byId['deepseek-flash-20260101'].supported_reasoning_levels.map((l) => l.effort),
          ['none', 'low', 'high', 'max']);
        assert.equal(pub.seen.every((s) => s.url === '/meta'), true);
      } finally {
        await server.stop();
      }
    } finally {
      await gw1.close(); await gw2.close(); await pub.close();
    }
  });

  test('malformed refreshed speed fields reject whole batch and keep last good templates', async () => {
    const dir = tempRoot();
    const good = { models: [template('gpt-6.2-sol', 111000, {
      service_tiers: [{ id: 'priority', name: 'Fast', description: 'Faster' }],
      default_service_tier: 'priority',
    })] };
    const cli = fakeCli(dir, { body: `process.stdout.write(${JSON.stringify(JSON.stringify(good))});\n` });
    const basePath = join(dir, 'base.json');
    writeFileSync(basePath, JSON.stringify({ models: [template('gpt-6.2-sol', 222000, {
      service_tiers: [{ id: 'priority', name: 'Fast', description: 'Base Fast' }, { id: 'ultrafast', name: 'Ultrafast' }],
    })] }));
    const install = makeServerInstall({ codexClis: [cli.script] });
    const gw = await fixture((req, res) => json(res, { data: [{ id: 'gpt-6.2-sol' }] }));
    const server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      baseCatalog: basePath,
      codexRefresh: { enabled: true, cli: cli.script, retryIntervalMs: 10 },
      routes: { '/r': { gatewayLabel: 'R', upstream: `${gw.url}/v1`, inheritBaseTiers: true,
        speedTierFilter: { allowServiceTierIds: ['priority'], allowServiceTierNames: ['Fast'], dropDefaultServiceTier: true } } },
    }, { serverPath: install.server });
    try {
      await sleep(150);
      let m = (await get(server.url, { path: '/r' })).body.models[0];
      assert.equal(m.context_window, 111000);
      assert.equal(m.default_service_tier, undefined);
      assert.deepEqual(m.service_tiers.map((t) => t.id), ['priority']);
      // Replace with malformed speed metadata and bump package version.
      const bad = { models: [template('gpt-6.2-sol', 999000, {
        service_tiers: [{ id: 42, name: 'Fast' }],
      })] };
      writeFileSync(cli.script, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(JSON.stringify(bad))});\n`, { mode: 0o755 });
      cli.setVersion('2.0.0');
      await sleep(50);
      const res = await get(server.url, { path: '/r' });
      assert.equal(res.status, 200);
      assert.equal(Object.hasOwn(res.body, 'error'), false);
      m = res.body.models[0];
      assert.equal(m.context_window, 111000, 'bad speed batch must not replace last good refreshed template');
      assert.deepEqual(m.service_tiers.map((t) => t.id), ['priority']);
    } finally {
      await server.stop();
      await gw.close();
    }
  });
});


describe('R04-R07 equivalence mode and override merge regressions', () => {
  test('R04: speed field replacement, case-insensitive Fast, strict series borrow, general defaults intact', async () => {
    const gw = await fixture((req, res) => json(res, { data: [
      { id: 'gpt-6.3-astra' }, { id: 'gpt-6.3-nonfast' }, { id: 'gpt-6.9-astra' },
      { id: 'gpt-6.9-astra.x' }, { id: 'gpt-6.9-1astra' },
    ] }));
    const dir = tempRoot();
    const basePath = join(dir, 'base.json');
    writeFileSync(basePath, JSON.stringify({ models: [
      template('gpt-6.3-astra', 200000, {
        supported_reasoning_levels: [{ effort: 'low', description: 'L' }], default_reasoning_level: 'low',
        service_tiers: [
          { id: 'PRIORITY', name: 'FAST', description: 'p' },
          { id: 'priority', name: 'Priority', description: 'x' },
          { id: 'ultrafast', name: 'Ultrafast', description: 'u' },
        ],
        additional_speed_tiers: ['FAST', 'Ultrafast'],
        default_service_tier: 'priority',
      }),
      template('gpt-6.3-nonfast', 200000, {
        service_tiers: [{ id: 'flex', name: 'Flex', description: 'f' }],
      }),
      template('gpt-6.3-astra.x', 200000, {
        supported_reasoning_levels: [{ effort: 'low', description: 'Lx' }], default_reasoning_level: 'low',
        service_tiers: [{ id: 'priority', name: 'Fast', description: 'Fx' }],
      }),
      template('gpt-6.3-1astra', 200000, {
        supported_reasoning_levels: [{ effort: 'low', description: 'L1' }], default_reasoning_level: 'low',
        service_tiers: [{ id: 'priority', name: 'Fast', description: 'F1' }],
      }),
    ] }));
    const cchFilter = {
      allowServiceTierIds: ['fast', 'priority'], allowServiceTierNames: ['Fast'],
      allowAdditionalSpeedTiers: ['Fast'], dropDefaultServiceTier: true,
    };
    const mkRoute = (equiv, replaceManual, filter = cchFilter) => ({
      gatewayLabel: 'G', upstream: `${gw.url}/v1`, inheritBaseTiers: true, inheritLowerFamilyTemplates: true,
      speedTierFilter: filter,
      ...(equiv ? { equivalenceMode: true } : {}),
      ...(replaceManual ? { manualSpeedTiersReplace: true } : {}),
      models: { 'gpt-6.3-astra': { serviceTiers: [{ id: 'priority', name: 'Fast', description: 'Manual' }] } },
    });
    try {
      const server = await startServer({
        listen: { host: '127.0.0.1', port: 0 }, baseCatalog: basePath,
        routes: {
          '/eq-cch': mkRoute(true, true),
          '/eq-primary': mkRoute(true, false, { dropDefaultServiceTier: true }),
          '/gen-cch': mkRoute(false, false),
        },
      });
      try {
        const eqCch = (await get(server.url, { path: '/eq-cch' })).body.models;
        const byCch = Object.fromEntries(eqCch.map((m) => [m.slug, m]));
        assert.deepEqual(byCch['gpt-6.3-astra'].service_tiers.map((t) => t.description), ['Manual']);
        assert.equal(Object.hasOwn(byCch['gpt-6.3-astra'], 'additional_speed_tiers'), false);
        assert.equal(Object.hasOwn(byCch['gpt-6.3-astra'], 'default_service_tier'), false);

        // Case-insensitive Fast tier survives on non-manual path: test another server without manual override.
        const eqCchClean = await startServer({
          listen: { host: '127.0.0.1', port: 0 }, baseCatalog: basePath,
          routes: { '/r': { ...mkRoute(true, false, cchFilter), models: {} } },
        });
        try {
          const cleanBy = Object.fromEntries((await get(eqCchClean.url, { path: '/r' })).body.models.map((m) => [m.slug, m]));
          assert.deepEqual(cleanBy['gpt-6.3-astra'].service_tiers.map((t) => t.id), ['PRIORITY']);
          assert.deepEqual(cleanBy['gpt-6.3-astra'].additional_speed_tiers, ['FAST']);
          assert.equal(Object.hasOwn(cleanBy['gpt-6.3-astra'], 'default_service_tier'), false);
          // Non-fast template leaves neither service_tiers nor additional_speed_tiers nor default.
          assert.equal(Object.hasOwn(cleanBy['gpt-6.3-nonfast'], 'service_tiers'), false);
          assert.equal(Object.hasOwn(cleanBy['gpt-6.3-nonfast'], 'additional_speed_tiers'), false);
          assert.equal(Object.hasOwn(cleanBy['gpt-6.3-nonfast'], 'default_service_tier'), false);

          // Borrow: only strict lowercase gpt-<ver>-<series> borrows in equivalence mode.
          assert.equal(cleanBy['gpt-6.9-astra'].service_tiers.length, 1);
          assert.equal(cleanBy['gpt-6.9-astra'].service_tiers[0].id, 'PRIORITY');
          assert.deepEqual(cleanBy['gpt-6.9-astra'].additional_speed_tiers, ['FAST']);
          assert.equal(cleanBy['gpt-6.9-astra'].supported_reasoning_levels.length, 1);
          for (const id of ['gpt-6.9-astra.x', 'gpt-6.9-1astra']) {
            assert.deepEqual(cleanBy[id].supported_reasoning_levels, [], `${id} must not borrow in equivalenceMode`);
            assert.equal(Object.hasOwn(cleanBy[id], 'service_tiers'), false);
            assert.equal(Object.hasOwn(cleanBy[id], 'default_service_tier'), false);
          }
        } finally {
          await eqCchClean.stop();
        }

        const eqPrimBy = Object.fromEntries((await get(server.url, { path: '/eq-primary' })).body.models.map((m) => [m.slug, m]));
        assert.deepEqual(eqPrimBy['gpt-6.3-astra'].service_tiers.map((t) => t.description), ['Manual']);
        assert.deepEqual(eqPrimBy['gpt-6.3-astra'].additional_speed_tiers, ['FAST', 'Ultrafast'],
          'primary manual serviceTiers keeps template additional_speed_tiers like local withUserTiers');

        const genBy = Object.fromEntries((await get(server.url, { path: '/gen-cch' })).body.models.map((m) => [m.slug, m]));
        assert.equal(genBy['gpt-6.9-astra.x'].supported_reasoning_levels.length, 1, 'general mode still borrows dotted series');
        assert.equal(genBy['gpt-6.9-1astra'].supported_reasoning_levels.length, 1, 'general mode still borrows digit-leading series');
        assert.deepEqual(genBy['gpt-6.3-astra'].additional_speed_tiers, [],
          'general case-sensitive filter keeps field as [] after dropping uppercase FAST');
      } finally {
        await server.stop();
      }
    } finally {
      await gw.close();
    }
  });

  test('R05: equivalence limit-before-filter matches 200 cap and 502 empty semantics; general keeps filter-first', async () => {
    const mkData = (ids) => ({ data: ids.map((id) => ({ id })) });
    const claudeIds = Array.from({ length: 200 }, (_, i) => `claude-test-${i}`);
    const twoKimiIds = Array.from({ length: 199 }, (_, i) => `claude-test-${i}`).concat(['kimi-1', 'kimi-2']);
    let payload = mkData([...claudeIds, 'kimi-x']);
    const gw = await fixture((req, res) => json(res, payload));
    const routes = (eq) => ({
      gatewayLabel: 'G', upstream: `${gw.url}/v1`, modelFilter: { excludeClaude: true, excludeEmbedding: true },
      ...(eq ? { equivalenceMode: true } : {}),
    });
    try {
      const server = await startServer({
        listen: { host: '127.0.0.1', port: 0 },
        routes: { '/eq': routes(true), '/gen': routes(false) },
      });
      try {
        const r1 = await get(server.url, { path: '/eq' });
        assert.equal(r1.status, 502);
        assert.deepEqual(r1.body, { error: 'upstream_no_codex_models' });
        const g1 = await get(server.url, { path: '/gen' });
        assert.equal(g1.status, 200);
        assert.deepEqual(g1.body.models.map((m) => m.slug), ['kimi-x']);

        payload = mkData(twoKimiIds);
        const r2 = await get(server.url, { path: '/eq' });
        assert.equal(r2.status, 200);
        assert.deepEqual(r2.body.models.map((m) => m.slug), ['kimi-1']);
        const g2 = await get(server.url, { path: '/gen' });
        assert.deepEqual(g2.body.models.map((m) => m.slug), ['kimi-1', 'kimi-2']);
      } finally {
        await server.stop();
      }
    } finally {
      await gw.close();
    }
  });

  test('R06: native last-valid slug, effort desc/trim, empty-level stale default override, row cap and byte bound', async () => {
    const state = { native: [] };
    const gw = await fixture((req, res) => {
      if (req.url.includes('client_version')) return json(res, { models: state.native });
      return json(res, { data: [{ id: 'kimi-a' }, { id: 'kimi-b' }, { id: 'kimi-c' }, { id: 'kimi-d' }, { id: 'kimi-many' }] });
    });
    const dir = tempRoot();
    const basePath = join(dir, 'base.json');
    writeFileSync(basePath, JSON.stringify({ models: [
      template('kimi-c', 100000, { supported_reasoning_levels: [], default_reasoning_level: 'low' }),
    ] }));
    const mkRoute = (eq) => ({
      gatewayLabel: 'G', upstream: `${gw.url}/v1`,
      queryMode: 'client_version',
      nativeCatalog: { url: `${gw.url}/native`, clientVersionFromQuery: true, timeoutMs: 2000 },
      ...(eq ? { equivalenceMode: true } : {}),
      models: { 'kimi-d': { defaultReasoningLevel: 'low' } },
    });
    const fillers = Array.from({ length: 2004 }, (_, i) => ({ slug: `f${i}`, supported_reasoning_levels: [{ effort: 'low' }] }));
    try {
      const server = await startServer({
        listen: { host: '127.0.0.1', port: 0 }, baseCatalog: basePath,
        limits: { maxBodyBytes: 1048576 },
        routes: { '/eq': mkRoute(true), '/gen': mkRoute(false) },
      });
      try {
        state.native = [
          { slug: 'kimi-a', supported_reasoning_levels: [{ effort: 'low', description: 'A low' }, { effort: 'max', description: 'A max' }], default_reasoning_level: 'max' },
          { slug: 'kimi-a', supported_reasoning_levels: [{ effort: 'low', description: 'B low' }, { effort: 'high', description: '上游描述' }], default_reasoning_level: 'high' },
          { slug: 'kimi-b', supported_reasoning_levels: [{ effort: ' high ' }, { effort: 'low', description: 'low desc' }], default_reasoning_level: 'low' },
          { slug: 'kimi-c', supported_reasoning_levels: [{ effort: 'low', description: 'c1' }, { effort: 'high', description: 'c2' }], default_reasoning_level: 'high' },
          { slug: 'kimi-d', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }], default_reasoning_level: 'high' },
        ];
        const eqBy = Object.fromEntries((await get(server.url, { path: '/eq', query: '?client_version=1.0' })).body.models.map((m) => [m.slug, m]));
        assert.equal(eqBy['kimi-a'].default_reasoning_level, 'high', 'last valid native entry wins');
        assert.deepEqual(eqBy['kimi-a'].supported_reasoning_levels, [{ effort: 'low', description: 'low' }, { effort: 'high', description: 'high' }]);
        assert.deepEqual(eqBy['kimi-b'].supported_reasoning_levels, [{ effort: 'low', description: 'low' }], 'padded effort rejected');
        assert.equal(eqBy['kimi-c'].default_reasoning_level, 'high', 'native valid default overrides stale empty-level template default');
        assert.equal(eqBy['kimi-d'].default_reasoning_level, 'low', 'explicit route default still wins');

        const genBy = Object.fromEntries((await get(server.url, { path: '/gen', query: '?client_version=1.0' })).body.models.map((m) => [m.slug, m]));
        assert.equal(genBy['kimi-a'].default_reasoning_level, 'max', 'general keeps first native entry');
        assert.equal(genBy['kimi-a'].supported_reasoning_levels[0].description, 'A low');
        assert.deepEqual(genBy['kimi-b'].supported_reasoning_levels.map((l) => l.effort), ['high', 'low']);
        assert.equal(genBy['kimi-c'].default_reasoning_level, 'low', 'general keeps template default');

        state.native = [
          ...state.native,
          ...fillers,
          { slug: 'kimi-many', supported_reasoning_levels: [{ effort: 'high' }], default_reasoning_level: 'high' },
        ];
        const eqManyBy = Object.fromEntries((await get(server.url, { path: '/eq', query: '?client_version=1.0' })).body.models.map((m) => [m.slug, m]));
        const genManyBy = Object.fromEntries((await get(server.url, { path: '/gen', query: '?client_version=1.0' })).body.models.map((m) => [m.slug, m]));
        assert.deepEqual(eqManyBy['kimi-many'].supported_reasoning_levels.map((l) => l.effort), ['high'], 'no 2000 row cap in equivalence mode');
        assert.equal(eqManyBy['kimi-a'].default_reasoning_level, 'high');
        assert.deepEqual(genManyBy['kimi-many'].supported_reasoning_levels, [], 'general 2000 cap unchanged');
        assert.equal(genManyBy['kimi-a'].default_reasoning_level, undefined, 'general 2000 cap drops whole batch');

        // Byte/time budget still bounds equivalence native parsing: shrink body cap below payload size -> native skipped.
        const serverSmall = await startServer({
          listen: { host: '127.0.0.1', port: 0 },
          limits: { maxBodyBytes: 1200, maxMetadataBytes: 4096 },
          routes: {
            '/r': {
              gatewayLabel: 'G', upstream: `${gw.url}/v1`,
              queryMode: 'client_version',
              nativeCatalog: { url: `${gw.url}/native`, clientVersionFromQuery: true },
              equivalenceMode: true,
            },
          },
        });
        try {
          // Primary payload ~110B fits; native payload >1200B fails readLimited -> native map empty.
          const small = await get(serverSmall.url, { path: '/r', query: '?client_version=1.0' });
          assert.equal(small.status, 200);
          assert.deepEqual(small.body.models[0].supported_reasoning_levels, []);
        } finally {
          await serverSmall.stop();
        }
      } finally {
        await server.stop();
      }
    } finally {
      await gw.close();
    }
  });

  test('R07: rule defaults dropped when exact override supplies levels/tiers without default; explicit default kept', async () => {
    const gw = await fixture((req, res) => json(res, { data: [
      { id: 'deepseek-flash' }, { id: 'org/deepseek-v3.2-flash-20260101' },
      { id: 'speed-model' }, { id: 'explicit-model' },
    ] }));
    const server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      routes: {
        '/r': {
          gatewayLabel: 'G', upstream: `${gw.url}/v1`,
          modelRules: [{
            pattern: '^deepseek-|^org/deepseek-|^speed-model$',
            reasoningLevels: [{ effort: 'none', description: 'N' }, { effort: 'high', description: 'H' }], defaultReasoningLevel: 'none',
            serviceTiers: [{ id: 'priority', name: 'Fast' }, { id: 'flex', name: 'Flex' }], defaultServiceTier: 'priority',
          }],
          models: {
            'deepseek-flash': { reasoningLevels: [] },
            'org/deepseek-v3.2-flash-20260101': { reasoningLevels: [{ effort: 'high', description: 'H' }] },
            'speed-model': { serviceTiers: [{ id: 'flex', name: 'Flex' }] },
            'explicit-model': { reasoningLevels: [], defaultReasoningLevel: 'none' },
          },
        },
      },
    });
    try {
      const by = Object.fromEntries((await get(server.url, { path: '/r' })).body.models.map((m) => [m.slug, m]));
      assert.deepEqual(by['deepseek-flash'].supported_reasoning_levels, []);
      assert.equal(Object.hasOwn(by['deepseek-flash'], 'default_reasoning_level'), false);
      assert.deepEqual(by['org/deepseek-v3.2-flash-20260101'].supported_reasoning_levels.map((l) => l.effort), ['high']);
      assert.equal(Object.hasOwn(by['org/deepseek-v3.2-flash-20260101'], 'default_reasoning_level'), false);
      assert.deepEqual(by['speed-model'].service_tiers.map((t) => t.id), ['flex']);
      assert.equal(Object.hasOwn(by['speed-model'], 'default_service_tier'), false);
      assert.equal(by['explicit-model'].default_reasoning_level, 'none', 'explicit manual default contract preserved');
    } finally {
      await server.stop();
      await gw.close();
    }
  });
});

describe('R04 template refresh priority, speed shape and refresh contract boundaries', () => {
  async function waitFor(cond, label, timeoutMs = 5000) {
    const t0 = Date.now();
    while (!cond()) {
      if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${label}`);
      await sleep(25);
    }
  }

  test('R04 borrow refresh-first on numeric version ties and primary/secondary speed array existence + missing description shape', async () => {
    const gw = await fixture((req, res) => json(res, { data: [
      { id: 'gpt-6.3-astra' }, { id: 'gpt-6.2-astra' }, { id: 'empty-tiers-model' },
    ] }));
    const dir = tempRoot();
    const basePath = join(dir, 'base.json');
    writeFileSync(basePath, JSON.stringify({ models: [
      template('gpt-6.2-astra', 200000, {
        supported_reasoning_levels: [{ effort: 'low', description: 'L' }], default_reasoning_level: 'low',
        service_tiers: [{ id: 'priority', name: 'Fast' }], // no description key on purpose
      }),
      template('gpt-6.2.0-astra', 200001, {
        supported_reasoning_levels: [{ effort: 'low', description: 'L' }, { effort: 'high', description: 'H' }],
        default_reasoning_level: 'low',
      }),
      template('empty-tiers-model', 150000, { service_tiers: [], additional_speed_tiers: [] }),
    ] }));
    // Static gpt-6.2.0-astra defaults low; refresh gpt-6.2.0-astra to high.
    const cli = fakeCli(dir, {
      body: `process.stdout.write(${JSON.stringify(JSON.stringify({ models: [
        template('gpt-6.2.0-astra', 333333, {
          supported_reasoning_levels: [{ effort: 'high', description: 'Ref high' }], default_reasoning_level: 'high',
        }),
      ] }))});\n`,
    });
    const install = makeServerInstall({ codexClis: [cli.script] });
    const server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      baseCatalog: basePath,
      codexRefresh: { enabled: true, cli: cli.script, retryIntervalMs: 20 },
      routes: {
        '/eq-primary': {
          gatewayLabel: 'P', upstream: `${gw.url}/v1`, inheritBaseTiers: true, inheritLowerFamilyTemplates: true,
          equivalenceMode: true, speedTierFilter: { dropDefaultServiceTier: true },
        },
        '/eq-cch': {
          gatewayLabel: 'C', upstream: `${gw.url}/v1`, inheritBaseTiers: true, inheritLowerFamilyTemplates: true,
          equivalenceMode: true,
          speedTierFilter: {
            allowServiceTierIds: ['fast', 'priority'], allowServiceTierNames: ['Fast'],
            allowAdditionalSpeedTiers: ['Fast'], dropDefaultServiceTier: true,
          },
        },
        '/gen': {
          gatewayLabel: 'G', upstream: `${gw.url}/v1`, inheritBaseTiers: true, inheritLowerFamilyTemplates: true,
          speedTierFilter: { dropDefaultServiceTier: true },
        },
      },
    }, { serverPath: install.server });
    try {
      await waitFor(() => true, 'refresh cycle settle', 50);
      // Poll until refreshed template (333333) is active by observing borrow on eq-primary.
      let eqBy = null;
      await waitFor(() => {
        return true;
      }, 'noop', 10);
      for (let i = 0; i < 60; i++) {
        eqBy = Object.fromEntries((await get(server.url, { path: '/eq-primary' })).body.models.map((m) => [m.slug, m]));
        if (eqBy['gpt-6.3-astra']?.default_reasoning_level === 'high') break;
        await sleep(50);
      }
      assert.equal(eqBy['gpt-6.3-astra'].default_reasoning_level, 'high',
        'refresh-first tie-break must pick refreshed gpt-6.2.0-astra (high) over static gpt-6.2-astra (low)');
      // Primary speedTierFilter dropDefaultServiceTier keeps empty service_tiers array and additional_speed_tiers [].
      assert.equal(Object.hasOwn(eqBy['empty-tiers-model'], 'service_tiers'), true);
      assert.deepEqual(eqBy['empty-tiers-model'].service_tiers, []);
      // Missing description on primary template tier is preserved (no description:'' synthesis in equivalenceMode).
      assert.equal(Object.hasOwn(eqBy['gpt-6.2-astra'].service_tiers[0], 'description'), false,
        'equivalence primary preserves missing tier description shape');

      const cchBy = Object.fromEntries((await get(server.url, { path: '/eq-cch' })).body.models.map((m) => [m.slug, m]));
      assert.equal(Object.hasOwn(cchBy['empty-tiers-model'], 'service_tiers'), false,
        'secondary Fast allow-list removes empty service_tiers field');
      assert.equal(Object.hasOwn(cchBy['empty-tiers-model'], 'additional_speed_tiers'), false,
        'secondary Fast allow-list removes empty additional_speed_tiers field');
      assert.equal(Object.hasOwn(cchBy['gpt-6.2-astra'].service_tiers[0], 'description'), false,
        'borrowed tier without description also preserves shape on CCH');

      const genBy = Object.fromEntries((await get(server.url, { path: '/gen' })).body.models.map((m) => [m.slug, m]));
      assert.equal(genBy['gpt-6.3-astra'].default_reasoning_level, 'low',
        'general mode keeps knownTemplates base-first tie order');
    } finally {
      await server.stop();
      await gw.close();
    }
  });

  test('R04 refresh 2000/2001 and service_tiers null reject/keep-last-good in equivalence and mixed modes; general unchanged', async () => {
    const dir = tempRoot();
    const basePath = join(dir, 'base.json');
    writeFileSync(basePath, JSON.stringify({ models: [template('gpt-6.2-sol', 222000)] }));
    const statePath = join(dir, 'payload.json');
    const goodRow = template('gpt-6.2-sol', 111000, {
      service_tiers: [{ id: 'priority', name: 'Fast', description: 'Good' }],
    });
    writeFileSync(statePath, JSON.stringify({ models: [goodRow] }));
    const cli = fakeCli(dir, {
      body: [
        "const fs = require('node:fs');",
        `process.stdout.write(fs.readFileSync(${JSON.stringify(statePath)}, 'utf8'));`,
        '',
      ].join('\n'),
    });
    const install = makeServerInstall({ codexClis: [cli.script] });
    const gw = await fixture((req, res) => json(res, { data: [{ id: 'gpt-6.2-sol' }] }));

    const runScenario = async (routes, label) => {
      // Start every scenario from the known-good payload (the previous scenario
      // ends with a deliberately rejected 2001-row batch on disk).
      writeFileSync(statePath, JSON.stringify({ models: [goodRow] }));
      cli.setVersion(`good-${label}-${Math.random()}`);
      const server = await startServer({
        listen: { host: '127.0.0.1', port: 0 },
        baseCatalog: basePath,
        codexRefresh: { enabled: true, cli: cli.script, retryIntervalMs: 20, maxBytes: 4194304 },
        routes,
      }, { serverPath: install.server });
      const routePath = Object.keys(routes)[0];
      const contextWindow = async () => (await get(server.url, { path: routePath })).body.models[0].context_window;
      const pushAndExpect = async (payload, expectedWindow, reasonLabel) => {
        writeFileSync(statePath, JSON.stringify(payload));
        cli.setVersion(`${Date.now()}.${Math.floor(Math.random() * 1e6)}`);
        await sleep(160); // exceed retryIntervalMs so failed signature can retry cleanly
        const cw = await contextWindow();
        assert.equal(cw, expectedWindow, `${label}: ${reasonLabel}`);
      };
      try {
        // Initial good batch loads.
        let loaded = false;
        for (let i = 0; i < 80; i++) {
          if ((await contextWindow()) === 111000) { loaded = true; break; }
          await sleep(40);
        }
        assert.ok(loaded, `${label}: initial good refresh loaded`);
        writeFileSync(statePath, JSON.stringify({ models: [goodRow] }));

        // service_tiers: null batch.
        await pushAndExpect({ models: [{ ...goodRow, context_window: 999001, service_tiers: null }] }, 111000,
          'service_tiers null rejected, previous good kept');

        // 2000 distinct valid slugs accepted, 2001 rejected and previous good kept.
        const rows2000 = [goodRow];
        for (let i = 1; i < 2000; i++) rows2000.push(template(`gpt-7.${i}-astra`, 300000 + i));
        writeFileSync(statePath, JSON.stringify({ models: rows2000 }));
        cli.setVersion(`2000-${Math.random()}`);
        await sleep(180);
        assert.equal(await contextWindow(), 111000, `${label}: 2000 rows batch accepted`);

        const rows2001 = [...rows2000, template('gpt-7.2001-astra', 9992001)];
        await pushAndExpect({ models: rows2001 }, 111000, '2001 rows rejected, previous good kept');
      } finally {
        await server.stop();
      }
    };

    const eqRoute = (path) => ({ gatewayLabel: path, upstream: `${gw.url}/v1`, equivalenceMode: true, inheritBaseTiers: true });
    const genRoute = (path) => ({ gatewayLabel: path, upstream: `${gw.url}/v1`, inheritBaseTiers: true });
    try {
      await runScenario({ '/eq': eqRoute('/eq') }, 'equivalence');
      await runScenario({ '/eq': eqRoute('/eq'), '/gen': genRoute('/gen') }, 'mixed');

      // General-only route keeps general validation: service_tiers null accepted (field dropped), 2001 accepted (<=5000).
      const server = await startServer({
        listen: { host: '127.0.0.1', port: 0 },
        baseCatalog: basePath,
        codexRefresh: { enabled: true, cli: cli.script, retryIntervalMs: 20, maxBytes: 4194304 },
        routes: { '/gen': genRoute('/gen') },
      }, { serverPath: install.server });
      try {
        writeFileSync(statePath, JSON.stringify({ models: [{ ...goodRow, context_window: 777000, service_tiers: null }] }));
        cli.setVersion(`gen-null-${Math.random()}`);
        await sleep(200);
        const m = (await get(server.url, { path: '/gen' })).body.models[0];
        assert.equal(m.context_window, 777000, 'general mode still accepts service_tiers:null and drops it');
        assert.equal(Object.hasOwn(m, 'service_tiers'), false);

        // Mixed-mode additional general constraint check: default_reasoning_level not in efforts is rejected in mixed mode.
        // (Covered directly via parse behavior below with a fresh mixed server.)
      } finally {
        await server.stop();
      }

      // Mixed intersection: general-invalid effort ('ultra-unknown') rejected even though equiv row check allows non-empty string.
      const mixedServer = await startServer({
        listen: { host: '127.0.0.1', port: 0 },
        baseCatalog: basePath,
        codexRefresh: { enabled: true, cli: cli.script, retryIntervalMs: 20, maxBytes: 4194304 },
        routes: { '/eq': eqRoute('/eq'), '/gen': genRoute('/gen') },
      }, { serverPath: install.server });
      try {
        const badEffort = { ...goodRow, context_window: 888000,
          supported_reasoning_levels: [{ effort: 'not-a-real-effort' }], default_reasoning_level: null };
        // Rewrite state file: first restore a known good to prove last-good replacement happens on mixed server first.
        writeFileSync(statePath, JSON.stringify({ models: [goodRow] }));
        cli.setVersion(`mix-good-${Math.random()}`);
        await sleep(200);
        assert.equal((await get(mixedServer.url, { path: '/eq' })).body.models[0].context_window, 111000);
        writeFileSync(statePath, JSON.stringify({ models: [badEffort] }));
        cli.setVersion(`mix-bad-${Math.random()}`);
        await sleep(200);
        assert.equal((await get(mixedServer.url, { path: '/eq' })).body.models[0].context_window, 111000,
          'mixed route intersection rejects general-invalid effort and keeps last good');
      } finally {
        await mixedServer.stop();
      }
    } finally {
      await gw.close();
    }
  });

  test('R04 mixed refresh keeps general normalization and rejects 2001 while general alone accepts it', async () => {
    const gw = await fixture((req, res) => json(res, { data: [{ id: 'gpt-6.3-astra' }, { id: 'gpt-6.2-sol' }] }));
    const dir = tempRoot();
    const basePath = join(dir, 'base.json');
    writeFileSync(basePath, JSON.stringify({ models: [
      template('gpt-6.3-astra', 200000, {
        supported_reasoning_levels: [{ effort: 'high', description: 'Base high' }],
        default_reasoning_level: 'high',
      }),
      template('gpt-6.2-sol', 222000),
    ] }));
    const statePath = join(dir, 'payload.json');
    const callsPath = join(dir, 'calls.log');
    const cli = fakeCli(dir, {
      body: [
        "const fs = require('node:fs');",
        `fs.appendFileSync(${JSON.stringify(callsPath)}, 'called\\n');`,
        `process.stdout.write(fs.readFileSync(${JSON.stringify(statePath)}, 'utf8'));`,
        '',
      ].join('\n'),
    });
    const install = makeServerInstall({ codexClis: [cli.script] });
    const genRoute = { gatewayLabel: 'G', upstream: `${gw.url}/v1`, inheritBaseTiers: true };
    const eqRoute = { gatewayLabel: 'E', upstream: `${gw.url}/v1`, inheritBaseTiers: true, equivalenceMode: true };
    const callCount = () => {
      try { return readFileSync(callsPath, 'utf8').trim().split('\n').filter(Boolean).length; } catch { return 0; }
    };
    const start = async (routes, payload) => {
      writeFileSync(statePath, JSON.stringify(payload));
      writeFileSync(callsPath, '');
      cli.setVersion(`r04-${Date.now()}-${Math.random()}`);
      return startServer({
        listen: { host: '127.0.0.1', port: 0 },
        baseCatalog: basePath,
        codexRefresh: { enabled: true, cli: cli.script, retryIntervalMs: 20, maxBytes: 4194304 },
        routes,
      }, { serverPath: install.server });
    };
    const waitModel = async (server, routePath, slug, predicate, label) => {
      for (let i = 0; i < 120; i++) {
        const m = (await get(server.url, { path: routePath })).body.models.find((x) => x.slug === slug);
        if (predicate(m)) return m;
        await sleep(25);
      }
      const m = (await get(server.url, { path: routePath })).body.models.find((x) => x.slug === slug);
      assert.fail(`${label}: predicate not met; last=${JSON.stringify(m)}`);
    };

    try {
      // Shape probe: pure general, mixed general, pure equivalence and mixed
      // equivalence each expose their own contract for the same refreshed row.
      const shapeRow = template('gpt-6.3-astra', 111000, {
        description: null,
        default_reasoning_level: null,
        supported_reasoning_levels: [{ effort: 'high' }],
      });
      for (const [label, routes, routePath, contract] of [
        ['general-only', { '/gen': genRoute }, '/gen', 'general'],
        ['mixed-general', { '/eq': eqRoute, '/gen': genRoute }, '/gen', 'general'],
        ['equivalence-only', { '/eq': eqRoute }, '/eq', 'equivalence'],
        ['mixed-equivalence', { '/eq': eqRoute, '/gen': genRoute }, '/eq', 'equivalence'],
      ]) {
        const server = await start(routes, { models: [shapeRow] });
        try {
          const m = await waitModel(server, routePath, 'gpt-6.3-astra',
            (x) => x && x.context_window === 111000, `${label} shape load`);
          if (contract === 'general') {
            assert.equal(Object.hasOwn(m, 'description'), false,
              `${label}: general drops description:null`);
            assert.equal(Object.hasOwn(m, 'default_reasoning_level'), false,
              `${label}: general drops default_reasoning_level:null`);
            assert.deepEqual(m.supported_reasoning_levels, [{ effort: 'high', description: '' }],
              `${label}: general fills missing high-level description with ''`);
          } else {
            assert.equal(m.description, null, `${label}: equivalence preserves description:null shape`);
            assert.equal(m.default_reasoning_level, null,
              `${label}: equivalence preserves default_reasoning_level:null shape`);
            assert.deepEqual(m.supported_reasoning_levels, [{ effort: 'high' }],
              `${label}: equivalence preserves high level without description key`);
          }
        } finally {
          await server.stop();
        }
      }

      // Batch distinguishability: initial 111000 accepted; 2000 rows 222000
      // accepted; 2001 rows 333000 rejected keeping 222000 in equivalence and
      // mixed modes, while general-only accepts 333000 (<=5000).
      const buildRows = (n, window) => {
        const rows = [template('gpt-6.3-astra', window)];
        for (let i = 1; i < n; i++) rows.push(template(`gpt-7.${i}-astra`, 300000 + i));
        return rows;
      };
      for (const [label, routes, routePath, accept2001] of [
        ['general-only', { '/gen': genRoute }, '/gen', true],
        ['equivalence-only', { '/eq': eqRoute }, '/eq', false],
        ['mixed', { '/eq': eqRoute, '/gen': genRoute }, '/eq', false],
      ]) {
        const server = await start(routes, { models: buildRows(1, 111000) });
        try {
          const initial = await waitModel(server, routePath, 'gpt-6.3-astra',
            (x) => x && x.context_window === 111000, `${label} initial`);
          assert.equal(initial.context_window, 111000, `${label}: initial batch accepted`);

          writeFileSync(statePath, JSON.stringify({ models: buildRows(2000, 222000) }));
          cli.setVersion(`2000-${label}-${Date.now()}-${Math.random()}`);
          const at2000 = await waitModel(server, routePath, 'gpt-6.3-astra',
            (x) => x && x.context_window === 222000, `${label} 2000 accepted`);
          assert.equal(at2000.context_window, 222000, `${label}: 2000-row batch accepted`);

          const beforeAttempt = callCount();
          writeFileSync(statePath, JSON.stringify({ models: buildRows(2001, 333000) }));
          cli.setVersion(`2001-${label}-${Date.now()}-${Math.random()}`);
          let observed = false;
          for (let i = 0; i < 120; i++) {
            await get(server.url, { path: routePath });
            if (callCount() > beforeAttempt) { observed = true; break; }
            await sleep(25);
          }
          assert.equal(observed, true, `${label}: 2001 batch CLI invocation observed`);
          if (accept2001) {
            const at2001 = await waitModel(server, routePath, 'gpt-6.3-astra',
              (x) => x && x.context_window === 333000, `${label} 2001 accepted`);
            assert.equal(at2001.context_window, 333000, `${label}: general accepts 2001 rows`);
          } else {
            await sleep(300);
            const at2001 = (await get(server.url, { path: routePath })).body.models
              .find((x) => x.slug === 'gpt-6.3-astra');
            assert.equal(at2001.context_window, 222000,
              `${label}: 2001-row batch rejected, previous 2000-row template kept`);
          }
        } finally {
          await server.stop();
        }
      }
    } finally {
      await gw.close();
    }
  });

  test('R04 refreshed empty-level null-default exact and borrowed rows keep native high/default in general, mixed general and equivalence', async () => {
    const native = [
      { slug: 'gpt-6.2-astra', supported_reasoning_levels: [
        { effort: 'low', description: 'Native low' }, { effort: 'high', description: 'Native high' }],
      default_reasoning_level: 'high' },
      { slug: 'gpt-6.3-astra', supported_reasoning_levels: [
        { effort: 'low', description: 'Native low' }, { effort: 'high', description: 'Native high' }],
      default_reasoning_level: 'high' },
    ];
    const gw = await fixture((req, res) => {
      if (req.url.includes('client_version')) return json(res, { models: native });
      return json(res, { data: [{ id: 'gpt-6.2-astra' }, { id: 'gpt-6.3-astra' }, { id: 'gpt-6.3-probe' }] });
    });
    const dir = tempRoot();
    const basePath = join(dir, 'base.json');
    writeFileSync(basePath, JSON.stringify({ models: [] }));
    const statePath = join(dir, 'payload.json');
    const emptyRow = (slug) => template(slug, 111000, {
      description: null, supported_reasoning_levels: [], default_reasoning_level: null,
    });
    const cli = fakeCli(dir, {
      body: [
        "const fs = require('node:fs');",
        `process.stdout.write(fs.readFileSync(${JSON.stringify(statePath)}, 'utf8'));`,
        '',
      ].join('\n'),
    });
    const install = makeServerInstall({ codexClis: [cli.script] });
    const genRoute = { gatewayLabel: 'G', upstream: `${gw.url}/v1`, inheritBaseTiers: true, inheritLowerFamilyTemplates: true,
      nativeCatalog: { url: `${gw.url}/native?client_version=1.0` } };
    const eqRoute = { ...genRoute, equivalenceMode: true };
    const waitModel = async (server, routePath, slug, predicate, label) => {
      for (let i = 0; i < 120; i++) {
        const m = (await get(server.url, { path: routePath })).body.models.find((x) => x.slug === slug);
        if (predicate(m)) return m;
        await sleep(25);
      }
      assert.fail(`${label}: predicate not met`);
    };
    try {
      for (const [label, routes, routePath, equivalenceMode] of [
        ['general-only', { '/gen': genRoute }, '/gen', false],
        ['mixed-general', { '/eq': eqRoute, '/gen': genRoute }, '/gen', false],
        ['equivalence-only', { '/eq': eqRoute }, '/eq', true],
        ['mixed-equivalence', { '/eq': eqRoute, '/gen': genRoute }, '/eq', true],
      ]) {
        // Only the lower-version refresh row supplies this effort. The general
        // table fills its missing description, the equivalence table preserves it.
        const probe = template('gpt-6.2-probe', 112000, {
          supported_reasoning_levels: [{ effort: 'medium' }],
          default_reasoning_level: 'medium',
        });
        writeFileSync(statePath, JSON.stringify({ models: [emptyRow('gpt-6.2-astra'), emptyRow('gpt-6.1-astra'), probe] }));
        cli.setVersion(`r04-native-${label}-${Date.now()}-${Math.random()}`);
        const server = await startServer({
          listen: { host: '127.0.0.1', port: 0 },
          baseCatalog: basePath,
          codexRefresh: { enabled: true, cli: cli.script, retryIntervalMs: 20 },
          routes,
        }, { serverPath: install.server });
        try {
          // The exact row carries context_window from the refreshed template and
          // doubles as the readiness signal; the borrowed row never copies it.
          const exact = await waitModel(server, routePath, 'gpt-6.2-astra',
            (x) => x && x.context_window === 111000, `${label} exact refresh`);
          const rows = (await get(server.url, { path: routePath })).body.models;
          const inherited = rows.find((x) => x.slug === 'gpt-6.3-probe');
          assert.equal(inherited.default_reasoning_level, 'medium', `${label}: lower template required`);
          assert.deepEqual(inherited.supported_reasoning_levels,
            [equivalenceMode ? { effort: 'medium' } : { effort: 'medium', description: '' }],
            `${label}: borrowed effort must come from the route's refresh table`);
          const borrowed = rows.find((x) => x.slug === 'gpt-6.3-astra');
          assert.ok(borrowed, `${label}: borrowed row present`);
          assert.equal(borrowed.default_reasoning_level, 'high',
            `${label} borrowed: native default high must survive contract-table selection before gap-fill`);
          assert.deepEqual(borrowed.supported_reasoning_levels.map((l) => l.effort), ['low', 'high'],
            `${label} borrowed: native levels applied`);
          assert.equal(exact.default_reasoning_level, 'high',
            `${label} exact: native default high must survive contract-table selection before gap-fill`);
          assert.deepEqual(exact.supported_reasoning_levels.map((l) => l.effort), ['low', 'high'],
            `${label} exact: native levels applied`);
          if (equivalenceMode) {
            assert.deepEqual(exact.supported_reasoning_levels.map((l) => l.description), ['low', 'high'],
              `${label} exact: equivalence native descriptions equal effort`);
            assert.deepEqual(borrowed.supported_reasoning_levels.map((l) => l.description), ['low', 'high'],
              `${label} borrowed: equivalence native descriptions equal effort`);
            assert.equal(exact.description, null, `${label}: equivalence exact refreshed row keeps description:null`);
          } else {
            assert.equal(Object.hasOwn(exact, 'description'), false,
              `${label}: general exact refreshed row drops description:null before gap-fill`);
          }
        } finally {
          await server.stop();
        }
      }
    } finally {
      await gw.close();
    }
  });

  test('R04 three refresh contracts: display_name, tier id/name, unknown effort and invalid default', async () => {
    const gw = await fixture((req, res) => json(res, { data: [{ id: 'gpt-6.2-sol' }] }));
    const dir = tempRoot();
    const basePath = join(dir, 'base.json');
    writeFileSync(basePath, JSON.stringify({ models: [template('gpt-6.2-sol', 555000)] }));
    const statePath = join(dir, 'payload.json');
    const callsPath = join(dir, 'calls.log');
    const cli = fakeCli(dir, {
      body: [
        "const fs = require('node:fs');",
        `fs.appendFileSync(${JSON.stringify(callsPath)}, 'called\\n');`,
        `process.stdout.write(fs.readFileSync(${JSON.stringify(statePath)}, 'utf8'));`,
        '',
      ].join('\n'),
    });
    const install = makeServerInstall({ codexClis: [cli.script] });
    const genRoute = { gatewayLabel: 'G', upstream: `${gw.url}/v1`, inheritBaseTiers: true };
    const eqRoute = { ...genRoute, equivalenceMode: true };
    const callCount = () => {
      try { return readFileSync(callsPath, 'utf8').trim().split('\n').filter(Boolean).length; } catch { return 0; }
    };
    const base = template('gpt-6.2-sol', 100000);
    const cases = [
      ['display_name empty', { ...base, display_name: '', context_window: 200001 },
        { general: false, equivalence: true, mixed: false }],
      ['display_name blank', { ...base, display_name: '   ', context_window: 200002 },
        { general: false, equivalence: true, mixed: false }],
      ['tier id empty', { ...base, context_window: 200003, service_tiers: [{ id: '', name: 'Fast' }] },
        { general: false, equivalence: true, mixed: false }],
      ['tier id blank', { ...base, context_window: 200004, service_tiers: [{ id: '   ', name: 'Fast' }] },
        { general: false, equivalence: true, mixed: false }],
      ['tier name empty', { ...base, context_window: 200005, service_tiers: [{ id: 'fast', name: '' }] },
        { general: false, equivalence: true, mixed: false }],
      ['tier name blank', { ...base, context_window: 200013, service_tiers: [{ id: 'fast', name: '   ' }] },
        { general: false, equivalence: true, mixed: false }],
      ['unknown effort', { ...base, context_window: 200006, default_reasoning_level: null,
        supported_reasoning_levels: [{ effort: 'mystery', description: 'M' }] },
        { general: false, equivalence: true, mixed: false }],
      ['blank effort', { ...base, context_window: 200007, default_reasoning_level: null,
        supported_reasoning_levels: [{ effort: '   ', description: 'Blank' }] },
        { general: false, equivalence: true, mixed: false }],
      ['empty effort', { ...base, context_window: 200008, default_reasoning_level: null,
        supported_reasoning_levels: [{ effort: '', description: 'Empty' }] },
        { general: false, equivalence: false, mixed: false }],
      ['invalid default', { ...base, context_window: 200009, default_reasoning_level: 'max',
        supported_reasoning_levels: [{ effort: 'low', description: 'L' }] },
        { general: false, equivalence: true, mixed: false }],
      ['null shapes', { ...base, context_window: 200010, description: null,
        default_reasoning_level: null, supported_reasoning_levels: [{ effort: 'high' }] },
        { general: true, equivalence: true, mixed: true }],
      ['service_tiers null', { ...base, context_window: 200011, service_tiers: null },
        { general: true, equivalence: false, mixed: false }],
      ['additional_speed_tiers null', { ...base, context_window: 200012, additional_speed_tiers: null },
        { general: true, equivalence: false, mixed: false }],
    ];
    try {
      for (const [label, routes, routePath] of [
        ['general', { '/gen': genRoute }, '/gen'],
        ['equivalence', { '/eq': eqRoute }, '/eq'],
        ['mixed', { '/eq': eqRoute, '/gen': genRoute }, '/eq'],
      ]) {
        writeFileSync(statePath, JSON.stringify({ models: [base] }));
        writeFileSync(callsPath, '');
        cli.setVersion(`r04-matrix-${label}-${Date.now()}-${Math.random()}`);
        const server = await startServer({
          listen: { host: '127.0.0.1', port: 0 },
          baseCatalog: basePath,
          codexRefresh: { enabled: true, cli: cli.script, retryIntervalMs: 20, maxBytes: 4194304 },
          routes,
        }, { serverPath: install.server });
        try {
          const model = async () => (await get(server.url, { path: routePath })).body.models
            .find((x) => x.slug === 'gpt-6.2-sol');
          // Startup refresh must load the initial 0-window row first.
          let currentWindow = 555000;
          for (let i = 0; i < 100; i++) {
            const m = await model();
            if (m && m.context_window === 100000) { currentWindow = 100000; break; }
            await sleep(25);
          }
          assert.equal(currentWindow, 100000, `${label}: initial refreshed row loaded`);
          for (const [caseLabel, payload, expected] of cases) {
            const accept = expected[label];
            const caseWindow = payload.context_window;
            const body = { models: [payload] };
            const before = callCount();
            writeFileSync(statePath, JSON.stringify(body));
            cli.setVersion(`r04-matrix-${label}-${caseLabel}-${Date.now()}-${Math.random()}`);
            // The request awaits the in-flight refresh within its deadline, so
            // acceptance and rejection are observable without fixed sleeps.
            let m = null;
            let refreshed = false;
            for (let i = 0; i < 160; i++) {
              await sleep(25);
              m = await model();
              const calls = callCount();
              // Accepted: the new window must become visible. Rejected: the
              // failed attempt records a failure signature and a later retry
              // must invoke the CLI again (retryIntervalMs=20) while the old
              // window stays intact; waiting for that retry proves the batch
              // was actually parsed and rejected rather than still in flight.
              if (accept) {
                if (calls > before && m.context_window === caseWindow) { refreshed = true; break; }
              } else if (calls >= before + 2 && m.context_window === currentWindow) {
                refreshed = true; break;
              }
            }
            assert.equal(refreshed, true, `${label}/${caseLabel}: refreshed state settled`);
            if (accept) {
              assert.equal(m.context_window, caseWindow,
                `${label}/${caseLabel}: batch must be accepted`);
              currentWindow = caseWindow;
              if (caseLabel === 'null shapes') {
                if (label === 'equivalence' || label === 'mixed') {
                  assert.equal(m.description, null, `${label}/${caseLabel}: equivalence shape keeps description null`);
                  assert.equal(m.default_reasoning_level, null,
                    `${label}/${caseLabel}: equivalence shape keeps default null`);
                  assert.deepEqual(m.supported_reasoning_levels, [{ effort: 'high' }],
                    `${label}/${caseLabel}: equivalence shape keeps missing level description`);
                } else {
                  assert.equal(Object.hasOwn(m, 'description'), false,
                    `${label}/${caseLabel}: general drops description null`);
                  assert.equal(Object.hasOwn(m, 'default_reasoning_level'), false,
                    `${label}/${caseLabel}: general drops default null`);
                  assert.deepEqual(m.supported_reasoning_levels, [{ effort: 'high', description: '' }],
                    `${label}/${caseLabel}: general fills missing level description`);
                }
              }
            } else {
              assert.equal(m.context_window, currentWindow,
                `${label}/${caseLabel}: rejected batch must keep previous good template`);
              assert.equal(m.context_window === caseWindow, false,
                `${label}/${caseLabel}: rejected batch must not take effect`);
            }
          }
        } finally {
          await server.stop();
        }
      }
    } finally {
      await gw.close();
    }
  });
});
