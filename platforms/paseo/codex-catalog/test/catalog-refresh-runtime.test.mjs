// Optional Codex CLI refresh runtime: POSIX process-group cleanup and request
// budget isolation — offline, fake CLI only.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cleanupRoots, fixture, get, json, makeServerInstall, startServer, tempRoot,
} from './helpers.mjs';
import {
  SUCCESS, fakeCli, outputCli, readCalls, sleep, template,
} from './generalization-helpers.mjs';

after(() => cleanupRoots());

describe('trusted local Codex template refresh runtime', () => {
  let gateway;
  before(async () => {
    gateway = await fixture((req, res) => json(res, { data: SUCCESS.map((id) => ({ id })) }));
  });
  after(async () => { await gateway?.close(); });

  test('POSIX process-group cleanup kills a wrapper CLI and helper children on timeout and oversize', async () => {
    const dir = tempRoot();
    const setupWrapper = (name, trigger) => {
      const pidFile = join(dir, `${name}.pid`);
      const script = join(dir, name);
      const body = `#!/usr/bin/env node\n`
        + `const { spawn } = require('node:child_process');\n`
        + `const fs = require('node:fs');\n`
        + `const helper = spawn(process.execPath, ['-e', ${JSON.stringify('setTimeout(() => {}, 60000)')}], { stdio: 'ignore' });\n`
        + `fs.writeFileSync(${JSON.stringify(pidFile)}, String(helper.pid));\n`
        + `${trigger}`;
      writeFileSync(script, body, { mode: 0o755 });
      return { script, pidFile };
    };
    const alive = (pid) => {
      try { process.kill(pid, 0); return true; } catch { return false; }
    };
    for (const [name, trigger, codexRefresh] of [
      ['timeout_cli', `setInterval(() => {}, 1000);\n`, { timeoutMs: 150 }],
      ['oversize_cli', `process.stdout.write('x'.repeat(5000)); setInterval(() => {}, 1000);\n`, { maxBytes: 500 }],
    ]) {
      const { script, pidFile } = setupWrapper(name, trigger);
      const install = makeServerInstall({ codexClis: [script] });
      const server = await startServer({
        listen: { host: '127.0.0.1', port: 0 },
        limits: { totalBudgetMs: 2000 },
        codexRefresh: { enabled: true, cli: script, retryIntervalMs: 60, ...codexRefresh },
        routes: { '/alpha/v1/models': { gatewayLabel: 'Alpha', upstream: `${gateway.url}/v1/models` } },
      }, { serverPath: install.server });
      try {
        const result = await get(server.url);
        assert.equal(result.status, 200, name);
        assert.equal(result.body.models[0].context_window, undefined, name);
        const pid = Number(readFileSync(pidFile, 'utf8'));
        assert.ok(Number.isInteger(pid) && pid > 0, `${name} helper pid`);
        let dead = false;
        for (let i = 0; i < 40; i += 1) {
          if (!alive(pid)) { dead = true; break; }
          await sleep(25);
        }
        assert.equal(dead, true, `${name} left helper pid ${pid} alive`);
      } finally {
        await server.stop();
      }
    }
  });

  test('one request exhausting its budget does not cancel the shared extraction; later request sees it', async () => {
    const dir = tempRoot();
    const log = join(dir, 'calls.log');
    const cli = fakeCli(dir, {
      body: `const fs = require('node:fs');\n`
        + `fs.appendFileSync(${JSON.stringify(log)}, '{"call":1}\\n');\n`
        + `setTimeout(() => { process.stdout.write(${JSON.stringify(JSON.stringify({ models: [template('gpt-example-large', 777)] }))}); }, 450);\n`,
    });
    const basePath = join(dir, 'base.json');
    writeFileSync(basePath, JSON.stringify({ models: [template('gpt-example-large', 44)] }));
    const install = makeServerInstall({ codexClis: [cli.script] });
    const server = await startServer({
      listen: { host: '127.0.0.1', port: 0 },
      limits: { totalBudgetMs: 120 },
      baseCatalog: basePath,
      codexRefresh: { enabled: true, cli: cli.script, timeoutMs: 3000, retryIntervalMs: 50 },
      routes: { '/alpha/v1/models': { gatewayLabel: 'Alpha', upstream: `${gateway.url}/v1/models` } },
    }, { serverPath: install.server });
    try {
      const started = Date.now();
      const first = await get(server.url);
      const elapsed = Date.now() - started;
      assert.equal(first.status, 200);
      // Request budget was honored even though the shared CLI extraction runs longer.
      assert.equal(first.body.models[0].context_window, 44);
      assert.ok(elapsed < 400, `request should return within its budget (took ${elapsed}ms)`);
      // The child may start shortly after the request returns; wait for it.
      let callCount = 0;
      for (let i = 0; i < 40; i += 1) {
        callCount = readCalls(log).length;
        if (callCount >= 1) break;
        await sleep(25);
      }
      assert.equal(callCount, 1);
      // The shared extraction completes under its own timeout; a later request
      // observes the refreshed template without starting a second extraction.
      let saw = false;
      for (let i = 0; i < 30; i += 1) {
        await sleep(50);
        const next = await get(server.url);
        if (next.body.models[0].context_window === 777) { saw = true; break; }
      }
      assert.equal(saw, true);
      assert.equal(readCalls(log).length, 1);
    } finally {
      await server.stop();
    }
  });
});
