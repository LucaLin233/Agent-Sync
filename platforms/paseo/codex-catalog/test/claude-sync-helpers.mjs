// Shared offline fixtures for Claude model sync tests: synthetic configs,
// loopback-free fetch stubs, CLI runner and temp roots. No network, no secrets.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'claude-models-sync.mjs');
const roots = [];
export function cleanupTempDirs() {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
  roots.length = 0;
}

export function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'claude-sync-test-'));
  roots.push(dir);
  return dir;
}

// Real Paseo config shape: providers live at agents.providers.
export function paseoConfig() {
  return {
    $schema: 'https://paseo.sh/schemas/paseo.config.v1.json',
    version: 1,
    daemon: { tools: { enabled: true }, appendSystemPrompt: 'private text' },
    agents: {
      providers: {
        'claude-cchp': {
          extends: 'claude',
          label: 'Claude Code · CCHP',
          env: { CLAUDE_CONFIG_DIR: '/home/example/agent/claude-home' },
          disallowedTools: ['Agent', 'Task', 'Workflow'],
          models: [
            {
              id: 'claude-opus-5-6', label: 'Opus 5.6', description: 'keep me', isDefault: true,
              thinkingOptions: [{ id: 'high', label: 'High', isDefault: true }],
              customUnknownField: { nested: true },
            },
            { id: 'claude-legacy', label: 'Legacy', vendorPin: 'keep' },
          ],
          extraProviderField: 'preserve',
        },
        'codex-cchp': { extends: 'codex', label: 'Codex · CCHP', command: ['/home/example/agent/runtime/bin/codex'] },
      },
    },
  };
}

// Legacy snapshot shapes remain accepted.
export function snapshotConfig() {
  return {
    config: {
      providers: {
        'claude-cchp': { extends: 'claude', models: [{ id: 'claude-opus-5-6', label: 'Opus 5.6', isDefault: true }] },
      },
    },
  };
}

export const completeUpstream = {
  has_more: false,
  data: [
    { id: 'claude-opus-5-6', display_name: 'Upstream name ignored for existing' },
    { id: 'claude-new-model', display_name: 'New Model' },
    { id: 'claude-sonnet-5-6', display_name: 'Sonnet 5.6' },
    { id: 'gpt-6.3-astra' },
  ],
};

export const TEST_TRUSTED_URL = 'https://models.example.invalid/v1/models';

export function runCli(args, env = undefined) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: env ?? { PATH: '/usr/bin:/bin', HOME: '/nonexistent', TMPDIR: '/tmp' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

// Run the CLI with a synthetic deployment trust source (never a production
// variable; this value only exists inside the test process).
export function runCliTrusted(args, { env = undefined, trustedUrl = TEST_TRUSTED_URL } = {}) {
  return runCli(args, {
    PATH: '/usr/bin:/bin', HOME: '/nonexistent', TMPDIR: '/tmp',
    ...(env ?? {}),
    ...(trustedUrl === null ? {} : { CLAUDE_SYNC_TRUSTED_URL: trustedUrl }),
  });
}

export function fetchStub({ payload, status = 200, delayMs = 0, bytes = null, fail = null }) {
  const calls = [];
  const impl = async (url, options) => {
    calls.push({ url, options });
    if (fail) throw fail;
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    const chunks = bytes ? [bytes] : [Buffer.from(JSON.stringify(payload), 'utf8')];
    return {
      ok: status >= 200 && status < 300,
      status,
      body: {
        async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk; },
        async cancel() {},
      },
    };
  };
  return { impl, calls };
}

export function writeSyncEnv(dir, { target, provider = 'claude-cchp', upstream = 'https://models.example.invalid/v1/models',
  extra = {} } = {}) {
  const syncPath = join(dir, 'sync.json');
  writeFileSync(syncPath, JSON.stringify({ target, provider, upstream, ...extra }));
  return syncPath;
}

export function writeTarget(dir, document = paseoConfig(), name = 'paseo.json') {
  const target = join(dir, name);
  writeFileSync(target, JSON.stringify(document, null, 2) + '\n', { mode: 0o600 });
  return target;
}

export function sha(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function readStub() {
  return (path) => {
    const bytes = readFileSync(path);
    return { ok: true, bytes, mode: 0o600, sha256: sha(bytes) };
  };
}
