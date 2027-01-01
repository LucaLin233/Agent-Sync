// Config validation for nativeCatalog and modelFilter — offline, synthetic.
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { cleanupRoots, runServerExpectingExit } from './helpers.mjs';

after(() => cleanupRoots());

describe('native catalog config validation', () => {
  const base = { listen: { host: '127.0.0.1', port: 0 } };
  const route = (extra = {}) => ({
    gatewayLabel: 'Alpha',
    upstream: 'https://alpha.example.invalid/v1/models',
    ...extra,
  });
  const refuse = async (config, pattern) => {
    const { runServerExpectingExit } = await import('./helpers.mjs');
    const result = await runServerExpectingExit({ ...base, ...config });
    assert.equal(result.code, 2, result.output);
    assert.match(result.output, pattern);
  };

  test('nativeCatalog.url must share the primary origin', () =>
    refuse({ routes: { '/alpha/v1/models': route({
      nativeCatalog: { url: 'https://other.example.invalid/api/models?client_version=0.180.0' },
    }) } }, /must share the origin/));

  test('nativeCatalog.url must carry exactly one fixed client_version and no other query', async () => {
    await refuse({ routes: { '/alpha/v1/models': route({
      nativeCatalog: { url: 'https://alpha.example.invalid/api/models' },
    }) } }, /client_version/);
    await refuse({ routes: { '/alpha/v1/models': route({
      nativeCatalog: { url: 'https://alpha.example.invalid/api/models?client_version=0.180.0&api_type=x' },
    }) } }, /only the fixed client_version query/);
    await refuse({ routes: { '/alpha/v1/models': route({
      nativeCatalog: { url: 'https://alpha.example.invalid/api/models?client_version=0.180.0&client_version=0.180.0' },
    }) } }, /exactly one client_version value/);
    await refuse({ routes: { '/alpha/v1/models': route({
      nativeCatalog: { url: 'https://alpha.example.invalid/api/models?client_version=bad%2Fslash' },
    }) } }, /exactly one client_version value/);
  });

  test('nativeCatalog.query, unknown fields, userinfo and fragments are refused', async () => {
    await refuse({ routes: { '/alpha/v1/models': route({
      nativeCatalog: { url: 'https://alpha.example.invalid/api/models?client_version=0.180.0', query: 'x=1' },
    }) } }, /nativeCatalog\.query/);
    await refuse({ routes: { '/alpha/v1/models': route({
      nativeCatalog: { url: 'https://alpha.example.invalid/api/models?client_version=0.180.0', headers: {} },
    }) } }, /nativeCatalog\.headers: unknown field/);
    await refuse({ routes: { '/alpha/v1/models': route({
      nativeCatalog: { url: 'https://user:secret@alpha.example.invalid/api/models?client_version=0.180.0' },
    }) } }, /userinfo/);
    await refuse({ routes: { '/alpha/v1/models': route({
      nativeCatalog: { url: 'https://alpha.example.invalid/api/models?client_version=0.180.0#frag' },
    }) } }, /fragments/);
    await refuse({ routes: { '/alpha/v1/models': route({
      nativeCatalog: { url: 'http://alpha.example.invalid/api/models?client_version=0.180.0' },
    }) } }, /only https/);
  });

  test('modelFilter is optional and rejects unknown or non-boolean values', async () => {
    await refuse({ routes: { '/alpha/v1/models': route({
      modelFilter: { excludeClaude: 'yes' },
    }) } }, /excludeClaude: expected a boolean/);
    await refuse({ routes: { '/alpha/v1/models': route({
      modelFilter: { excludeEmbedding: 1 },
    }) } }, /excludeEmbedding: expected a boolean/);
    await refuse({ routes: { '/alpha/v1/models': route({
      modelFilter: { exclude_all: true },
    }) } }, /modelFilter\.exclude_all: unknown field/);
  });
});
