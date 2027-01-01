// Shared offline fixtures for Claude model sync tests: synthetic configs,
// loopback-free fetch stubs, CLI runner and temp roots. No network, no secrets.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SCRIPT = join(SRC_DIR, 'claude-models-sync.mjs');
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

// Install an isolated copy of the synchronizer with a generated static
// deployment-policy.mjs containing synthetic literal trust entries. The real
// source tree and its default empty policy are never modified.
export function makeSyncInstall({ urls = [] } = {}) {
  const dir = tempDir();
  copyFileSync(join(SRC_DIR, 'claude-models-sync.mjs'), join(dir, 'claude-models-sync.mjs'));
  copyFileSync(join(SRC_DIR, 'claude-models-preview.mjs'), join(dir, 'claude-models-preview.mjs'));
  writeFileSync(join(dir, 'deployment-policy.mjs'), [
    'export const TRUSTED_CODEX_CLIS = Object.freeze([]);',
    'export const TRUSTED_CLAUDE_SYNC_URLS = Object.freeze(' + JSON.stringify(urls) + ');',
    '',
  ].join('\n'), { mode: 0o600 });
  return { dir, script: join(dir, 'claude-models-sync.mjs') };
}

export async function loadSyncModule({ urls = [] } = {}) {
  const install = makeSyncInstall({ urls });
  const mod = await import(pathToFileURL(install.script).href);
  return { ...install, mod };
}

export function runCliWithPolicy(install, args, env = undefined) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [install.script, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: env ?? { PATH: '/usr/bin:/bin', HOME: '/nonexistent', TMPDIR: '/tmp' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

export function runCli(args, env = undefined) {
  return runCliWithPolicy({ script: SCRIPT }, args, env);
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
