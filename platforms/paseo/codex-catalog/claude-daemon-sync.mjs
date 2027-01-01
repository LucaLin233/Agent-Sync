#!/usr/bin/env node
// Two-route (or N-route) Claude model sync through Paseo's official daemon RPC.
//
// Generalized from a local two-gateway deployment. Unlike claude-models-sync.mjs
// (credential-free file writer that never deletes models), this tool:
//   * reads Anthropic-style /v1/models from each configured HTTPS origin using a
//     Bearer key and CCH-style origin SHA-256 pin (both from process env only);
//   * talks to the running Paseo daemon over its owner socket via the official
//     client package's getDaemonConfig / patchDaemonConfig (`config.providers`);
//   * performs an exact, complete-response sync: delisted IDs are removed and
//     the previous default is retained when still listed (else first Opus, else
//     first row); retained rows are canonicalized to id/label/description/
//     thinkingOptions, so arbitrary unknown row fields are NOT kept here;
//   * syncs providers independently: a failed/partial/empty fetch or origin-pin
//     mismatch skips only that provider and keeps its old rows, while the other
//     providers still sync;
//   * defaults to preview (no patchDaemonConfig). Writing requires explicit
//     `--apply` (or runSync `{ apply: true }`). There is no lock-free mode and
//     tests must inject fake fetchImpl / createClient / readIdentity.
//
// No secret or origin value is ever logged or placed in argv. Errors are
// reported only as fixed reason codes.

import {
  closeSync, fstatSync, lstatSync, openSync, readFileSync,
  realpathSync, unlinkSync, constants, writeSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ANTHROPIC_VERSION = '2023-06-01';
export const DEFAULT_FETCH_TIMEOUT_MS = 8000;
export const ALLOWED_FETCH_TIMEOUT_MS = new Set([3000, 5000, 8000, 15000]);
export const MIN_STALE_LOCK_MS = 30000;
// Retained only for API compatibility with earlier exports; kernel flock does not rely on file content.
export const LOCK_MAGIC = 'paseo-claude-daemon-sync-lock-v1:';
export const DEFAULT_STALE_LOCK_MS = 240000;
export const MAX_STALE_LOCK_MS = 3600000;
export const MAX_BODY = 512 * 1024;
export const MAX_MODELS = 200;
export const MAX_ID_LEN = 100;
export const CLAUDE_ID_RE = /^claude-[a-z0-9](?:[a-z0-9._-]{0,91}[a-z0-9])?$/;
export const GENERIC_ID_RE = /^[\x21-\x7E]{1,100}$/;
const OWNER_SOCKET_RE = /^\/tmp\/paseo-\d+\/owner-[a-z0-9]+\.sock$/;
const SERVER_ID_RE = /^srv_[A-Za-z0-9_-]{6,64}$/;
const PROVIDER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]{0,127}$/;
const CLIENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CONFIG_MAX_BYTES = 65536;

const KNOWN_REASONS = new Set([
  'config_invalid', 'invalid_base_url', 'base_url_not_https', 'base_url_has_userinfo',
  'base_url_has_path', 'base_url_has_query', 'base_url_bad_host', 'origin_mismatch',
  'provider_origin_collision', 'pid_file_invalid', 'owner_endpoint_invalid', 'server_id_invalid',
  'owner_socket_untrusted', 'owner_dir_untrusted', 'server_id_mismatch', 'lock_error', 'lock_lost',
  'internal_error', 'rpc_failed',
]);

function fail(code) {
  throw new Error(code);
}

function safeReason(err) {
  const msg = err && typeof err.message === 'string' ? err.message : '';
  return KNOWN_REASONS.has(msg) ? msg : 'internal_error';
}

function checkKeys(obj, allowed, label) {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) fail('config_invalid');
  }
  void label;
}

function canonicalPathFor(p) {
  const abs = resolve(p);
  try { return realpathSync(abs); } catch {}
  try { return join(realpathSync(dirname(abs)), basename(abs)); } catch { return abs; }
}

function safeRealpath(p) {
  try { return realpathSync(p); } catch { return null; }
}

function pathIdentityIfExists(p) {
  try {
    const st = lstatSync(p);
    if (st.isSymbolicLink()) return { symlink: true, real: safeRealpath(p), dev: st.dev, ino: st.ino };
    return { symlink: false, real: safeRealpath(p), dev: st.dev, ino: st.ino, isFile: st.isFile() };
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    fail('config_invalid');
  }
}

export function validateSyncConfig(raw, { protectedPaths = [] } = {}) {
  try {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('config_invalid');
    checkKeys(raw, ['pidFile', 'lockFile', 'clientModule', 'clientId', 'expectedUid',
      'staleLockMs', 'fetchTimeoutMs', 'providers'], 'config');
    for (const key of ['pidFile', 'lockFile', 'clientModule']) {
      if (typeof raw[key] !== 'string' || !isAbsolute(raw[key]) || raw[key].includes('\0')) {
        fail('config_invalid');
      }
    }
    if (raw.clientId !== undefined && (typeof raw.clientId !== 'string' || !CLIENT_ID_RE.test(raw.clientId))) {
      fail('config_invalid');
    }
    const defaultUid = typeof process.getuid === 'function' ? process.getuid() : 0;
    const expectedUid = raw.expectedUid === undefined ? defaultUid : raw.expectedUid;
    if (!Number.isInteger(expectedUid) || expectedUid < 0 || expectedUid > 65535) fail('config_invalid');
    const staleLockMs = raw.staleLockMs === undefined ? DEFAULT_STALE_LOCK_MS : raw.staleLockMs;
    if (!Number.isInteger(staleLockMs) || (staleLockMs !== 0 && staleLockMs < MIN_STALE_LOCK_MS)
      || staleLockMs > MAX_STALE_LOCK_MS) {
      fail('config_invalid');
    }
    const fetchTimeoutMs = raw.fetchTimeoutMs === undefined ? DEFAULT_FETCH_TIMEOUT_MS : raw.fetchTimeoutMs;
    if (!ALLOWED_FETCH_TIMEOUT_MS.has(fetchTimeoutMs)) fail('config_invalid');

    // Lock path must never alias a protected file (PID file, client module,
    // config file itself), whether by lexical normalization, symlink realpath
    // or existing inode/hard-link identity. An existing lock path must be a
    // non-symlink regular file.
    const protectedList = [raw.pidFile, raw.clientModule, ...protectedPaths];
    const lockCanon = canonicalPathFor(raw.lockFile);
    const lockInfo = pathIdentityIfExists(raw.lockFile);
    if (lockInfo && (lockInfo.symlink || !lockInfo.isFile)) fail('config_invalid');
    for (const other of protectedList) {
      if (typeof other !== 'string') continue;
      if (resolve(other) === resolve(raw.lockFile) || canonicalPathFor(other) === lockCanon) {
        fail('config_invalid');
      }
      const oInfo = pathIdentityIfExists(other);
      if (lockInfo && oInfo && lockInfo.ino === oInfo.ino && lockInfo.dev === oInfo.dev) {
        fail('config_invalid');
      }
    }

    if (!Array.isArray(raw.providers) || raw.providers.length < 1 || raw.providers.length > 8) {
      fail('config_invalid');
    }
    const seenProviders = new Set();
    const providers = raw.providers.map((p) => {
      if (!p || typeof p !== 'object' || Array.isArray(p)) fail('config_invalid');
      checkKeys(p, ['provider', 'baseUrlEnv', 'apiKeyEnv', 'origin', 'originSha256'], 'provider');
      if (typeof p.provider !== 'string' || !PROVIDER_ID_RE.test(p.provider) || seenProviders.has(p.provider)) {
        fail('config_invalid');
      }
      seenProviders.add(p.provider);
      if (typeof p.apiKeyEnv !== 'string' || !ENV_NAME_RE.test(p.apiKeyEnv)) fail('config_invalid');
      const hasOrigin = p.origin !== undefined;
      const hasEnv = p.baseUrlEnv !== undefined;
      if (hasOrigin === hasEnv) fail('config_invalid');
      if (hasEnv && (typeof p.baseUrlEnv !== 'string' || !ENV_NAME_RE.test(p.baseUrlEnv)
        || p.baseUrlEnv === p.apiKeyEnv)) {
        fail('config_invalid');
      }
      if (hasOrigin) parseHttpsOrigin(p.origin);
      if (p.originSha256 !== undefined
        && (typeof p.originSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(p.originSha256))) {
        fail('config_invalid');
      }
      // Omit absent optional keys (never set null) so validation is idempotent.
      const item = { provider: p.provider, apiKeyEnv: p.apiKeyEnv };
      if (hasEnv) item.baseUrlEnv = p.baseUrlEnv;
      else item.origin = p.origin;
      if (p.originSha256 !== undefined) item.originSha256 = p.originSha256;
      return item;
    });
    return {
      pidFile: raw.pidFile,
      lockFile: raw.lockFile,
      clientModule: raw.clientModule,
      clientId: raw.clientId || 'claude-daemon-sync',
      expectedUid,
      staleLockMs,
      fetchTimeoutMs,
      providers,
    };
  } catch (err) {
    void err;
    throw new Error('config_invalid');
  }
}

export function loadSyncConfig(configPath, { protectedPaths = [] } = {}) {
  if (typeof configPath !== 'string' || !isAbsolute(configPath)) throw new Error('config_invalid');
  const fd = openSync(configPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  let text;
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > CONFIG_MAX_BYTES) throw new Error('config_invalid');
    text = readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch { throw new Error('config_invalid'); }
  return validateSyncConfig(parsed, { protectedPaths: [...protectedPaths, configPath] });
}

export function isClaudeId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= MAX_ID_LEN && CLAUDE_ID_RE.test(id);
}

function cleanLabel(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > 0 && s.length <= 80 ? s : '';
}

export function fallbackLabel(id) {
  const tail = id.replace(/^claude-/, '');
  const parts = tail.split('-').filter(Boolean)
    .map((p) => (/^[a-z]/.test(p) ? p[0].toUpperCase() + p.slice(1) : p));
  let label = parts.join(' ');
  label = label.replace(/(\d) (\d)(?!\d)/g, '$1.$2');
  return label || id;
}

export function labelFor(id, displayName) {
  return cleanLabel(displayName) || fallbackLabel(id);
}

export function parseHttpsOrigin(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 256) throw new Error('invalid_base_url');
  let u;
  try { u = new URL(raw); } catch { throw new Error('invalid_base_url'); }
  if (u.protocol !== 'https:') throw new Error('base_url_not_https');
  if (u.username || u.password) throw new Error('base_url_has_userinfo');
  if (u.pathname !== '/' && u.pathname !== '') throw new Error('base_url_has_path');
  if (u.search || u.hash) throw new Error('base_url_has_query');
  if (!/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i.test(u.hostname)) throw new Error('base_url_bad_host');
  return u.origin;
}

export function buildModelsUrl(origin) {
  return `${origin}/v1/models?limit=1000`;
}

async function readLimitedBody(res, maxBytes) {
  if (!res.body || typeof res.body.getReader !== 'function') return { ok: false, reason: 'body_missing' };
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch {}
        return { ok: false, reason: 'body_too_large' };
      }
      chunks.push(value);
    }
  } catch {
    try { await reader.cancel(); } catch {}
    return { ok: false, reason: 'body_read_error' };
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  return { ok: true, buf };
}

export async function fetchClaudeModels({ origin, apiKey, fetchImpl = fetch, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS }) {
  if (typeof apiKey !== 'string' || !/^[\x21-\x7E]{1,4096}$/.test(apiKey)) {
    return { ok: false, reason: 'missing_or_invalid_key' };
  }
  let url;
  try { url = buildModelsUrl(origin); } catch { return { ok: false, reason: 'invalid_origin' }; }
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'anthropic-version': ANTHROPIC_VERSION,
        accept: 'application/json',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return { ok: false, reason: err && err.name === 'TimeoutError' ? 'timeout' : 'fetch_error' };
  }
  if (res.status !== 200) {
    try { await res.body?.cancel(); } catch {}
    return { ok: false, reason: `http_${res.status}` };
  }
  const ct = String(res.headers.get('content-type') || '').toLowerCase();
  if (ct && !/^application\/json\b/.test(ct)) {
    try { await res.body?.cancel(); } catch {}
    return { ok: false, reason: 'invalid_content_type' };
  }
  const body = await readLimitedBody(res, MAX_BODY);
  if (!body.ok) return body;
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(body.buf); } catch { return { ok: false, reason: 'invalid_utf8' }; }
  let payload;
  try { payload = JSON.parse(text); } catch { return { ok: false, reason: 'invalid_json' }; }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray(payload.data)) {
    return { ok: false, reason: 'invalid_payload' };
  }
  // Only an explicitly complete response may replace (and delist from) a list.
  if (payload.has_more !== false) return { ok: false, reason: 'partial_has_more' };
  if (payload.data.length === 0) return { ok: false, reason: 'empty' };
  if (payload.data.length > MAX_MODELS) return { ok: false, reason: 'too_many_models' };
  const seen = new Set();
  const models = [];
  for (const item of payload.data) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { ok: false, reason: 'invalid_row' };
    if (typeof item.id !== 'string') return { ok: false, reason: 'invalid_row' };
    if (item.display_name !== undefined && typeof item.display_name !== 'string') {
      return { ok: false, reason: 'invalid_row' };
    }
    const id = item.id.trim();
    if (!GENERIC_ID_RE.test(id)) return { ok: false, reason: 'invalid_row' };
    if (!isClaudeId(id) || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, label: labelFor(id, item.display_name) });
  }
  if (models.length === 0) return { ok: false, reason: 'no_claude_models' };
  return { ok: true, models };
}

export function canonicalModel(m) {
  if (!m || typeof m !== 'object' || typeof m.id !== 'string') return null;
  const id = m.id.trim();
  if (!id) return null;
  const out = { id, label: cleanLabel(m.label) || fallbackLabel(id) };
  if (typeof m.description === 'string') out.description = m.description;
  if (Array.isArray(m.thinkingOptions)) out.thinkingOptions = m.thinkingOptions;
  return out;
}

export function withDefault(models, preferredDefaultId = null) {
  if (!Array.isArray(models) || models.length === 0) return [];
  let defId = preferredDefaultId && models.some((m) => m.id === preferredDefaultId)
    ? preferredDefaultId
    : null;
  if (!defId) defId = models.find((m) => /^claude-opus(?:-|$)/.test(m.id))?.id ?? models[0].id;
  return models.map((m) => {
    const base = canonicalModel(m);
    if (!base) return null;
    return m.id === defId ? { ...base, isDefault: true } : base;
  }).filter(Boolean);
}

// Exact sync against a complete, non-empty upstream response: delisted rows are
// removed, retained rows keep their canonical fields and label, new IDs append
// in upstream order, default stays on previous default else first Opus.
export function mergeClaudeModels(existing, incoming) {
  const existingById = new Map();
  let previousDefaultId = null;
  for (const m of Array.isArray(existing) ? existing : []) {
    const c = canonicalModel(m);
    if (!c || existingById.has(c.id)) continue;
    existingById.set(c.id, c);
    if (m.isDefault === true && previousDefaultId === null) previousDefaultId = c.id;
  }
  const seen = new Set();
  const out = [];
  for (const m of Array.isArray(incoming) ? incoming : []) {
    if (!m || !isClaudeId(m.id) || seen.has(m.id)) continue;
    seen.add(m.id);
    const kept = existingById.get(m.id);
    if (kept) out.push({ ...kept });
    else out.push({ id: m.id, label: cleanLabel(m.label) || fallbackLabel(m.id) });
  }
  return withDefault(out, previousDefaultId);
}

// Comparison key only: never synthesize or move a default here.
export function stableModels(models) {
  const out = [];
  for (const m of Array.isArray(models) ? models : []) {
    const c = canonicalModel(m);
    if (!c) continue;
    out.push(m.isDefault === true ? { ...c, isDefault: true } : c);
  }
  return JSON.stringify(out);
}

export function parsePaseoIdentity(raw) {
  let info;
  try { info = JSON.parse(raw); } catch { throw new Error('pid_file_invalid'); }
  if (!info || typeof info !== 'object' || Array.isArray(info)) throw new Error('pid_file_invalid');
  const endpoint = info.ownerEndpoint;
  const serverId = info.serverId;
  if (typeof endpoint !== 'string' || !OWNER_SOCKET_RE.test(endpoint)) {
    throw new Error('owner_endpoint_invalid');
  }
  if (typeof serverId !== 'string' || !SERVER_ID_RE.test(serverId)) {
    throw new Error('server_id_invalid');
  }
  return { endpoint: `unix://${endpoint}`, endpointPath: endpoint, serverId };
}

export function readPaseoIdentity(pidFile, expectedUid = (typeof process.getuid === 'function' ? process.getuid() : 0)) {
  let raw;
  try { raw = readFileSync(pidFile, 'utf8'); } catch { throw new Error('pid_file_invalid'); }
  const id = parsePaseoIdentity(raw);
  let st;
  try { st = lstatSync(id.endpointPath); } catch { throw new Error('owner_socket_untrusted'); }
  if (!st.isSocket() || st.isSymbolicLink() || st.uid !== expectedUid) throw new Error('owner_socket_untrusted');
  let dir;
  try { dir = lstatSync(dirname(id.endpointPath)); } catch { throw new Error('owner_dir_untrusted'); }
  if (!dir.isDirectory() || dir.uid !== expectedUid || (dir.mode & 0o002) !== 0) {
    throw new Error('owner_dir_untrusted');
  }
  return id;
}

function pythonBin() {
  return '/usr/bin/python3';
}

// One-shot flock helper: locks fd 3 (inherited duplicate of the Node-opened
// lockFile descriptor) via Linux/Python fcntl.flock(LOCK_EX | LOCK_NB). It never
// truncates or writes the file and never calls LOCK_UN; closing its own copy on
// exit leaves the kernel flock attached to the shared open file description
// that the parent Node process still holds open. Runs under -I -B with a fixed
// minimal PATH environment so no credential variables are inherited.
const FLOCK_ON_FD3_PY = [
  'import fcntl, os, sys',
  'st = os.fstat(3)',
  'if (st.st_dev, st.st_ino) != (int(sys.argv[1]), int(sys.argv[2])): sys.exit(5)',
  'try: fcntl.flock(3, fcntl.LOCK_EX | fcntl.LOCK_NB)',
  'except BlockingIOError: sys.exit(3)',
].join('\n');

// Kernel-backed cross-process mutex held directly by Node's open fd on the
// persistent lockFile inode. No long-lived helper process is left running (an
// external helper could die mid-patch), and lockFile is NEVER truncated,
// unlinked or renamed. Contenders acquire flock on the same inode or return
// busy; when the Node process closes fd or dies (even SIGKILL), the kernel
// releases the lock immediately — no stale lock reclaim race window exists.
export function acquireLock(lockFile, staleLockMs = DEFAULT_STALE_LOCK_MS, now = () => Date.now(), allowReclaim = true) {
  void now;
  void allowReclaim;
  // Preserve the validated configuration range contract (0 disables any file
  // reclamation; kernel flock never reclaims by file age).
  if (staleLockMs !== 0
    && (!Number.isInteger(staleLockMs) || staleLockMs < MIN_STALE_LOCK_MS || staleLockMs > MAX_STALE_LOCK_MS)) {
    throw new Error('lock_error');
  }
  let fd;
  try {
    fd = openSync(lockFile, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  } catch {
    throw new Error('lock_error');
  }
  let identity;
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error('not_regular');
    identity = { ino: st.ino, dev: st.dev };
    let r;
    try {
      r = spawnSync(pythonBin(), ['-I', '-B', '-c', FLOCK_ON_FD3_PY, String(identity.dev), String(identity.ino)], {
        stdio: ['ignore', 'ignore', 'ignore', fd],
        env: { PATH: '/usr/bin:/bin' },
        timeout: 3000,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024,
      });
    } catch {
      throw new Error('lock_error');
    }
    if (r.error || r.status !== 0) {
      if (!r.error && r.status === 3) {
        closeSync(fd);
        return null; // another holder owns the flock on this inode
      }
      throw new Error('lock_error');
    }
  } catch {
    try { closeSync(fd); } catch {}
    throw new Error('lock_error');
  }

  let released = false;
  const stillHeld = () => {
    if (released) return false;
    try {
      const cur = lstatSync(lockFile);
      return cur.isFile() && !cur.isSymbolicLink() && cur.ino === identity.ino && cur.dev === identity.dev;
    } catch {
      return false;
    }
  };
  const release = () => {
    if (released) return;
    released = true;
    try { closeSync(fd); } catch {} // kernel releases flock on last OFD close
  };
  release.stillHeld = stillHeld;
  return release;
}

function readProviderFromConfig(cfg, providerId) {
  const providers = cfg?.providers || cfg?.agents?.providers;
  return providers?.[providerId];
}

export async function syncProvider({ client, providerId, fetchResult, apply = false, canWrite = null }) {
  if (!fetchResult || fetchResult.ok !== true) {
    return { provider: providerId, action: 'skip', reason: fetchResult?.reason || 'fetch_failed' };
  }
  const read = async () => readProviderFromConfig((await client.getDaemonConfig())?.config, providerId);
  const stageError = (code, stage) => { const e = new Error(code); e.stage = stage; return e; };
  let a;
  try { a = await read(); } catch { throw stageError('rpc_failed', 'pre_read'); }
  if (!a || typeof a !== 'object' || a.extends !== 'claude') {
    return { provider: providerId, action: 'skip', reason: 'provider_invalid' };
  }
  const existing = Array.isArray(a.models) ? a.models : [];
  const desired = mergeClaudeModels(existing, fetchResult.models);
  if (stableModels(existing) === stableModels(desired)) {
    return { provider: providerId, action: 'unchanged', count: desired.length };
  }
  if (apply !== true) {
    return { provider: providerId, action: 'would_update', count: desired.length };
  }
  if (typeof canWrite === 'function' && !canWrite()) {
    throw stageError('lock_lost', 'lock_fence');
  }
  let b;
  try { b = await read(); } catch { throw stageError('rpc_failed', 'pre_write'); }
  if (!b || typeof b !== 'object' || b.extends !== 'claude' || stableModels(b.models) !== stableModels(a.models)) {
    return { provider: providerId, action: 'skip', reason: 'config_drift' };
  }
  if (typeof canWrite === 'function' && !canWrite()) {
    throw stageError('lock_lost', 'lock_fence');
  }
  let patchThrew = false;
  try {
    await client.patchDaemonConfig({ providers: { [providerId]: { models: desired } } });
  } catch {
    patchThrew = true;
  }
  let after = null;
  let readFailed = false;
  try {
    after = await read();
  } catch {
    readFailed = true;
  }
  const applied = !readFailed && !!after && typeof after === 'object'
    && stableModels(after.models) === stableModels(desired);
  if (patchThrew) {
    // Patch threw: it may or may not have reached the daemon; report verified state.
    return applied
      ? { provider: providerId, action: 'updated', count: desired.length, recoveredAfterError: true }
      : { provider: providerId, action: readFailed ? 'write_unverified' : 'patch_failed', reason: 'rpc_failed' };
  }
  if (readFailed) {
    return { provider: providerId, action: 'readback_failed', reason: 'rpc_failed' };
  }
  return applied
    ? { provider: providerId, action: 'updated', count: desired.length }
    : { provider: providerId, action: 'readback_mismatch', count: desired.length };
}

const WRITE_FAILURE_ACTIONS = new Set([
  'readback_mismatch', 'patch_failed', 'write_unverified', 'readback_failed', 'lock_lost',
]);

async function defaultCreateClient(clientModule, endpoint, options) {
  const mod = await import(pathToFileURL(clientModule).href);
  const factory = mod.createHostClient || mod.default?.createHostClient;
  if (typeof factory !== 'function') throw new Error('internal_error');
  return factory(endpoint, options);
}

export async function runSync({
  config,
  env = process.env,
  apply = false,
  fetchImpl = fetch,
  createClient = null,
  readIdentity = null,
  log = console.log,
  now = () => Date.now(),
  acquireLockImpl = acquireLock,
} = {}) {
  let cfg;
  try {
    cfg = validateSyncConfig(config);
  } catch {
    log(JSON.stringify({ t: new Date(now()).toISOString(), event: 'error', reason: 'config_invalid' }));
    return { ok: false, error: 'config_invalid' };
  }
  let release;
  try {
    release = acquireLockImpl(cfg.lockFile, cfg.staleLockMs, now);
  } catch (err) {
    const reason = safeReason(err);
    log(JSON.stringify({ t: new Date(now()).toISOString(), event: 'error', reason }));
    return { ok: false, error: reason };
  }
  if (!release) {
    log(JSON.stringify({ t: new Date(now()).toISOString(), event: 'skip', reason: 'locked' }));
    return { ok: true, skipped: 'locked' };
  }
  try {
    const origins = cfg.providers.map((t) => {
      try {
        const origin = parseHttpsOrigin(t.origin || env[t.baseUrlEnv]);
        if (t.originSha256) {
          const digest = createHash('sha256').update(origin).digest();
          const expected = Buffer.from(t.originSha256, 'hex');
          if (digest.length !== expected.length || !timingSafeEqual(digest, expected)) {
            throw new Error('origin_mismatch');
          }
        }
        return { origin, error: null };
      } catch (err) {
        return { origin: null, error: safeReason(err) };
      }
    });
    // Never fetch the same origin twice under two different provider entries.
    const counts = new Map();
    for (const o of origins) {
      if (o.origin) counts.set(o.origin, (counts.get(o.origin) || 0) + 1);
    }
    for (const o of origins) {
      if (o.origin && counts.get(o.origin) > 1) o.error = 'provider_origin_collision';
      if (o.error) o.origin = null;
    }
    const fetchResults = await Promise.all(cfg.providers.map((t, i) => origins[i].origin
      ? fetchClaudeModels({
        origin: origins[i].origin, apiKey: env[t.apiKeyEnv], fetchImpl, timeoutMs: cfg.fetchTimeoutMs,
      })
      : Promise.resolve({ ok: false, reason: origins[i].error || 'invalid_base_url' })));
    // Any route-local fetch/origin failure (including missing key or HTTP error)
    // is reflected in top-level degraded while remaining routes still proceed.
    const degradedReasons = cfg.providers.map((_, i) => (fetchResults[i] && fetchResults[i].ok === true
      ? null
      : (origins[i].error || fetchResults[i]?.reason || 'fetch_failed'))).filter(Boolean);
    const doApply = apply === true;

    const identity = readIdentity
      ? readIdentity()
      : readPaseoIdentity(cfg.pidFile, cfg.expectedUid);
    const clientOptions = { clientId: cfg.clientId, clientType: 'cli', reconnect: { enabled: false } };
    const client = createClient
      ? await createClient(identity.endpoint, clientOptions)
      : await defaultCreateClient(cfg.clientModule, identity.endpoint, clientOptions);
    await client.connect();
    try {
      const status = await client.getDaemonStatus({ includeProviders: false, timeout: 5000 });
      const actual = status?.serverId ?? status?.payload?.serverId;
      if (actual !== identity.serverId) throw new Error('server_id_mismatch');
      const results = [];
      let abort = null;
      for (let i = 0; i < cfg.providers.length; i += 1) {
        try {
          results.push(await syncProvider({
            client, providerId: cfg.providers[i].provider, fetchResult: fetchResults[i], apply: doApply,
            canWrite: () => release.stillHeld(),
          }));
        } catch (err) {
          const code = safeReason(err);
          const stage = ['pre_read', 'pre_write', 'lock_fence'].includes(err?.stage) ? err.stage : 'sync';
          const failedProvider = cfg.providers[i].provider;
          const unexecuted = cfg.providers.slice(i + 1).map((p) => p.provider);
          abort = { code, stage, failedProvider, unexecuted };
          break;
        }
      }
      const degraded = degradedReasons[0] || null;
      if (abort) {
        log(JSON.stringify({
          t: new Date(now()).toISOString(),
          event: 'sync',
          mode: doApply ? 'apply' : 'preview',
          results,
          degraded,
          error: abort.code,
          failedProvider: abort.failedProvider,
          stage: abort.stage,
          unexecuted: abort.unexecuted,
        }));
        return {
          ok: false,
          error: abort.code,
          failedProvider: abort.failedProvider,
          stage: abort.stage,
          unexecuted: abort.unexecuted,
          results,
          degraded,
        };
      }
      log(JSON.stringify({
        t: new Date(now()).toISOString(),
        event: 'sync',
        mode: doApply ? 'apply' : 'preview',
        results,
        ...(degraded ? { degraded } : {}),
      }));
      return {
        ok: results.every((r) => !WRITE_FAILURE_ACTIONS.has(r.action)),
        results,
        degraded,
      };
    } finally {
      try { await client.close(); } catch {}
    }
  } catch (err) {
    const reason = safeReason(err);
    log(JSON.stringify({ t: new Date(now()).toISOString(), event: 'error', reason }));
    return { ok: false, error: reason };
  } finally {
    release();
  }
}

function parseCliArgs(argv, env) {
  let configPath = null;
  let apply = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help') return { help: true };
    if (a === '--apply') {
      if (apply) return null;
      apply = true;
    } else if (a === '--config') {
      if (configPath !== null || i + 1 >= argv.length || argv[i + 1].startsWith('--')) return null;
      configPath = argv[++i];
    } else {
      return null;
    }
  }
  configPath = configPath || env.CLAUDE_DAEMON_SYNC_CONFIG || null;
  if (typeof configPath !== 'string' || !isAbsolute(configPath)) return null;
  return { configPath, apply, help: false };
}

export async function runCli({ argv, env = process.env, deps = {} } = {}) {
  const parsed = parseCliArgs(argv, env);
  if (!parsed) {
    return { code: 2, stdout: '', stderr: 'usage: node claude-daemon-sync.mjs --config /abs/sync.json [--apply]\n' };
  }
  if (parsed.help) {
    return { code: 0, stdout: 'usage: node claude-daemon-sync.mjs --config /abs/sync.json [--apply]\n', stderr: '' };
  }
  let config;
  try {
    config = loadSyncConfig(parsed.configPath);
  } catch {
    return { code: 2, stdout: '', stderr: '{"event":"config_invalid"}\n' };
  }
  const res = await runSync({ config, env, apply: parsed.apply, ...deps });
  return { code: res.ok ? 0 : 1, result: res, stdout: '', stderr: '' };
}

async function main() {
  const r = await runCli({ argv: process.argv.slice(2), env: process.env });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  if (r.code) process.exitCode = r.code;
}

const isEntry = process.argv[1] && (() => {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isEntry) await main();
