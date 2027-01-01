// Optional trusted local Codex CLI template refresh — offline, fake CLI only.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  cleanupRoots, fixture, get, json, makeServerInstall, runServerExpectingExit, startServer, tempRoot,
} from './helpers.mjs';
import {
  SUCCESS, fakeCli, outputCli, readCalls, sleep, template,
} from './generalization-helpers.mjs';

after(() => cleanupRoots());

describe('trusted local Codex bundled-template refresh', () => {
  let gateway;
  before(async () => {
    gateway = await fixture((req, res) => json(res, { data: SUCCESS.map((id) => ({ id })) }));
  });
  after(async () => { await gateway?.close(); });

  test('a Chinese label split inside a UTF-8 character survives CLI extraction', async () => {
    const json = JSON.stringify({ models: [template(SUCCESS[0], 321, { display_name: '思考' })] });
    const cli = fakeCli(tempRoot(), { body:
      'const bytes = Buffer.from(' + JSON.stringify(json) + ');' +
      'const cut = bytes.indexOf("思") + 1;' +
      'process.stdout.write(bytes.subarray(0, cut));' +
      'setTimeout(() => process.stdout.write(bytes.subarray(cut)), 40);' });
    const install = makeServerInstall({ codexClis: [cli.script] });
    const server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      codexRefresh: { enabled: true, cli: cli.script },
      routes: { '/alpha/v1/models': { gatewayLabel: 'Alpha', upstream: gateway.url + '/v1/models' } },
    }, { serverPath: install.server });
    try {
      assert.equal((await get(server.url)).body.models[0].display_name, '思考');
    } finally {
      await server.stop();
    }
  });

  test('refresh is off by default and requires no new config', async () => {
    const server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      routes: { '/alpha/v1/models': { gatewayLabel: 'Alpha', upstream: `${gateway.url}/v1/models` } },
    });
    try {
      const result = await get(server.url);
      assert.equal(result.status, 200);
      assert.deepEqual(result.body.models.map((m) => m.slug), SUCCESS);
    } finally {
      await server.stop();
    }
  });

  test('startup triggers extraction; refreshed exact template wins and gets a fixed minimal env', async () => {
    const dir = tempRoot();
    const log = join(dir, 'calls.log');
    const cli = fakeCli(dir, {
      body: outputCli(log, { models: [template('gpt-example-large', 123456),
        template('not-listed-by-gateway', 999)] }),
    });
    const basePath = join(dir, 'base.json');
    writeFileSync(basePath, JSON.stringify({ models: [template('gpt-example-large', 111)] }));
    const install = makeServerInstall({ codexClis: [cli.script] });
    const server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      baseCatalog: basePath,
      codexRefresh: { enabled: true, cli: cli.script, retryIntervalMs: 200 },
      routes: { '/alpha/v1/models': { gatewayLabel: 'Alpha', upstream: `${gateway.url}/v1/models` } },
    }, { serverPath: install.server });
    try {
      const result = await get(server.url);
      assert.equal(result.status, 200);
      // Only the gateway id is listed; templates never add models.
      assert.deepEqual(result.body.models.map((m) => m.slug), SUCCESS);
      assert.equal(result.body.models[0].context_window, 123456);
      const calls = readCalls(log);
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].args, ['debug', 'models', '--bundled']);
      // No credential-like variable reaches the child; PATH carries the node dir.
      for (const name of calls[0].env) {
        assert.equal(/KEY|TOKEN|SECRET|PASSWORD|AUTH|CREDENTIAL/i.test(name), false, name);
      }
      assert.equal(calls[0].env.includes('PATH'), true);
      // The runtime Node directory is on the child PATH so mise CLI shebangs resolve.
      assert.ok(calls[0].pathValue.split(':').includes(dirname(process.execPath)));
    } finally {
      await server.stop();
    }
  });

  test('an upgrade that first fails keeps the previous templates and retries the new install later', async () => {
    const dir = tempRoot();
    const log = join(dir, 'calls.log');
    const cli = fakeCli(dir, {
      body: outputCli(log, { models: [template('gpt-example-large', 111)] }).replace(/^#!.*\n/, ''),
    });
    const basePath = join(dir, 'base.json');
    writeFileSync(basePath, JSON.stringify({ models: [template('gpt-example-large', 50)] }));
    const install = makeServerInstall({ codexClis: [cli.script] });
    const server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      baseCatalog: basePath,
      codexRefresh: { enabled: true, cli: cli.script, retryIntervalMs: 150 },
      routes: { '/alpha/v1/models': { gatewayLabel: 'Alpha', upstream: `${gateway.url}/v1/models` } },
    }, { serverPath: install.server });
    try {
      const first = await get(server.url);
      assert.equal(first.body.models[0].context_window, 111);
      assert.equal(readCalls(log).length, 1);

      // Upgrade to B, whose first run fails.
      cli.setVersion('2.0.0');
      writeFileSync(cli.script, `#!/usr/bin/env node\n`
        + `require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), env: Object.keys(process.env).sort() }) + '\\n');\n`
        + 'process.exit(1);\n', { mode: 0o755 });
      const second = await get(server.url);
      assert.equal(second.status, 200);
      // Previous good templates are kept on failure.
      assert.equal(second.body.models[0].context_window, 111);
      // B was attempted once...
      assert.equal(readCalls(log).length, 2);

      // ...and is retried after the backoff even though old templates exist.
      await sleep(260);
      const third = await get(server.url);
      assert.equal(third.body.models[0].context_window, 111);
      assert.equal(readCalls(log).length, 3);

      // Fix B: the same version now succeeds and replaces the templates.
      writeFileSync(cli.script, outputCli(log, { models: [template('gpt-example-large', 222)] }), { mode: 0o755 });
      await sleep(260);
      const fourth = await get(server.url);
      assert.equal(fourth.body.models[0].context_window, 222);
    } finally {
      await server.stop();
    }
  });

  test('concurrent catalog requests share a single extraction', async () => {
    const dir = tempRoot();
    const log = join(dir, 'calls.log');
    const payload = JSON.stringify({ models: [template('gpt-example-large', 333)] });
    const cli = fakeCli(dir, {
      body: `const fs = require('node:fs');\n`
        + `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2) }) + '\\n');\n`
        + `setTimeout(() => { process.stdout.write(${JSON.stringify(payload)}); }, 300);\n`,
    });
    const install = makeServerInstall({ codexClis: [cli.script] });
    const server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      limits: { totalBudgetMs: 2500 },
      codexRefresh: { enabled: true, cli: cli.script },
      routes: { '/alpha/v1/models': { gatewayLabel: 'Alpha', upstream: `${gateway.url}/v1/models` } },
    }, { serverPath: install.server });
    try {
      const [a, b, c] = await Promise.all([get(server.url), get(server.url), get(server.url)]);
      for (const result of [a, b, c]) {
        assert.equal(result.status, 200);
        assert.equal(result.body.models[0].context_window, 333);
      }
      assert.equal(readCalls(log).length, 1);
    } finally {
      await server.stop();
    }
  });

  test('refresh timeout and invalid output degrade to static baseCatalog without error fields', async () => {
    for (const [label, body] of [
      ['timeout', `setTimeout(() => { process.stdout.write('{"models":[]}'); }, 3000);`],
      ['invalid json', `process.stdout.write('not-json');`],
      ['invalid shape', `process.stdout.write('{"models":[{"slug":"bad id"}]}');`],
      ['nonzero exit', `process.stdout.write('{"models":[]}'); process.exit(1);`],
    ]) {
      const dir = tempRoot();
      const cli = fakeCli(dir, { body });
      const basePath = join(dir, 'base.json');
      writeFileSync(basePath, JSON.stringify({ models: [template('gpt-example-large', 44)] }));
      const install = makeServerInstall({ codexClis: [cli.script] });
      const server = await startServer({
        listen: { host: '127.0.0.1', port: 0 },
        limits: { totalBudgetMs: 800 },
        baseCatalog: basePath,
        codexRefresh: { enabled: true, cli: cli.script, timeoutMs: 150, retryIntervalMs: 50 },
        routes: { '/alpha/v1/models': { gatewayLabel: 'Alpha', upstream: `${gateway.url}/v1/models` } },
      }, { serverPath: install.server });
      try {
        const started = Date.now();
        const result = await get(server.url);
        const elapsed = Date.now() - started;
        assert.equal(result.status, 200, label);
        assert.equal(result.body.models[0].context_window, 44, label);
        assert.equal(result.body.models[0].slug, 'gpt-example-large', label);
        assert.ok(elapsed < 1500, `${label} must stay within the request budget (took ${elapsed}ms)`);
      } finally {
        await server.stop();
      }
    }
  });

  test('an output larger than the configured bound is rejected and previous templates kept', async () => {
    const dir = tempRoot();
    const cli = fakeCli(dir, {
      body: `process.stdout.write(JSON.stringify({ models: [{ slug: 'gpt-example-large', pad: 'x'.repeat(5000) }] }));`,
    });
    const basePath = join(dir, 'base.json');
    writeFileSync(basePath, JSON.stringify({ models: [template('gpt-example-large', 77)] }));
    const install = makeServerInstall({ codexClis: [cli.script] });
    const server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      baseCatalog: basePath,
      codexRefresh: { enabled: true, cli: cli.script, maxBytes: 1000, retryIntervalMs: 50 },
      routes: { '/alpha/v1/models': { gatewayLabel: 'Alpha', upstream: `${gateway.url}/v1/models` } },
    }, { serverPath: install.server });
    try {
      const result = await get(server.url);
      assert.equal(result.status, 200);
      assert.equal(result.body.models[0].context_window, 77);
    } finally {
      await server.stop();
    }
  });

  test('a CLI change during an in-flight extraction discards the stale result and re-extracts', async () => {
    const dir = tempRoot();
    const aBody = `const fs = require('node:fs');\n`
      + `fs.appendFileSync(${JSON.stringify(join(dir, 'log'))}, 'A\\n');\n`
      + `setTimeout(() => { process.stdout.write(${JSON.stringify(JSON.stringify({ models: [template('gpt-example-large', 101)] }))}); }, 350);\n`;
    const cli = fakeCli(dir, { body: aBody, version: '1.0.0' });
    const install = makeServerInstall({ codexClis: [cli.script] });
    const server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      limits: { totalBudgetMs: 150 },
      codexRefresh: { enabled: true, cli: cli.script, retryIntervalMs: 50 },
      routes: { '/alpha/v1/models': { gatewayLabel: 'Alpha', upstream: `${gateway.url}/v1/models` } },
    }, { serverPath: install.server });
    try {
      // Request starts the slow extraction for A but returns within its budget.
      const first = await get(server.url);
      assert.equal(first.status, 200);
      assert.equal(first.body.models[0].context_window, undefined);
      // Upgrade while A is still running; next request marks A stale.
      cli.setVersion('2.0.0');
      writeFileSync(cli.script, outputCli(join(dir, 'log'), { models: [template('gpt-example-large', 202)] }),
        { mode: 0o755 });
      await get(server.url);
      // Wait for A to finish, be discarded, and B to complete.
      let sawB = false;
      for (let i = 0; i < 40; i += 1) {
        await sleep(50);
        const current = await get(server.url);
        if (current.body.models[0].context_window === 202) { sawB = true; break; }
      }
      assert.equal(sawB, true);
      assert.equal(readFileSync(join(dir, 'log'), 'utf8').includes('A'), true);
    } finally {
      await server.stop();
    }
  });

  test('refresh config validation uses deployment-policy.mjs and rejects unlisted timeout/resource values', async () => {
    const base = { listen: { host: '127.0.0.1', port: 0 } };
    const routes = { '/alpha/v1/models': { gatewayLabel: 'Alpha', upstream: 'https://alpha.example.invalid/v1/models' } };
    const trusted = '/opt/trusted-fake-codex/bin/codex';
    const emptyPolicy = makeServerInstall({ codexClis: [] });
    const matchingPolicy = makeServerInstall({ codexClis: [trusted] });
    for (const [label, patch, pattern, serverPath] of [
      ['unknown field', { enabled: true, cli: trusted, extra: true }, /codexRefresh\.extra: unknown field/, matchingPolicy],
      ['relative cli', { enabled: true, cli: 'bin/codex' }, /absolute path/, matchingPolicy],
      ['empty policy', { enabled: true, cli: trusted }, /deployment-policy\.mjs has no trusted Codex CLI entries/, emptyPolicy],
      ['unlisted cli', { enabled: true, cli: '/bin/other-codex' }, /must exactly match an entry in deployment-policy\.mjs/, matchingPolicy],
      ['unlisted timeout', { enabled: true, cli: trusted, timeoutMs: 0 }, /must be one of 150, 3000/, matchingPolicy],
      ['arbitrary timeout', { enabled: true, cli: trusted, timeoutMs: 1000 }, /must be one of 150, 3000/, matchingPolicy],
      ['too small maxBytes', { enabled: true, cli: trusted, maxBytes: 10 }, /maxBytes: expected an integer between/, matchingPolicy],
      ['too large maxBytes', { enabled: true, cli: trusted, maxBytes: 9 * 1024 * 1024 }, /maxBytes: expected an integer between/, matchingPolicy],
      ['too small retry', { enabled: true, cli: trusted, retryIntervalMs: 1 }, /retryIntervalMs: expected an integer between/, matchingPolicy],
      ['too large retry', { enabled: true, cli: trusted, retryIntervalMs: 1e12 }, /retryIntervalMs: expected an integer between/, matchingPolicy],
      ['bad enabled', { enabled: 'yes', cli: trusted }, /enabled: expected a boolean/, matchingPolicy],
    ]) {
      const result = await runServerExpectingExit({ ...base, routes, codexRefresh: patch }, 3000,
        { serverPath: serverPath.server });
      assert.equal(result.code, 2, label);
      assert.match(result.output, pattern, label);
    }
  });

  test('refresh spawns only the static-policy CLI, never the config value', async () => {
    const dir = tempRoot();
    const trustedLog = join(dir, 'trusted.log');
    const otherLog = join(dir, 'other.log');
    const trustedCli = fakeCli(dir, { name: 'trusted', body: outputCli(trustedLog, {
      models: [template('gpt-example-large', 654)],
    }) });
    const untrustedCli = fakeCli(dir, { name: 'untrusted', body: outputCli(otherLog, {
      models: [template('gpt-example-large', 999)],
    }) });
    const install = makeServerInstall({ codexClis: ['/opt/first-trusted-codex', trustedCli.script] });
    // Config names an untrusted CLI while a trust env points at a trusted one:
    // neither can override the static policy, startup refuses and spawns nothing.
    const mismatch = await runServerExpectingExit({
      listen: { host: '127.0.0.1', port: 0 },
      codexRefresh: { enabled: true, cli: untrustedCli.script },
      routes: { '/alpha/v1/models': { gatewayLabel: 'Alpha', upstream: `${gateway.url}/v1/models` } },
    }, 3000, { serverPath: install.server });
    assert.equal(mismatch.code, 2);
    assert.match(mismatch.output, /deployment-policy\.mjs/);
    assert.equal(readCalls(trustedLog).length, 0);
    assert.equal(readCalls(otherLog).length, 0);
    // Exact match with the second whitelist entry works and spawns that entry only.
    const server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      codexRefresh: { enabled: true, cli: trustedCli.script, timeoutMs: 150 },
      routes: { '/alpha/v1/models': { gatewayLabel: 'Alpha', upstream: `${gateway.url}/v1/models` } },
    }, { serverPath: install.server });
    try {
      const result = await get(server.url);
      assert.equal(result.status, 200);
      assert.equal(result.body.models[0].context_window, 654);
      assert.equal(readCalls(trustedLog).length, 1);
      assert.equal(readCalls(otherLog).length, 0);
    } finally {
      await server.stop();
    }
  });

  test('codexRefresh is opt-in only: missing or false enabled never spawns the CLI', async () => {
    const dir = tempRoot();
    const log = join(dir, 'calls.log');
    const cli = fakeCli(dir, {
      body: outputCli(log, { models: [template('gpt-example-large', 999)] }),
    });
    const basePath = join(dir, 'base.json');
    writeFileSync(basePath, JSON.stringify({ models: [template('gpt-example-large', 11)] }));
    const install = makeServerInstall({ codexClis: [cli.script] });
    for (const codexRefresh of [{ cli: cli.script }, { enabled: false, cli: cli.script }]) {
      const server = await startServer({
        listen: { host: '127.0.0.1', port: 0 },
        baseCatalog: basePath,
        codexRefresh,
        routes: { '/alpha/v1/models': { gatewayLabel: 'Alpha', upstream: `${gateway.url}/v1/models` } },
      }, { serverPath: install.server });
      try {
        const result = await get(server.url);
        assert.equal(result.status, 200);
        assert.equal(result.body.models[0].context_window, 11);
        assert.equal(readCalls(log).length, 0);
      } finally {
        await server.stop();
      }
    }
  });

  test('refresh rejects an invalid batch without replacing either visible template', async (t) => {
    const pair = await fixture((req, res) => json(res, { data: [
      { id: 'gpt-example-large' }, { id: 'gpt-companion-valid' },
    ] }));
    t.after(() => pair.close());
    const dir = tempRoot();
    const log = join(dir, 'calls.log');
    const goodA = {
      slug: 'gpt-example-large', display_name: 'Good A',
      supported_reasoning_levels: [{ effort: 'low', description: null }, { effort: 'high' }],
      default_reasoning_level: 'low',
      service_tiers: [{ id: 'priority', name: 'Fast', description: null }],
      additional_speed_tiers: null,
      default_service_tier: null,
      context_window: 444,
    };
    const cli = fakeCli(dir, { body: outputCli(log, { models: [goodA, template('gpt-companion-valid', 123)] }) });
    const basePath = join(dir, 'base.json');
    writeFileSync(basePath, JSON.stringify({ models: [template('gpt-example-large', 44)] }));
    const install = makeServerInstall({ codexClis: [cli.script] });
    const server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      baseCatalog: basePath,
      codexRefresh: { enabled: true, cli: cli.script, retryIntervalMs: 30 },
      routes: { '/alpha/v1/models': { gatewayLabel: 'Alpha', upstream: `${pair.url}/v1/models`,
        inheritBaseTiers: true } },
    }, { serverPath: install.server });
    try {
      // Nullable descriptions are normalized, not rejected.
      const result = await get(server.url);
      assert.equal(result.status, 200);
      const model = result.body.models.find((m) => m.slug === 'gpt-example-large');
      assert.equal(model.display_name, 'Good A');
      assert.equal(model.context_window, 444);
      assert.deepEqual(model.supported_reasoning_levels.map((l) => l.description), ['', '']);
      assert.equal(model.service_tiers[0].description, '');
      assert.equal(Object.hasOwn(model, 'additional_speed_tiers'), false);
      assert.equal(Object.hasOwn(model, 'default_service_tier'), false);

      // Every invalid batch (including one bad row next to a valid one) is
      // rejected as a whole; the previous Good A template stays in place.
      let badIndex = 0;
      for (const bad of [
        { ...goodA, context_window: 'invalid' },
        { ...goodA, supported_reasoning_levels: [{ effort: 'unsupported' }], default_reasoning_level: null },
        { ...goodA, default_reasoning_level: 'max' },
        { ...goodA, supported_reasoning_levels: [{ effort: 'low' }, { effort: 'low' }] },
        { slug: 'gpt-example-large', display_name: 5, context_window: 555 },
        { slug: 'gpt-example-large', display_name: null, context_window: 555 },
        { slug: 'gpt-example-large', display_name: '', context_window: 555 },
        { slug: 'gpt-example-large', display_name: 'Bad',
          supported_reasoning_levels: [{ effort: '', description: 'Empty effort' }], context_window: 555 },
        { slug: 'gpt-example-large', display_name: 'Bad',
          supported_reasoning_levels: [{ effort: '   ', description: 'Blank effort' }], context_window: 555 },
        { slug: 'gpt-example-large', display_name: 'Bad',
          supported_reasoning_levels: [{ effort: 'low', description: 7 }], context_window: 555 },
        { slug: 'gpt-example-large', display_name: 'Bad', service_tiers: 'priority', context_window: 555 },
        { slug: 'gpt-example-large', display_name: 'Bad', service_tiers: [{ id: 1, name: 'Fast' }], context_window: 555 },
        { slug: 'gpt-example-large', display_name: 'Bad', service_tiers: [{ id: '', name: 'Fast' }], context_window: 555 },
        { slug: 'gpt-example-large', display_name: 'Bad',
          service_tiers: [{ id: 'fast', name: 'Fast', description: 5 }], context_window: 555 },
        { slug: 'gpt-example-large', display_name: 'Bad', additional_speed_tiers: [1], context_window: 555 },
        { slug: 'gpt-example-large', display_name: 'Bad', default_service_tier: true, context_window: 555 },
      ]) {
        // Whole-batch rejection: a valid companion row must not leak through.
        writeFileSync(cli.script, outputCli(log, { models: [
          template('gpt-companion-valid', 321), bad,
        ] }), { mode: 0o755 });
        badIndex += 1;
        cli.setVersion(`2.0.${badIndex}`);
        const recent = await get(server.url);
        assert.equal(recent.status, 200);
        const kept = recent.body.models.find((m) => m.slug === 'gpt-example-large');
        assert.equal(kept.display_name, 'Good A', JSON.stringify(bad));
        assert.equal(kept.context_window, 444, JSON.stringify(bad));
        assert.equal(Object.hasOwn(kept, 'default_service_tier'), false, JSON.stringify(bad));
        const companion = recent.body.models.find((m) => m.slug === 'gpt-companion-valid');
        assert.equal(companion.context_window, 123, JSON.stringify(bad));
      }
    } finally {
      await server.stop();
    }
  });

});
