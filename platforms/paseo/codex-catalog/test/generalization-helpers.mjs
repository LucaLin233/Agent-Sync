// Shared synthetic fixtures for generalized Codex catalog tests: fake local
// Codex CLI scripts, templates and loopback servers. No network, no secrets.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const SUCCESS = ['gpt-example-large'];

export function template(slug, window, extra = {}) {
  return {
    slug,
    display_name: `Display ${slug}`,
    supported_reasoning_levels: [{ effort: 'low', description: 'Low' }],
    default_reasoning_level: 'low',
    context_window: window,
    base_instructions: `prompt for ${slug}`,
    ...extra,
  };
}

// Create a fake Codex CLI installation: package.json (version signature) and an
// executable whose shebang is `#!/usr/bin/env node`, proving the server's
// minimal spawn environment still resolves `node` from its own runtime dir.
export function fakeCli(root, { version = '1.0.0', body, name = 'cli' }) {
  const dir = join(root, name);
  mkdirSync(join(dir, 'bin'), { recursive: true });
  const pkgPath = join(dir, 'package.json');
  const script = join(dir, 'bin', 'codex');
  writeFileSync(pkgPath, JSON.stringify({ name: 'fake-codex', version }));
  writeFileSync(script, body.startsWith('#!') ? body : `#!/usr/bin/env node\n${body}`, { mode: 0o755 });
  return {
    dir,
    script,
    pkgPath,
    setVersion: (next) => writeFileSync(pkgPath, JSON.stringify({ name: 'fake-codex', version: next })),
  };
}

export function outputCli(logPath, payload) {
  const text = JSON.stringify(payload);
  return `#!/usr/bin/env node\nconst fs = require('node:fs');\n`
    + `fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args: process.argv.slice(2), env: Object.keys(process.env).sort(), pathValue: process.env.PATH }) + '\\n');\n`
    + `process.stdout.write(${JSON.stringify(text)});\n`;
}

export function readCalls(logPath) {
  try {
    return readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
