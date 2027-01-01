// Per-route speed-tier filtering — offline, synthetic only.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cleanupRoots, fixture, get, json, runServerExpectingExit, startServer, tempRoot,
} from './helpers.mjs';
import { template } from './generalization-helpers.mjs';

after(() => cleanupRoots());

describe('per-route speed tier filtering', () => {
  let gateway;
  before(async () => {
    gateway = await fixture((req, res) => json(res, { data: [{ id: 'gpt-6.2-sol' }] }));
  });
  after(async () => { await gateway?.close(); });

  function baseWithTiers(dir) {
    const path = join(dir, 'base.json');
    writeFileSync(path, JSON.stringify({ models: [template('gpt-6.2-sol', 100, {
      service_tiers: [
        { id: 'priority', name: 'Fast', description: 'Faster' },
        { id: 'flex', name: 'Flex', description: 'Flexible' },
        { id: 'ultrafast', name: 'Ultrafast', description: 'Fastest' },
      ],
      additional_speed_tiers: ['Fast', 'Ultrafast'],
      default_service_tier: 'priority',
    })] }));
    return path;
  }

  function boot(basePath, routePatch) {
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

  test('a route with the filter keeps only allowed template tiers and drops default speed', async () => {
    const dir = tempRoot();
    const server = await boot(baseWithTiers(dir), {
      inheritBaseTiers: true,
      speedTierFilter: {
        allowServiceTierIds: ['fast', 'priority'],
        allowServiceTierNames: ['Fast'],
        allowAdditionalSpeedTiers: ['Fast'],
        dropDefaultServiceTier: true,
      },
    });
    try {
      const model = (await get(server.url)).body.models[0];
      assert.deepEqual(model.service_tiers, [{ id: 'priority', name: 'Fast', description: 'Faster' }]);
      assert.deepEqual(model.additional_speed_tiers, ['Fast']);
      assert.equal(Object.hasOwn(model, 'default_service_tier'), false);
    } finally {
      await server.stop();
    }
  });

  test('no filter preserves the existing template tiers and default speed', async () => {
    const dir = tempRoot();
    const server = await boot(baseWithTiers(dir), { inheritBaseTiers: true });
    try {
      const model = (await get(server.url)).body.models[0];
      assert.deepEqual(model.service_tiers.map((t) => t.id), ['priority', 'flex', 'ultrafast']);
      assert.deepEqual(model.additional_speed_tiers, ['Fast', 'Ultrafast']);
      assert.equal(model.default_service_tier, 'priority');
    } finally {
      await server.stop();
    }
  });

  test('a default whose tier is filtered out is dropped even without dropDefaultServiceTier', async () => {
    const dir = tempRoot();
    const server = await boot(baseWithTiers(dir), {
      inheritBaseTiers: true,
      speedTierFilter: { allowServiceTierIds: ['flex'] },
    });
    try {
      const model = (await get(server.url)).body.models[0];
      assert.deepEqual(model.service_tiers.map((t) => t.id), ['flex']);
      assert.equal(Object.hasOwn(model, 'default_service_tier'), false);
    } finally {
      await server.stop();
    }
  });

  test('explicit per-model declarations win over the route filter', async () => {
    const dir = tempRoot();
    const server = await boot(baseWithTiers(dir), {
      inheritBaseTiers: true,
      speedTierFilter: {
        allowServiceTierIds: ['fast'],
        allowServiceTierNames: ['Fast'],
        allowAdditionalSpeedTiers: ['Fast'],
        dropDefaultServiceTier: true,
      },
      models: { 'gpt-6.2-sol': {
        serviceTiers: [{ id: 'ultrafast', name: 'Ultrafast', description: 'Manual exception' }],
        additionalSpeedTiers: ['Ultrafast'],
        defaultServiceTier: 'ultrafast',
      } },
    });
    try {
      const model = (await get(server.url)).body.models[0];
      assert.deepEqual(model.service_tiers,
        [{ id: 'ultrafast', name: 'Ultrafast', description: 'Manual exception' }]);
      assert.deepEqual(model.additional_speed_tiers, ['Ultrafast']);
      assert.equal(model.default_service_tier, 'ultrafast');
    } finally {
      await server.stop();
    }
  });

  test('explicit tier or additional-speed overrides drop invalid inherited default speed tiers', async () => {
    const dir = tempRoot();
    const server = await boot(baseWithTiers(dir), {
      inheritBaseTiers: true,
      models: {
        'gpt-6.2-sol': {
          serviceTiers: [{ id: 'flex', name: 'Flex', description: 'Only flex' }],
          additionalSpeedTiers: ['Ultrafast'],
        },
      },
    });
    try {
      const model = (await get(server.url)).body.models[0];
      assert.deepEqual(model.service_tiers, [{ id: 'flex', name: 'Flex', description: 'Only flex' }]);
      assert.deepEqual(model.additional_speed_tiers, ['Ultrafast']);
      // Inherited default_service_tier was priority, which is no longer listed.
      assert.equal(Object.hasOwn(model, 'default_service_tier'), false);
    } finally {
      await server.stop();
    }
    // Explicit empty serviceTiers removes inherited tiers and their default.
    const server2 = await boot(baseWithTiers(tempRoot()), {
      inheritBaseTiers: true,
      models: { 'gpt-6.2-sol': { serviceTiers: [] } },
    });
    try {
      const model = (await get(server2.url)).body.models[0];
      assert.deepEqual(model.service_tiers, []);
      assert.equal(Object.hasOwn(model, 'default_service_tier'), false);
    } finally {
      await server2.stop();
    }
  });

  test('route speed policies are independent and one route cannot infer another route tiers', async () => {
    const dir = tempRoot();
    const basePath = baseWithTiers(dir);
    const server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      baseCatalog: basePath,
      routes: {
        '/keep/v1/models': {
          gatewayLabel: 'Keep',
          upstream: `${gateway.url}/v1/models`,
          inheritBaseTiers: true,
        },
        '/fast/v1/models': {
          gatewayLabel: 'Fast',
          upstream: `${gateway.url}/v1/models`,
          inheritBaseTiers: true,
          speedTierFilter: {
            allowServiceTierIds: ['fast', 'priority'],
            allowServiceTierNames: ['Fast'],
            allowAdditionalSpeedTiers: ['Fast'],
            dropDefaultServiceTier: true,
          },
        },
      },
    });
    try {
      const keep = (await get(server.url, { path: '/keep/v1/models' })).body.models[0];
      const fast = (await get(server.url, { path: '/fast/v1/models' })).body.models[0];
      assert.deepEqual(keep.service_tiers.map((t) => t.id), ['priority', 'flex', 'ultrafast']);
      assert.deepEqual(keep.additional_speed_tiers, ['Fast', 'Ultrafast']);
      assert.equal(keep.default_service_tier, 'priority');
      assert.deepEqual(fast.service_tiers.map((t) => t.id), ['priority']);
      assert.deepEqual(fast.additional_speed_tiers, ['Fast']);
      assert.equal(Object.hasOwn(fast, 'default_service_tier'), false);
    } finally {
      await server.stop();
    }
  });

  test('speedTierFilter validation rejects unknown fields and non-string lists', async () => {
    const base = {
      listen: { host: '127.0.0.1', port: 0 },
      routes: { '/alpha/v1/models': {
        gatewayLabel: 'Alpha',
        upstream: 'https://alpha.example.invalid/v1/models',
      } },
    };
    for (const [label, filter, pattern] of [
      ['unknown field', { allowServiceTierIds: [], nope: true }, /speedTierFilter\.nope: unknown field/],
      ['non-string list', { allowServiceTierIds: [1] }, /allowServiceTierIds: expected an array of strings/],
      ['bad additional list', { allowAdditionalSpeedTiers: 'Fast' }, /allowAdditionalSpeedTiers/],
      ['bad drop flag', { dropDefaultServiceTier: 'yes' }, /dropDefaultServiceTier: expected a boolean/],
    ]) {
      const config = structuredClone(base);
      config.routes['/alpha/v1/models'].speedTierFilter = filter;
      const result = await runServerExpectingExit(config);
      assert.equal(result.code, 2, label);
      assert.match(result.output, pattern, label);
    }
  });
});
