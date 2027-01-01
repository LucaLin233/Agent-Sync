// Optional native reasoning-level catalog gap-filling — offline fixtures only.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { FAKE_TOKEN, cleanupRoots, fixture, get, json, respondLater, startServer } from './helpers.mjs';

after(() => cleanupRoots());

const KIMI_LEVELS = [
  { effort: 'low', description: 'Light reasoning' },
  { effort: 'medium', description: 'Balanced reasoning' },
  { effort: 'high', description: 'Deep reasoning' },
  { effort: 'xhigh', description: 'Very deep reasoning' },
  { effort: 'max', description: 'Maximum reasoning' },
];

describe('optional native catalog: gap-filling only', () => {
  // Primary and native catalog share one origin: the native hop reuses the
  // caller bearer, so the server refuses a different origin at startup.
  let gateway;
  let redirectTarget;
  const state = {};

  before(async () => {
    redirectTarget = await fixture((req, res) => json(res, { models: [{ slug: 'hijacked', supported_reasoning_levels: KIMI_LEVELS }] }));
    gateway = await fixture((req, res) => {
      const path = req.url.split('?')[0];
      if (path === '/v1/models') return json(res, state.primary);
      if (path === '/supplement') return json(res, { data: [{ id: 'claude-extra' }] });
      if (path !== '/api/models') return json(res, { error: 'unexpected path' }, 404);
      if (state.nativeStatus) {
        res.writeHead(state.nativeStatus, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'failure' }));
        return;
      }
      if (state.nativeGarbage) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('not-json');
        return;
      }
      if (state.nativeRedirect) {
        res.writeHead(302, { location: `${redirectTarget.url}/steal` });
        res.end();
        return;
      }
      if (state.nativeSlow) {
        respondLater(res, 4000, { models: [] });
        return;
      }
      json(res, { models: state.nativeModels });
    });
  });

  after(async () => {
    await gateway?.close();
    await redirectTarget?.close();
  });

  const nativeSeen = () => gateway.seen.filter((entry) => entry.url.startsWith('/api/models'));

  function reset() {
    state.primary = { data: [
      { id: 'kimi-k2' },
      { id: 'deepseek-flash' },
      { id: 'gpt-6.3-astra' },
    ] };
    state.nativeModels = [
      { slug: 'gpt-6.3-astra', supported_reasoning_levels: [{ effort: 'low', description: 'x' }], default_reasoning_level: 'low' },
      { slug: 'kimi-k2', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'max' },
    ];
    delete state.nativeStatus;
    delete state.nativeGarbage;
    delete state.nativeRedirect;
    delete state.nativeSlow;
  }

  async function boot(routePatch = {}, limits = {}) {
    return startServer({
      listen: { host: '127.0.0.1', port: 0 },
      ...(Object.keys(limits).length ? { limits } : {}),
      routes: {
        '/alpha/v1/models': {
          gatewayLabel: 'Alpha',
          upstream: `${gateway.url}/v1/models`,
          nativeCatalog: { url: `${gateway.url}/api/models?client_version=0.180.0` },
          ...routePatch,
        },
      },
    });
  }

  test('native catalog is off by default: no extra request, caller query ignored', async () => {
    reset();
    const server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      routes: { '/alpha/v1/models': { gatewayLabel: 'Alpha', upstream: `${gateway.url}/v1/models` } },
    });
    try {
      const beforeNative = nativeSeen().length;
      const result = await get(server.url, { query: '?client_version=0.180.0' });
      assert.equal(result.status, 200);
      assert.equal(nativeSeen().length, beforeNative);
      assert.equal(gateway.seen.at(-1).url, '/v1/models');
      const kimi = result.body.models.find((m) => m.slug === 'kimi-k2');
      assert.deepEqual(kimi.supported_reasoning_levels, []);
      assert.equal(Object.hasOwn(kimi, 'default_reasoning_level'), false);
    } finally {
      await server.stop();
    }
  });

  test('native request uses the fixed URL and bearer, preserving primary order', async () => {
    reset();
    state.nativeModels = [
      { slug: 'not-in-primary', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'max' },
      { slug: 'kimi-k2', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'max' },
    ];
    const server = await boot();
    try {
      const result = await get(server.url, { query: '?client_version=9.9.9&api_type=evil' });
      assert.equal(result.status, 200);
      assert.deepEqual(result.body.models.map((m) => m.slug), ['kimi-k2', 'deepseek-flash', 'gpt-6.3-astra']);
      const call = nativeSeen().at(-1);
      assert.equal(call.url, '/api/models?client_version=0.180.0');
      assert.equal(call.authorization, `Bearer ${FAKE_TOKEN}`);
      const kimi = result.body.models.find((m) => m.slug === 'kimi-k2');
      assert.deepEqual(kimi.supported_reasoning_levels, KIMI_LEVELS);
      assert.equal(kimi.default_reasoning_level, 'max');
      // DeepSeek / GPT without native rows stay as they were.
      const flash = result.body.models.find((m) => m.slug === 'deepseek-flash');
      assert.deepEqual(flash.supported_reasoning_levels, []);
      assert.equal(Object.hasOwn(flash, 'default_reasoning_level'), false);
    } finally {
      await server.stop();
    }
  });

  test('Kimi five levels with default max is copied, description falls back to effort', async () => {
    reset();
    state.primary = { data: [{ id: 'kimi-k2' }] };
    state.nativeModels = [{ slug: 'kimi-k2', supported_reasoning_levels: [
      { effort: 'low' }, { effort: 'medium', description: '' }, { effort: 'high', description: 'H' },
      { effort: 'xhigh', description: 'XH' }, { effort: 'max', description: 'Max' },
    ], default_reasoning_level: 'max' }];
    const server = await boot();
    try {
      const result = await get(server.url);
      const kimi = result.body.models[0];
      assert.deepEqual(kimi.supported_reasoning_levels.map((l) => l.effort),
        ['low', 'medium', 'high', 'xhigh', 'max']);
      assert.deepEqual(kimi.supported_reasoning_levels.map((l) => l.description),
        ['low', 'medium', 'H', 'XH', 'Max']);
      assert.equal(kimi.default_reasoning_level, 'max');
    } finally {
      await server.stop();
    }
  });

  test('missing or invalid native default is never inferred (no hardcoded max)', async () => {
    reset();
    state.primary = { data: [{ id: 'kimi-k2' }, { id: 'kimi-k3' }, { id: 'kimi-k4' }] };
    state.nativeModels = [
      { slug: 'kimi-k2', supported_reasoning_levels: KIMI_LEVELS },
      { slug: 'kimi-k3', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'ultra' },
      { slug: 'kimi-k4', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 42 },
    ];
    const server = await boot();
    try {
      const result = await get(server.url);
      for (const kimi of result.body.models) {
        assert.equal(kimi.supported_reasoning_levels.length, 5, kimi.slug);
        assert.equal(Object.hasOwn(kimi, 'default_reasoning_level'), false, kimi.slug);
      }
    } finally {
      await server.stop();
    }
  });

  test('malformed native levels are filtered; invalid default is dropped', async () => {
    reset();
    state.primary = { data: [{ id: 'kimi-k2' }, { id: 'kimi-bad' }] };
    state.nativeModels = [
      { slug: 'kimi-k2', supported_reasoning_levels: [
        { effort: 'low' }, { effort: 'turbo' }, { effort: 'low' }, null, { effort: 'max', description: 7 },
      ], default_reasoning_level: 'turbo' },
      { slug: 'kimi-bad', supported_reasoning_levels: [{ effort: 'nope' }], default_reasoning_level: 'nope' },
    ];
    const server = await boot();
    try {
      const result = await get(server.url);
      const k2 = result.body.models.find((m) => m.slug === 'kimi-k2');
      assert.deepEqual(k2.supported_reasoning_levels,
        [{ effort: 'low', description: 'low' }, { effort: 'max', description: 'max' }]);
      assert.equal(Object.hasOwn(k2, 'default_reasoning_level'), false);
      const bad = result.body.models.find((m) => m.slug === 'kimi-bad');
      assert.deepEqual(bad.supported_reasoning_levels, []);
      assert.equal(Object.hasOwn(bad, 'default_reasoning_level'), false);
    } finally {
      await server.stop();
    }
  });

  test('slug matching is exact: padded or case-changed native slugs do not match', async () => {
    reset();
    state.primary = { data: [{ id: 'kimi-k2' }, { id: 'Kimi-K2' }] };
    state.nativeModels = [
      { slug: ' kimi-k2 ', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'max' },
      { slug: 'kimi-k2 ', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'max' },
      { slug: 'kimi-K2', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'max' },
    ];
    const server = await boot();
    try {
      const result = await get(server.url);
      for (const model of result.body.models) {
        assert.deepEqual(model.supported_reasoning_levels, [], model.slug);
        assert.equal(Object.hasOwn(model, 'default_reasoning_level'), false, model.slug);
      }
    } finally {
      await server.stop();
    }
  });

  test('explicit route declarations win, including an explicit empty levels array', async () => {
    reset();
    state.primary = { data: [{ id: 'kimi-k2' }, { id: 'kimi-k3' }, { id: 'kimi-k4' }] };
    state.nativeModels = [
      { slug: 'kimi-k2', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'max' },
      { slug: 'kimi-k3', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'max' },
      { slug: 'kimi-k4', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'max' },
    ];
    const server = await boot({ models: {
      'kimi-k2': { reasoningLevels: [] },
      'kimi-k3': { reasoningLevels: [{ effort: 'low', description: 'Explicit low' }], defaultReasoningLevel: 'low' },
      'kimi-k4': { defaultReasoningLevel: '' },
    } });
    try {
      const result = await get(server.url);
      const byId = Object.fromEntries(result.body.models.map((m) => [m.slug, m]));
      assert.deepEqual(byId['kimi-k2'].supported_reasoning_levels, []);
      assert.equal(Object.hasOwn(byId['kimi-k2'], 'default_reasoning_level'), false);
      assert.deepEqual(byId['kimi-k3'].supported_reasoning_levels,
        [{ effort: 'low', description: 'Explicit low' }]);
      assert.equal(byId['kimi-k3'].default_reasoning_level, 'low');
      // Explicit empty default is preserved; levels are still gap-filled.
      assert.equal(byId['kimi-k4'].default_reasoning_level, '');
      assert.equal(byId['kimi-k4'].supported_reasoning_levels.length, 5);
    } finally {
      await server.stop();
    }
  });

  test('a model that already has levels keeps its own levels and default untouched', async () => {
    reset();
    const { tempRoot } = await import('./helpers.mjs');
    const { writeFileSync } = await import('node:fs');
    const basePath = `${tempRoot()}/base-models.json`;
    writeFileSync(basePath, JSON.stringify({ models: [
      { slug: 'kimi-k2', display_name: 'Kimi K2', supported_reasoning_levels: [{ effort: 'low', description: 'Bundled' }] },
      { slug: 'kimi-k3', display_name: 'Kimi K3', supported_reasoning_levels: [{ effort: 'low', description: 'Bundled' }],
        default_reasoning_level: 'low' },
    ] }));
    state.primary = { data: [{ id: 'kimi-k2' }, { id: 'kimi-k3' }] };
    state.nativeModels = [
      { slug: 'kimi-k2', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'max' },
      { slug: 'kimi-k3', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'max' },
    ];
    const server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      baseCatalog: basePath,
      routes: { '/alpha/v1/models': {
        gatewayLabel: 'Alpha',
        upstream: `${gateway.url}/v1/models`,
        nativeCatalog: { url: `${gateway.url}/api/models?client_version=0.180.0` },
      } },
    });
    try {
      const result = await get(server.url);
      const k2 = result.body.models.find((m) => m.slug === 'kimi-k2');
      assert.deepEqual(k2.supported_reasoning_levels, [{ effort: 'low', description: 'Bundled' }]);
      assert.equal(Object.hasOwn(k2, 'default_reasoning_level'), false);
      const k3 = result.body.models.find((m) => m.slug === 'kimi-k3');
      assert.deepEqual(k3.supported_reasoning_levels, [{ effort: 'low', description: 'Bundled' }]);
      assert.equal(k3.default_reasoning_level, 'low');
    } finally {
      await server.stop();
    }
  });

  test('a template default without levels is preserved, not overwritten by native default', async () => {
    reset();
    const { tempRoot } = await import('./helpers.mjs');
    const { writeFileSync } = await import('node:fs');
    const basePath = `${tempRoot()}/base-models.json`;
    writeFileSync(basePath, JSON.stringify({ models: [
      { slug: 'kimi-k2', display_name: 'Kimi K2', supported_reasoning_levels: [],
        default_reasoning_level: 'low' },
    ] }));
    state.primary = { data: [{ id: 'kimi-k2' }] };
    state.nativeModels = [{ slug: 'kimi-k2', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'max' }];
    const server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      baseCatalog: basePath,
      routes: { '/alpha/v1/models': {
        gatewayLabel: 'Alpha',
        upstream: `${gateway.url}/v1/models`,
        nativeCatalog: { url: `${gateway.url}/api/models?client_version=0.180.0` },
      } },
    });
    try {
      const result = await get(server.url);
      const k2 = result.body.models.find((m) => m.slug === 'kimi-k2');
      assert.equal(k2.supported_reasoning_levels.length, 5);
      assert.equal(k2.default_reasoning_level, 'low');
    } finally {
      await server.stop();
    }
  });

  test('native levels never touch speed tiers or create models', async () => {
    reset();
    state.primary = { data: [{ id: 'kimi-k2' }] };
    state.nativeModels = [{ slug: 'kimi-k2', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'max' }];
    const server = await boot({ models: { 'kimi-k2': { serviceTiers: [{ id: 'priority', name: 'Fast' }] } } });
    try {
      const result = await get(server.url);
      assert.equal(result.body.models.length, 1);
      assert.deepEqual(result.body.models[0].service_tiers,
        [{ id: 'priority', name: 'Fast', description: '' }]);
      assert.equal(Object.hasOwn(result.body.models[0], 'additional_speed_tiers'), false);
    } finally {
      await server.stop();
    }
  });

  test('native gap-fill applies only to primary ids, not supplement-only ids', async () => {
    reset();
    state.primary = { data: [{ id: 'kimi-k2' }] };
    state.nativeModels = [
      { slug: 'kimi-k2', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'max' },
      { slug: 'claude-extra', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'max' },
    ];
    const server = await boot({ supplement: {
      url: `${gateway.url}/supplement?api_type=openai`,
      allowIds: ['claude-extra'],
    } });
    try {
      // The supplement hop yields only its allowlisted claude-extra row.
      const result = await get(server.url);
      assert.deepEqual(result.body.models.map((m) => m.slug), ['kimi-k2', 'claude-extra']);
      assert.equal(result.body.models[0].supported_reasoning_levels.length, 5);
      const extra = result.body.models[1];
      assert.deepEqual(extra.supported_reasoning_levels, []);
      assert.equal(Object.hasOwn(extra, 'default_reasoning_level'), false);
    } finally {
      await server.stop();
    }
  });

  test('native hop runs in parallel with the primary and never extends the request', async () => {
    reset();
    // 300ms primary and 300ms native on the same origin: sequential would take
    // 600ms+, parallel must stay near one round trip.
    const slow = await fixture((req, res) => {
      const path = req.url.split('?')[0];
      if (path === '/api/models') return respondLater(res, 300, { models: [
        { slug: 'kimi-k2', supported_reasoning_levels: KIMI_LEVELS, default_reasoning_level: 'max' },
      ] });
      if (path === '/v1/models') return respondLater(res, 300, { data: [{ id: 'kimi-k2' }] });
      return json(res, { error: 'unexpected' }, 404);
    });
    try {
      const server = await startServer({
        listen: { host: '127.0.0.1', port: 0 },
        routes: { '/alpha/v1/models': {
          gatewayLabel: 'Alpha',
          upstream: `${slow.url}/v1/models`,
          nativeCatalog: { url: `${slow.url}/api/models?client_version=0.180.0` },
        } },
      });
      try {
        const started = Date.now();
        const result = await get(server.url);
        const elapsed = Date.now() - started;
        assert.equal(result.status, 200);
        assert.ok(elapsed < 550, `native hop must be parallel (took ${elapsed}ms)`);
        assert.equal(result.body.models[0].supported_reasoning_levels.length, 5);
      } finally {
        await server.stop();
      }
    } finally {
      await slow.close();
    }
  });

  test('native failure modes degrade to the primary list with no error fields', async () => {
    for (const [label, mutate] of [
      ['http 500', () => { state.nativeStatus = 500; }],
      ['unparsable body', () => { state.nativeGarbage = true; }],
      ['redirect', () => { state.nativeRedirect = true; }],
    ]) {
      reset();
      mutate();
      const server = await boot();
      try {
        const result = await get(server.url);
        assert.equal(result.status, 200, label);
        assert.deepEqual(result.body.models.map((m) => m.slug),
          ['kimi-k2', 'deepseek-flash', 'gpt-6.3-astra'], label);
        assert.equal(Object.hasOwn(result.body.models[0], 'supported_reasoning_levels'), true, label);
        assert.deepEqual(result.body.models[0].supported_reasoning_levels, [], label);
        assert.equal(redirectTarget.seen.length, 0, label);
      } finally {
        await server.stop();
      }
    }
  });

  test('native timeout is bounded by the shared budget and does not delay the catalog', async () => {
    reset();
    state.nativeSlow = true;
    const server = await boot({}, { totalBudgetMs: 600, nativeCatalogTimeoutMs: 5000 });
    try {
      const started = Date.now();
      const result = await get(server.url);
      const elapsed = Date.now() - started;
      assert.equal(result.status, 200);
      assert.ok(elapsed < 1500, `native hop must not extend the budget (took ${elapsed}ms)`);
      assert.deepEqual(result.body.models[0].supported_reasoning_levels, []);
    } finally {
      await server.stop();
    }
  });

  test('primary failure aborts the optional native hop and keeps original status', async () => {
    const failing = await fixture((req, res) => {
      const path = req.url.split('?')[0];
      if (path === '/api/models') return respondLater(res, 4000, { models: [] });
      if (path === '/v1/models') return json(res, { error: 'boom' }, 500);
      return json(res, { error: 'unexpected' }, 404);
    });
    try {
      const server = await startServer({
        listen: { host: '127.0.0.1', port: 0 },
        routes: { '/alpha/v1/models': {
          gatewayLabel: 'Alpha',
          upstream: `${failing.url}/v1/models`,
          nativeCatalog: { url: `${failing.url}/api/models?client_version=0.180.0`, timeoutMs: 5000 },
        } },
      });
      try {
        const started = Date.now();
        const result = await get(server.url);
        const elapsed = Date.now() - started;
        assert.equal(result.status, 502);
        assert.deepEqual(result.body, { error: 'upstream_error' });
        assert.ok(elapsed < 1200, `failed primary must not await native (took ${elapsed}ms)`);
      } finally {
        await server.stop();
      }
    } finally {
      await failing.close();
    }
  });
});
