// Optional per-route model filter — offline, synthetic loopback fixtures.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { cleanupRoots, fixture, get, json, startServer } from './helpers.mjs';

after(() => cleanupRoots());

describe('optional per-route model filter', () => {
  let gateway;
  let filterServer;

  before(async () => {
    gateway = await fixture((req, res) => {
      if (req.url.split('?')[0] === '/v1/all') {
        return json(res, { data: [
          { id: 'claude-opus-4-1' },
          { id: 'gpt-example-large' },
          { id: 'text-embedding-3-small' },
          { id: 'vendor/claude-sonnet' },
          { id: 'gpt-example-mini' },
          { id: 'embedding-model' },
          { id: 'claudeish' },
        ] });
      }
      if (req.url.split('?')[0] === '/v1/claude-only') {
        return json(res, { data: [
          { id: 'claude-opus-4-1' },
          { id: 'text-embedding-3-small' },
        ] });
      }
      if (req.url.split('?')[0] === '/v1/empty') {
        return json(res, { data: [] });
      }
      return json(res, { data: [{ id: 'gpt-example-large' }] });
    });
  });

  after(async () => { await gateway?.close(); });

  async function boot(routes, limits = {}) {
    return startServer({
      listen: { host: '127.0.0.1', port: 0 },
      ...(Object.keys(limits).length ? { limits } : {}),
      routes,
    });
  }

  test('filter is off by default: Claude and embedding ids remain visible', async () => {
    filterServer = await boot({ '/alpha/v1/models': {
      gatewayLabel: 'Alpha', upstream: `${gateway.url}/v1/all`,
    } });
    try {
      const result = await get(filterServer.url);
      assert.equal(result.status, 200);
      assert.deepEqual(result.body.models.map((m) => m.slug), [
        'claude-opus-4-1', 'gpt-example-large', 'text-embedding-3-small',
        'vendor/claude-sonnet', 'gpt-example-mini', 'embedding-model', 'claudeish',
      ]);
    } finally {
      await filterServer.stop();
    }
  });

  test('excludeClaude and excludeEmbedding drop matching ids but keep order and quota', async () => {
    filterServer = await boot({
      '/alpha/v1/models': {
        gatewayLabel: 'Alpha',
        upstream: `${gateway.url}/v1/all`,
        modelFilter: { excludeClaude: true, excludeEmbedding: true },
      },
    }, { maxModels: 3 });
    try {
      const result = await get(filterServer.url);
      assert.equal(result.status, 200);
      // Excluded rows are filtered before the cap: three visible rows remain.
      assert.deepEqual(result.body.models.map((m) => m.slug),
        ['gpt-example-large', 'gpt-example-mini', 'claudeish']);
    } finally {
      await filterServer.stop();
    }
  });

  test('only excludeEmbedding keeps Claude rows', async () => {
    filterServer = await boot({ '/alpha/v1/models': {
      gatewayLabel: 'Alpha',
      upstream: `${gateway.url}/v1/all`,
      modelFilter: { excludeEmbedding: true },
    } });
    try {
      const result = await get(filterServer.url);
      assert.equal(result.status, 200);
      assert.deepEqual(result.body.models.map((m) => m.slug), [
        'claude-opus-4-1', 'gpt-example-large', 'vendor/claude-sonnet',
        'gpt-example-mini', 'claudeish',
      ]);
    } finally {
      await filterServer.stop();
    }
  });

  test('all-excluded primary fails closed with 502 upstream_no_codex_models', async () => {
    filterServer = await boot({ '/alpha/v1/models': {
      gatewayLabel: 'Alpha',
      upstream: `${gateway.url}/v1/claude-only`,
      modelFilter: { excludeClaude: true, excludeEmbedding: true },
    } });
    try {
      const result = await get(filterServer.url);
      assert.equal(result.status, 502);
      assert.deepEqual(result.body, { error: 'upstream_no_codex_models' });
    } finally {
      await filterServer.stop();
    }
  });

  test('an explicitly empty filter preserves the previous 200 empty catalog', async () => {
    filterServer = await boot({ '/alpha/v1/models': {
      gatewayLabel: 'Alpha',
      upstream: `${gateway.url}/v1/empty`,
      modelFilter: { excludeClaude: false, excludeEmbedding: false },
    } });
    try {
      const result = await get(filterServer.url);
      assert.equal(result.status, 200);
      assert.deepEqual(result.body.models, []);
    } finally {
      await filterServer.stop();
    }
  });

  test('the Beta example actually adds its permitted model after filtering', async () => {
    const { readFileSync } = await import('node:fs');
    const sample = JSON.parse(readFileSync(new URL('../catalog.example.json', import.meta.url), 'utf8'));
    const beta = sample.routes['/beta/v1/models'];
    const route = {
      gatewayLabel: beta.gatewayLabel,
      upstream: gateway.url + '/v1/primary',
      modelFilter: beta.modelFilter,
      supplement: { ...beta.supplement, url: gateway.url + '/v1/all?api_type=openai' },
    };
    const server = await boot({ '/alpha/v1/models': route });
    try {
      const result = await get(server.url);
      assert.equal(result.status, 200);
      assert.deepEqual(result.body.models.map((m) => m.slug), ['gpt-example-large', 'gpt-example-mini']);
      assert.equal(result.body.models[1].description, beta.supplement.modelDescriptions['gpt-example-mini']);
    } finally {
      await server.stop();
    }
  });

  test('filter also applies to supplement-only ids', async () => {
    filterServer = await boot({ '/alpha/v1/models': {
      gatewayLabel: 'Alpha',
      upstream: `${gateway.url}/v1/primary`,
      modelFilter: { excludeClaude: true, excludeEmbedding: true },
      supplement: {
        url: `${gateway.url}/v1/all?api_type=openai`,
        allowIds: ['claude-opus-4-1', 'text-embedding-3-small', 'claudeish'],
      },
    } });
    try {
      const result = await get(filterServer.url);
      assert.equal(result.status, 200);
      assert.deepEqual(result.body.models.map((m) => m.slug), ['gpt-example-large', 'claudeish']);
    } finally {
      await filterServer.stop();
    }
  });
});
