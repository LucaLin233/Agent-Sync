// Same-family lower-version template borrowing — offline, synthetic only.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cleanupRoots, fixture, get, json, runServerExpectingExit, startServer, tempRoot,
} from './helpers.mjs';
import { template } from './generalization-helpers.mjs';

after(() => cleanupRoots());

describe('same-family lower-version template borrowing', () => {
  let gateway;
  before(async () => {
    gateway = await fixture((req, res) => json(res, { data: [{ id: 'gpt-6.11-demo' }] }));
  });
  after(async () => { await gateway?.close(); });

  function familyBase(dir, extra = []) {
    const models = [
      template('gpt-6.9-demo', 960, {
        service_tiers: [
          { id: 'priority', name: 'Fast', description: 'Fast tier' },
          { id: 'ultrafast', name: 'Ultrafast', description: 'Ultra' },
        ],
        additional_speed_tiers: ['Fast', 'Ultrafast'],
        default_service_tier: 'priority',
      }),
      template('gpt-6.10-demo', 1010, {
        supported_reasoning_levels: [{ effort: 'high', description: 'High' }, { effort: 'max', description: 'Max' }],
        default_reasoning_level: 'high',
        service_tiers: [
          { id: 'priority', name: 'Fast', description: '' },
          { id: 'ultrafast', name: 'Ultrafast', description: 'Ultra' },
        ],
        additional_speed_tiers: ['Fast', 'Ultrafast'],
        default_service_tier: 'priority',
      }),
      template('gpt-6.12-demo', 1210),
      template('gpt-5.5-demo', 550),
      template('gpt-6.10-other', 999),
      ...extra,
    ];
    const path = join(dir, 'base.json');
    writeFileSync(path, JSON.stringify({ models }));
    return path;
  }

  function boot(basePath, routePatch = {}) {
    return startServer({
      listen: { host: '127.0.0.1', port: 0 },
      baseCatalog: basePath,
      routes: { '/alpha/v1/models': {
        gatewayLabel: 'Alpha',
        upstream: `${gateway.url}/v1/models`,
        ...routePatch,
      } },
    });
  }

  test('off by default; unmatched id stays minimal', async () => {
    const dir = tempRoot();
    const server = await boot(familyBase(dir));
    try {
      const model = (await get(server.url)).body.models[0];
      assert.deepEqual(model.supported_reasoning_levels, []);
      assert.equal(Object.hasOwn(model, 'default_reasoning_level'), false);
      assert.equal(Object.hasOwn(model, 'service_tiers'), false);
    } finally {
      await server.stop();
    }
  });

  test('borrows nearest strictly lower version: levels, default, Fast only, no other fields', async () => {
    const dir = tempRoot();
    const server = await boot(familyBase(dir), { inheritLowerFamilyTemplates: true, inheritBaseTiers: true });
    try {
      const model = (await get(server.url)).body.models[0];
      assert.equal(model.slug, 'gpt-6.11-demo');
      assert.deepEqual(model.supported_reasoning_levels,
        [{ effort: 'high', description: 'High' }, { effort: 'max', description: 'Max' }]);
      assert.equal(model.default_reasoning_level, 'high');
      // Speed borrowing requires name Fast and id fast/priority; Ultrafast is never borrowed.
      assert.deepEqual(model.service_tiers, [{ id: 'priority', name: 'Fast', description: '' }]);
      assert.deepEqual(model.additional_speed_tiers, ['Fast']);
      assert.equal(Object.hasOwn(model, 'default_service_tier'), false);
      // Target-only fields are never copied from the borrowed template.
      assert.equal(Object.hasOwn(model, 'context_window'), false);
      assert.equal(model.base_instructions.includes('gemini'), false);
      assert.equal(model.base_instructions.includes('gpt-6.10-demo'), false);
    } finally {
      await server.stop();
    }
  });

  test('without inheritBaseTiers only reasoning is borrowed, never speed', async () => {
    const dir = tempRoot();
    const server = await boot(familyBase(dir), { inheritLowerFamilyTemplates: true });
    try {
      const model = (await get(server.url)).body.models[0];
      assert.deepEqual(model.supported_reasoning_levels.map((l) => l.effort), ['high', 'max']);
      assert.equal(Object.hasOwn(model, 'service_tiers'), false);
      assert.equal(Object.hasOwn(model, 'additional_speed_tiers'), false);
      assert.equal(Object.hasOwn(model, 'default_service_tier'), false);
    } finally {
      await server.stop();
    }
  });

  test('Fast predicate is exact: lowercase fast id with Fast name is borrowed; FAST or wrong ids are not', async () => {
    const dir = tempRoot();
    const base = familyBase(dir, [template('gpt-6.10-demo', 700, {
      service_tiers: [
        { id: 'fast', name: 'Fast', description: 'lowercase id' },
        { id: 'priority', name: 'FAST', description: 'wrong case name' },
        { id: 'ultrafast', name: 'Fast', description: 'wrong id' },
        { id: 'flex', name: 'Fast', description: 'wrong id' },
        { id: 'priority', name: 'priority', description: 'wrong name' },
      ],
      additional_speed_tiers: ['Fast', 'fast', 'Ultrafast'],
      default_service_tier: 'fast',
    })]);
    const server = await boot(base, { inheritLowerFamilyTemplates: true, inheritBaseTiers: true });
    try {
      const model = (await get(server.url)).body.models[0];
      assert.deepEqual(model.service_tiers, [{ id: 'fast', name: 'Fast', description: 'lowercase id' }]);
      assert.deepEqual(model.additional_speed_tiers, ['Fast']);
      assert.equal(Object.hasOwn(model, 'default_service_tier'), false);
    } finally {
      await server.stop();
    }
  });

  test('no strictly lower version or different series stays minimal; exact template never borrows', async () => {
    const dir = tempRoot();
    const noLower = familyBase(dir, []);
    // Remove the 6.9 entry by using only ids the route can see.
    const basePath = join(dir, 'only-lower.json');
    writeFileSync(basePath, JSON.stringify({ models: [
      template('gpt-6.10-other', 1),
      template('gpt-6.12-demo', 2),
    ] }));
    let server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      baseCatalog: basePath,
      routes: { '/alpha/v1/models': {
        gatewayLabel: 'Alpha',
        upstream: `${gateway.url}/v1/models`,
        inheritLowerFamilyTemplates: true,
        inheritBaseTiers: true,
      } },
    });
    try {
      const model = (await get(server.url)).body.models[0];
      assert.deepEqual(model.supported_reasoning_levels, []);
      assert.equal(Object.hasOwn(model, 'service_tiers'), false);
    } finally {
      await server.stop();
    }
    // Exact name in base wins over borrowing; gpt-6.11-demo template is exact.
    const exactBase = join(dir, 'exact.json');
    writeFileSync(exactBase, JSON.stringify({ models: [
      template('gpt-6.10-demo', 10),
      template('gpt-6.11-demo', 1111, { supported_reasoning_levels: [{ effort: 'ultra', description: 'Exact' }],
        default_reasoning_level: 'ultra' }),
    ] }));
    server = await boot(exactBase, { inheritLowerFamilyTemplates: true, inheritBaseTiers: true });
    try {
      const model = (await get(server.url)).body.models[0];
      assert.equal(model.context_window, 1111);
      assert.deepEqual(model.supported_reasoning_levels.map((l) => l.effort), ['ultra']);
      assert.equal(model.default_reasoning_level, 'ultra');
    } finally {
      await server.stop();
    }
    assert.ok(noLower);
  });

  test('borrowed levels transitioning to exact templates never leave invalid inherited defaults', async () => {
    const dir = tempRoot();
    // Same model id becomes present as an exact template after borrowing was
    // possible. The exact template's own default must be cleaned when the
    // route explicitly overrides its levels.
    const base = join(dir, 'exact-transition.json');
    writeFileSync(base, JSON.stringify({ models: [
      template('gpt-6.10-demo', 100, {
        supported_reasoning_levels: [{ effort: 'high', description: 'High' }],
        default_reasoning_level: 'high',
        service_tiers: [{ id: 'priority', name: 'Fast', description: 'Fast' }],
        default_service_tier: 'priority',
      }),
      template('gpt-6.11-demo', 200, {
        supported_reasoning_levels: [{ effort: 'high', description: 'High' }],
        default_reasoning_level: 'high',
        service_tiers: [{ id: 'priority', name: 'Fast', description: 'Fast' }],
        default_service_tier: 'priority',
      }),
    ] }));
    const server = await boot(base, {
      inheritLowerFamilyTemplates: true,
      inheritBaseTiers: true,
      models: {
        'gpt-6.11-demo': {
          reasoningLevels: [],
          serviceTiers: [{ id: 'flex', name: 'Flex', description: 'Explicit flex' }],
        },
      },
    });
    try {
      const model = (await get(server.url)).body.models[0];
      assert.equal(model.slug, 'gpt-6.11-demo');
      assert.deepEqual(model.supported_reasoning_levels, []);
      assert.equal(Object.hasOwn(model, 'default_reasoning_level'), false);
      assert.deepEqual(model.service_tiers, [{ id: 'flex', name: 'Flex', description: 'Explicit flex' }]);
      assert.equal(Object.hasOwn(model, 'default_service_tier'), false);
    } finally {
      await server.stop();
    }
  });

  test('exact template defaults are cleaned when explicit overrides remove their target', async () => {
    const dir = tempRoot();
    const base = join(dir, 'exact-base.json');
    writeFileSync(base, JSON.stringify({ models: [
      template('gpt-6.11-demo', 100, {
        supported_reasoning_levels: [{ effort: 'high', description: 'High' }],
        default_reasoning_level: 'high',
        service_tiers: [{ id: 'priority', name: 'Fast', description: 'Fast' }],
        additional_speed_tiers: ['Fast'],
        default_service_tier: 'priority',
      }),
    ] }));
    // Explicit partial tiers that still include the default keep it; removing
    // the default's tier drops the default rather than leaving it dangling.
    const keep = await boot(base, {
      inheritBaseTiers: true,
      models: { 'gpt-6.11-demo': {
        reasoningLevels: [{ effort: 'high', description: 'H' }],
        serviceTiers: [{ id: 'priority', name: 'Fast', description: 'F' }],
      } },
    });
    try {
      const model = (await get(keep.url)).body.models[0];
      assert.equal(model.default_service_tier, 'priority');
      assert.equal(model.default_reasoning_level, 'high');
    } finally {
      await keep.stop();
    }
    const drop = await boot(base, {
      inheritBaseTiers: true,
      models: { 'gpt-6.11-demo': {
        reasoningLevels: [{ effort: 'low', description: 'L' }],
        serviceTiers: [{ id: 'flex', name: 'Flex', description: 'Flex' }],
      } },
    });
    try {
      const model = (await get(drop.url)).body.models[0];
      assert.equal(Object.hasOwn(model, 'default_reasoning_level'), false);
      assert.equal(Object.hasOwn(model, 'default_service_tier'), false);
      assert.deepEqual(model.service_tiers, [{ id: 'flex', name: 'Flex', description: 'Flex' }]);
    } finally {
      await drop.stop();
    }
    // Explicit defaults always win, even if unusual.
    const explicit = await boot(base, {
      inheritBaseTiers: true,
      models: { 'gpt-6.11-demo': {
        reasoningLevels: [],
        defaultReasoningLevel: 'low',
        serviceTiers: [],
        defaultServiceTier: 'flex',
      } },
    });
    try {
      const model = (await get(explicit.url)).body.models[0];
      assert.equal(model.default_reasoning_level, 'low');
      assert.equal(model.default_service_tier, 'flex');
      assert.deepEqual(model.supported_reasoning_levels, []);
      assert.deepEqual(model.service_tiers, []);
    } finally {
      await explicit.stop();
    }
  });

  test('explicit empty or partial reasoning and tier overrides drop only invalid inherited defaults', async () => {
    const dir = tempRoot();
    const server = await boot(familyBase(dir), {
      inheritLowerFamilyTemplates: true,
      inheritBaseTiers: true,
      models: {
        // Partial levels keep the borrowed default only when it is still listed.
        'gpt-6.11-demo': {
          reasoningLevels: [{ effort: 'high', description: 'High kept' }],
          serviceTiers: [{ id: 'priority', name: 'Fast', description: 'Fast kept' }],
        },
      },
    });
    try {
      const model = (await get(server.url)).body.models[0];
      assert.deepEqual(model.supported_reasoning_levels, [{ effort: 'high', description: 'High kept' }]);
      assert.equal(model.default_reasoning_level, 'high');
      // Borrowed templates never copy default_service_tier, so none leaks in.
      assert.equal(Object.hasOwn(model, 'default_service_tier'), false);
    } finally {
      await server.stop();
    }
    const server2 = await boot(familyBase(tempRoot()), {
      inheritLowerFamilyTemplates: true,
      inheritBaseTiers: true,
      models: {
        'gpt-6.11-demo': {
          reasoningLevels: [{ effort: 'low', description: 'Replaced' }],
          serviceTiers: [{ id: 'flex', name: 'Flex', description: 'Replaced tiers' }],
          defaultServiceTier: 'flex',
        },
      },
    });
    try {
      const model = (await get(server2.url)).body.models[0];
      assert.deepEqual(model.supported_reasoning_levels, [{ effort: 'low', description: 'Replaced' }]);
      // Borrowed default "high" is not in explicit levels, so it is removed.
      assert.equal(Object.hasOwn(model, 'default_reasoning_level'), false);
      assert.equal(model.default_service_tier, 'flex');
      assert.deepEqual(model.service_tiers, [{ id: 'flex', name: 'Flex', description: 'Replaced tiers' }]);
    } finally {
      await server2.stop();
    }
  });

  test('explicit empty reasoning levels drop the borrowed default; explicit levels/default win', async () => {
    const dir = tempRoot();
    const server = await boot(familyBase(dir), {
      inheritLowerFamilyTemplates: true,
      inheritBaseTiers: true,
      models: {
        'gpt-6.11-demo': { reasoningLevels: [] },
      },
    });
    try {
      const model = (await get(server.url)).body.models[0];
      assert.deepEqual(model.supported_reasoning_levels, []);
      assert.equal(Object.hasOwn(model, 'default_reasoning_level'), false);
      // Borrowed speed is still present; explicit did not disable it.
      assert.deepEqual(model.service_tiers, [{ id: 'priority', name: 'Fast', description: '' }]);
    } finally {
      await server.stop();
    }
    const server2 = await boot(familyBase(tempRoot()), {
      inheritLowerFamilyTemplates: true,
      models: { 'gpt-6.11-demo': {
        reasoningLevels: [{ effort: 'low', description: 'Explicit low' }],
        defaultReasoningLevel: 'low',
      } },
    });
    try {
      const model = (await get(server2.url)).body.models[0];
      assert.deepEqual(model.supported_reasoning_levels, [{ effort: 'low', description: 'Explicit low' }]);
      assert.equal(model.default_reasoning_level, 'low');
    } finally {
      await server2.stop();
    }
  });

  test('borrowed levels stop native catalog gap-filling, still gap-filled when borrowing is off', async () => {
    const nativeGateway = await fixture((req, res) => {
      if (req.url.startsWith('/api/models')) {
        return json(res, { models: [{ slug: 'gpt-6.11-demo',
          supported_reasoning_levels: [{ effort: 'low', description: 'Native' }], default_reasoning_level: 'low' }] });
      }
      return json(res, { data: [{ id: 'gpt-6.11-demo' }] });
    });
    const dir = tempRoot();
    try {
      const route = (inheritLowerFamilyTemplates) => ({
        gatewayLabel: 'Alpha',
        upstream: `${nativeGateway.url}/v1/models`,
        nativeCatalog: { url: `${nativeGateway.url}/api/models?client_version=1.0.0` },
        inheritLowerFamilyTemplates,
      });
      const server = await startServer({
        listen: { host: '127.0.0.1', port: 0 },
        baseCatalog: familyBase(dir),
        routes: { '/alpha/v1/models': route(true) },
      });
      try {
        const model = (await get(server.url)).body.models[0];
        assert.deepEqual(model.supported_reasoning_levels.map((l) => l.effort), ['high', 'max']);
        assert.equal(model.default_reasoning_level, 'high');
      } finally {
        await server.stop();
      }
      const server2 = await startServer({
        listen: { host: '127.0.0.1', port: 0 },
        baseCatalog: familyBase(dir),
        routes: { '/alpha/v1/models': route(false) },
      });
      try {
        const model = (await get(server2.url)).body.models[0];
        assert.deepEqual(model.supported_reasoning_levels.map((l) => l.effort), ['low']);
        assert.equal(model.default_reasoning_level, 'low');
      } finally {
        await server2.stop();
      }
    } finally {
      await nativeGateway.close();
    }
  });

  test('inheritLowerFamilyTemplates validates as a boolean', async () => {
    const result = await runServerExpectingExit({
      listen: { host: '127.0.0.1', port: 0 },
      routes: { '/alpha/v1/models': {
        gatewayLabel: 'Alpha',
        upstream: 'https://alpha.example.invalid/v1/models',
        inheritLowerFamilyTemplates: 'yes',
      } },
    });
    assert.equal(result.code, 2);
    assert.match(result.output, /inheritLowerFamilyTemplates: expected a boolean/);
  });
});
