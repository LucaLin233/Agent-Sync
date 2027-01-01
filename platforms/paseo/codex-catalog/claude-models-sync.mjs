#!/usr/bin/env node
// Optional, standalone Claude model catalog synchronizer for Paseo config files.
//
// One invocation runs one complete flow so it can be scheduled (cron/systemd
// timer): read the fixed sync config, optionally fetch the fixed HTTPS endpoint
// (or a local snapshot for offline tests), compute the merged provider models,
// and either print a summary (default preview) or atomically apply it when
// `--apply` is given. It never reads credentials and never follows redirects or
// sends authentication headers. For a real fetch the deployment trust source is
// the static installation module deployment-policy.mjs; offline snapshots and
// restore do not depend on it.
//
// This tool never deletes existing models: new upstream ids are appended and
// every existing row (including unknown fields and preferences) is preserved
// byte-for-byte. There is deliberately no prune/delete flag.
//
// Safety properties:
//   * preview by default; only `--apply` (or `--restore`) writes anything;
//   * `--snapshot <file>` reads an explicit offline response file; it may be
//     combined with `--apply`, but never with `--restore`;
//   * option values are parsed strictly: a following flag token is a missing
//     value, never a filename;
//   * CLI output is a summary only and never echoes the full model list or
//     unknown provider/config fields;
//   * only credential-free sync config and target config are accepted;
//   * the configured upstream must be HTTPS with no credentials, query or
//     fragment, so a rejected request never reaches the network;
//   * symlinks are refused for target, backup and lock paths; target/backup/lock
//     aliases pointing at the same file are refused;
//   * the target is read again before backup and again after backup; any drift
//     aborts without touching the target;
//   * an exclusive lock file (with this tool's marker) prevents overlapping
//     scheduled writers; any existing lock, live or stale, is treated as busy
//     and is never reclaimed or deleted automatically;
//   * the final UTF-8 output and restore backup are bounded by the same 4 MiB
//     target limit and an oversized result is rejected before any backup write;
//   * unknown JSON numbers that cannot round-trip through JavaScript are
//     rejected before writing to prevent precision loss during serialization;
//   * writes use a same-directory exclusive temp file, fsync, atomic rename and
//     read-back verification;
//   * failure recovery never overwrites content written by another writer;
//   * the original bytes are saved to a backup first, enabling `--restore`,
//     which reports success only after a real read-back match.
//
// Coordination limits (see README): the lock is cooperative and only covers
// this tool for the same target path. The Paseo daemon or other editors do not
// take this lock; drift checks catch changes made before them, but a writer
// racing after the final compare and before rename is not prevented. Do not
// edit the target config while a sync is applying.
//
// Usage:
//   node claude-models-sync.mjs --config <sync-config.json> [--snapshot <upstream.json>]
//   node claude-models-sync.mjs --config <sync-config.json> [--snapshot <upstream.json>] --apply
//   node claude-models-sync.mjs --config <sync-config.json> --restore
import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync,
  renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fallbackLabel, isClaudeId, validateUpstream } from './claude-models-preview.mjs';
import { TRUSTED_CLAUDE_SYNC_URLS } from './deployment-policy.mjs';

export const SYNC_CONFIG_KEYS = ['target', 'provider', 'upstream', 'timeoutMs', 'maxBytes', 'backup'];
const LOCK_TOOL = 'claude-models-sync';
const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_MAX_BYTES = 524288;
const MAX_BYTES_MIN = 256;
const MAX_BYTES_MAX = 4 * 1024 * 1024;
// Explicit finite timeout constants: configuration may only select one of
// these fixed budgets, never supply an arbitrary duration to a timer.
const ALLOWED_TIMEOUT_MS = new Set([3000, 5000, 8000, 15000, 30000]);
const PROVIDER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
// Deployment trust source for the upstream endpoint: a static, installation-
// maintained module (deployment-policy.mjs), never the environment or runtime
// configuration. Configuration may only assert an entry from this frozen list;
// the matched list entry itself is used as the fetch target.
function trustedUpstreamEntries() {
  return Array.isArray(TRUSTED_CLAUDE_SYNC_URLS) ? TRUSTED_CLAUDE_SYNC_URLS : [];
}

function validateTrustedEntry(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, reason: 'upstream_trust_invalid' };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'upstream_trust_invalid' };
  if (url.search !== '' || value.includes('?')) return { ok: false, reason: 'upstream_trust_invalid' };
  if (url.username !== '' || url.password !== '') return { ok: false, reason: 'upstream_trust_invalid' };
  if (value.includes('#')) return { ok: false, reason: 'upstream_trust_invalid' };
  return { ok: true, url: value };
}

function matchTrustedUpstream(configured) {
  const entries = trustedUpstreamEntries();
  let sawEntry = false;
  for (const trustedUrl of entries) {
    if (typeof trustedUrl !== 'string' || trustedUrl === '') continue;
    sawEntry = true;
    if (trustedUrl === configured) {
      // Return the policy list's own literal, never the configured value.
      return validateTrustedEntry(trustedUrl);
    }
  }
  return sawEntry
    ? { ok: false, reason: 'upstream_not_trusted' }
    : { ok: false, reason: 'upstream_trust_missing' };
}

function result(action, ok, extra = {}) {
  return { mode: 'sync', action, ok, ...extra };
}

function hashBytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function isPositiveInt(value) {
  return Number.isInteger(value) && value > 0;
}

// Credential-free configuration: reject keys that look like secret material
// anywhere in the parsed document, and env entries whose names are credentials.
export function findCredentialLike(value, path = '$') {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = findCredentialLike(value[i], `${path}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  for (const [key, child] of Object.entries(value)) {
    const childPath = `${path}.${key}`;
    if (/(?:^|[_-])(?:api[_-]?key|secret|password|passwd|token|authorization|credential|private[_-]?key)(?:$|[_-])/i.test(key)
      || /^(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|client[_-]?secret|private[_-]?key)/i.test(key)) {
      return childPath;
    }
    if (key === 'env' && child && typeof child === 'object' && !Array.isArray(child)) {
      for (const envKey of Object.keys(child)) {
        if (/(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|AUTH|CREDENTIAL)/i.test(envKey)) return `${childPath}.${envKey}`;
      }
    }
    const hit = findCredentialLike(child, childPath);
    if (hit) return hit;
  }
  return null;
}

function normalizedPath(path) {
  try {
    return join(realpathSync(dirname(path)), basename(path));
  } catch {
    return path;
  }
}

function pathStat(path) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

function isSymlink(path) {
  const stat = pathStat(path);
  return Boolean(stat && stat.isSymbolicLink());
}

export function validateSyncConfig(raw, { requireTrusted = true } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'sync_config_invalid' };
  if (findCredentialLike(raw)) return { ok: false, reason: 'sync_config_credentials_not_allowed' };
  for (const key of Object.keys(raw)) {
    if (!SYNC_CONFIG_KEYS.includes(key)) return { ok: false, reason: 'sync_config_unknown_field' };
  }
  if (typeof raw.target !== 'string' || !isAbsolute(raw.target)) {
    return { ok: false, reason: 'target_invalid' };
  }
  if (typeof raw.provider !== 'string' || !PROVIDER_ID_RE.test(raw.provider)) {
    return { ok: false, reason: 'provider_invalid_config' };
  }
  if (typeof raw.upstream !== 'string') return { ok: false, reason: 'upstream_invalid' };
  let url;
  try {
    url = new URL(raw.upstream);
  } catch {
    return { ok: false, reason: 'upstream_invalid' };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'upstream_https_required' };
  if (url.search !== '' || raw.upstream.includes('?')) return { ok: false, reason: 'upstream_query_forbidden' };
  if (url.username !== '' || url.password !== '') return { ok: false, reason: 'upstream_userinfo_forbidden' };
  if (raw.upstream.includes('#')) return { ok: false, reason: 'upstream_fragment_forbidden' };
  if (requireTrusted) {
    const trusted = matchTrustedUpstream(raw.upstream);
    if (!trusted.ok) return trusted;
  }
  if (raw.timeoutMs !== undefined
    && (!isPositiveInt(raw.timeoutMs) || !ALLOWED_TIMEOUT_MS.has(raw.timeoutMs))) {
    return { ok: false, reason: 'timeout_invalid' };
  }
  if (raw.maxBytes !== undefined
    && (!isPositiveInt(raw.maxBytes) || raw.maxBytes < MAX_BYTES_MIN || raw.maxBytes > MAX_BYTES_MAX)) {
    return { ok: false, reason: 'max_bytes_invalid' };
  }
  let backup = `${raw.target}.bak`;
  if (raw.backup !== undefined) {
    if (typeof raw.backup !== 'string' || !isAbsolute(raw.backup)) return { ok: false, reason: 'backup_invalid' };
    if (raw.backup === raw.target) return { ok: false, reason: 'backup_invalid' };
    backup = raw.backup;
  }
  const lock = `${raw.target}.lock`;
  // Reject symlinks at any of the three write paths.
  for (const path of [raw.target, backup, lock]) {
    if (isSymlink(path)) return { ok: false, reason: 'path_symlink_forbidden' };
  }
  // Reject path aliases: target, backup and lock must be three distinct files.
  const paths = [raw.target, backup, lock].map(normalizedPath);
  if (new Set(paths).size !== 3) return { ok: false, reason: 'path_alias_forbidden' };
  // Reject existing hard links: any two of target/backup/lock sharing an inode.
  const fileStats = [raw.target, backup, lock].map(pathStat);
  for (let i = 0; i < fileStats.length; i += 1) {
    const a = fileStats[i];
    if (!a || !a.isFile()) continue;
    for (let j = i + 1; j < fileStats.length; j += 1) {
      const b = fileStats[j];
      if (b && b.isFile() && b.dev === a.dev && b.ino === a.ino) {
        return { ok: false, reason: 'path_alias_forbidden' };
      }
    }
  }
  if (backup === lock) return { ok: false, reason: 'path_alias_forbidden' };
  return {
    ok: true,
    config: {
      target: raw.target,
      provider: raw.provider,
      upstream: raw.upstream,
      timeoutMs: raw.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxBytes: raw.maxBytes ?? DEFAULT_MAX_BYTES,
      backup,
      lock,
    },
  };
}

function validPreferenceFields(row) {
  return row !== null && typeof row === 'object' && !Array.isArray(row)
    && (row.label === undefined || typeof row.label === 'string')
    && (row.description === undefined || typeof row.description === 'string')
    && (row.isDefault === undefined || typeof row.isDefault === 'boolean');
}

function validStoredModel(row) {
  if (!validPreferenceFields(row) || !isClaudeId(row.id)) return false;
  if (row.thinkingOptions === undefined) return true;
  return Array.isArray(row.thinkingOptions) && row.thinkingOptions.every((option) =>
    validPreferenceFields(option) && typeof option.id === 'string'
    && /^[\x21-\x7E]{1,100}$/.test(option.id));
}

// Locate the provider container across real Paseo configs (`agents.providers`,
// nested under `config`) and legacy snapshots (`config.providers`,
// `providers`). The same lookup is used for planning and for writing back.
function findProvidersContainer(document) {
  const candidates = [
    document?.agents?.providers,
    document?.config?.agents?.providers,
    document?.config?.providers,
    document?.providers,
  ];
  for (const providers of candidates) {
    if (providers && typeof providers === 'object' && !Array.isArray(providers)) return providers;
  }
  return null;
}

export function locateProvider(document, providerId) {
  const providers = findProvidersContainer(document);
  if (!providers) return { ok: false, reason: 'providers_missing' };
  const provider = providers[providerId];
  if (!provider || typeof provider !== 'object' || Array.isArray(provider)) {
    return { ok: false, reason: 'provider_invalid' };
  }
  if (provider.extends !== 'claude') return { ok: false, reason: 'provider_invalid' };
  if (!Array.isArray(provider.models)) return { ok: false, reason: 'existing_models_invalid' };
  if (!provider.models.every(validStoredModel)) return { ok: false, reason: 'existing_models_invalid' };
  const ids = provider.models.map((row) => row.id);
  if (new Set(ids).size !== ids.length) return { ok: false, reason: 'existing_models_invalid' };
  if (provider.models.filter((row) => row.isDefault === true).length > 1) {
    return { ok: false, reason: 'existing_models_invalid' };
  }
  return { ok: true, providers, provider };
}

// Keep every existing row (including unknown fields and preferences) and append
// upstream ids not seen before, in upstream order. Existing rows are never
// deleted and the previous default is never moved.
export function mergeProviderModels(existing, incoming) {
  const existingById = new Map(existing.map((m) => [m.id, m]));
  const rows = existing.slice();
  const added = [];
  for (const model of incoming) {
    if (existingById.has(model.id)) continue;
    const row = { id: model.id, label: model.label || fallbackLabel(model.id) };
    rows.push(row);
    existingById.set(model.id, row);
    added.push(model.id);
  }
  return { rows, added };
}

function summarizePlan(providerId, existing, incoming, merged) {
  return {
    mode: 'sync',
    provider: providerId,
    ok: true,
    action: JSON.stringify(existing) !== JSON.stringify(merged.rows) ? 'would_update' : 'unchanged',
    existingCount: existing.length,
    incomingCount: incoming.length,
    proposedCount: merged.rows.length,
    added: merged.added,
    removed: [],
  };
}

export function planSync({ configDocument, providerId, upstreamPayload }) {
  const located = locateProvider(configDocument, providerId);
  if (!located.ok) {
    return result('reject', false, { provider: providerId, reason: located.reason });
  }
  const validated = validateUpstream(upstreamPayload);
  if (!validated.ok) {
    return result('reject', false, { provider: providerId, reason: validated.reason });
  }
  const existing = located.provider.models;
  const merged = mergeProviderModels(existing, validated.models);
  return { ...summarizePlan(providerId, existing, validated.models, merged), models: merged.rows };
}

// CLI output: summary only. Never echo full model rows or unknown fields.
export function summarizeOutcome(outcome) {
  if (!outcome || typeof outcome !== 'object') return { mode: 'sync', ok: false, action: 'reject', reason: 'internal_error' };
  const summary = {};
  for (const key of ['mode', 'action', 'ok', 'provider', 'reason', 'existingCount', 'incomingCount',
    'proposedCount', 'added', 'removed', 'applied', 'restored', 'targetState', 'backupWritten']) {
    if (outcome[key] !== undefined) summary[key] = outcome[key];
  }
  return summary;
}

const JSON_NUMBER_RE = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

// Normalize a JSON number literal to a canonical decimal-exponent form so two
// spellings can be compared for exact numeric value (not formatting).
function canonicalJsonNumber(token) {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token);
  if (!match) return null;
  const sign = match[1];
  let digits = match[2] + (match[3] ?? '');
  const fractionLength = match[3] ? match[3].length : 0;
  let exponent = Number(match[4] ?? 0) - fractionLength;
  // Strip leading and trailing zeros with explicit loops instead of regexes,
  // so arbitrarily long numeric literals are processed in linear time without
  // backtracking on runs of zeros.
  let begin = 0;
  while (begin < digits.length && digits[begin] === '0') begin += 1;
  let finish = digits.length;
  while (finish > begin && digits[finish - 1] === '0') finish -= 1;
  if (begin === finish) return `${sign}0e0`;
  exponent += digits.length - finish;
  return `${sign}${digits.slice(begin, finish)}e${exponent}`;
}

function isLosslessJsonNumber(token) {
  const value = Number(token);
  if (!Number.isFinite(value)) return false;
  const source = canonicalJsonNumber(token);
  const roundTrip = canonicalJsonNumber(JSON.stringify(value));
  return source !== null && roundTrip !== null && source === roundTrip;
}

// Find the first JSON number literal whose value changes when parsed and
// re-serialized (large integers, high-precision decimals, overflow to
// Infinity). Only call after JSON.parse succeeded, so the input is valid JSON.
export function findLossyJsonNumber(text) {
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '-' || (ch >= '0' && ch <= '9')) {
      JSON_NUMBER_RE.lastIndex = i;
      const match = JSON_NUMBER_RE.exec(text);
      if (match) {
        if (!isLosslessJsonNumber(match[0])) return match[0];
        i += match[0].length - 1;
      }
    }
  }
  return null;
}

function parseJsonBytes(bytes, reason) {
  const text = bytes.toString('utf8');
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, reason };
  }
}

async function loadUpstream(config, snapshotPath, fetchImpl = fetch) {
  if (snapshotPath) {
    let fd = -1;
    let bytes;
    try {
      fd = openSync(snapshotPath, constants.O_RDONLY | constants.O_NOFOLLOW);
      const stat = fstatSync(fd);
      if (!stat.isFile()) return { ok: false, reason: 'snapshot_unreadable' };
      if (stat.size > config.maxBytes) return { ok: false, reason: 'snapshot_too_large' };
      bytes = readFileSync(fd);
    } catch {
      return { ok: false, reason: 'snapshot_unreadable' };
    } finally {
      if (fd >= 0) { try { closeSync(fd); } catch {} }
    }
    const parsed = parseJsonBytes(bytes, 'snapshot_invalid');
    return parsed.ok ? { ok: true, payload: parsed.value } : parsed;
  }
  // Fetch only the deployment-trusted endpoint from the static policy list;
  // the configured URL is compared for an exact match and is never used as a
  // fetch target or fallback.
  const trusted = matchTrustedUpstream(config.upstream);
  if (!trusted.ok) return { ok: false, reason: trusted.reason };
  let response;
  try {
    response = await fetchImpl(trusted.url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(config.timeoutMs),
    });
  } catch (error) {
    return { ok: false, reason: error?.name === 'TimeoutError' ? 'upstream_timeout' : 'upstream_unavailable' };
  }
  try {
    if (!response.ok) {
      try { await response.body?.cancel(); } catch {}
      return { ok: false, reason: 'upstream_http_error' };
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > config.maxBytes) {
        try { await response.body?.cancel(); } catch {}
        return { ok: false, reason: 'upstream_too_large' };
      }
      chunks.push(chunk);
    }
    const parsed = parseJsonBytes(Buffer.concat(chunks), 'upstream_invalid');
    return parsed.ok ? { ok: true, payload: parsed.value } : parsed;
  } catch (error) {
    return { ok: false, reason: error?.name === 'TimeoutError' || error?.name === 'AbortError'
      ? 'upstream_timeout' : 'upstream_invalid' };
  }
}

const MAX_TARGET_BYTES = 4 * 1024 * 1024;

function readTarget(target) {
  let fd = -1;
  try {
    fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { ok: false, reason: 'target_unreadable' };
    if (stat.size > MAX_TARGET_BYTES) return { ok: false, reason: 'target_too_large' };
    const bytes = readFileSync(fd);
    return { ok: true, bytes, mode: stat.mode & 0o777, sha256: hashBytes(bytes) };
  } catch {
    return { ok: false, reason: 'target_unreadable' };
  } finally {
    if (fd >= 0) { try { closeSync(fd); } catch {} }
  }
}

function targetDocumentForPlan(configDocument, providerId, rows) {
  const clone = structuredClone(configDocument);
  const providers = findProvidersContainer(clone);
  providers[providerId].models = rows;
  return clone;
}

// Write bytes atomically to `path` using a same-directory exclusive temp file,
// fsync and rename. Only ever removes the exact temp file this call created.
export function atomicWrite(path, text, mode) {
  const dir = dirname(path);
  const temp = join(dir, `.${basename(path)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  let fd = -1;
  let tempIdentity = null;
  try {
    fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, mode ?? 0o600);
    const info = fstatSync(fd);
    tempIdentity = { dev: info.dev, ino: info.ino };
    writeFileSync(fd, text, 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    fd = -1;
    renameSync(temp, path);
  } catch (error) {
    if (fd >= 0) { try { closeSync(fd); } catch {} }
    // Remove only the exact temp file this call created exclusively; never
    // unlink a pre-existing path whose O_EXCL creation failed, and never unlink
    // a path that has since been replaced by another writer.
    if (tempIdentity) {
      try {
        const current = lstatSync(temp);
        if (current.isFile() && !current.isSymbolicLink()
          && current.dev === tempIdentity.dev && current.ino === tempIdentity.ino) {
          unlinkSync(temp);
        }
      } catch {}
    }
    throw error;
  }
}

function tryCreateLock(lockPath, target) {
  let fd;
  try {
    fd = openSync(lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  } catch (error) {
    if (error?.code === 'EEXIST') return { ok: false, reason: 'lock_busy' };
    return { ok: false, reason: 'lock_failed' };
  }
  // Keep the descriptor open and bound to the inode we created so the release
  // check can compare identity even if the path is replaced. Only a lock this
  // call actually created is ever removed on failure.
  let identity;
  try {
    const info = fstatSync(fd);
    identity = { dev: info.dev, ino: info.ino };
    writeFileSync(fd, JSON.stringify({
      tool: LOCK_TOOL, pid: process.pid, target: normalizedPath(target), startedAt: new Date().toISOString(),
    }) + '\n');
    fsyncSync(fd);
  } catch {
    try { closeSync(fd); } catch {}
    try {
      const current = lstatSync(lockPath);
      if (identity && current.dev === identity.dev && current.ino === identity.ino) unlinkSync(lockPath);
    } catch {}
    return { ok: false, reason: 'lock_failed' };
  }
  const owned = () => {
    const current = pathStat(lockPath);
    return current?.isFile() && current.dev === identity.dev && current.ino === identity.ino;
  };
  return {
    ok: true,
    owned,
    // Release only if the path still points at the exact inode this run
    // created; a replaced path belongs to someone else and is left alone.
    release: () => {
      if (owned()) { try { unlinkSync(lockPath); } catch {} }
      try { closeSync(fd); } catch {}
    },
  };
}

function acquireLock(target, lockPath) {
  // Never inspect-and-delete or reclaim an existing lock automatically: two
  // processes racing over the same stale lock could otherwise delete a lock
  // that the other just created. Any existing path is busy; the operator must
  // stop the scheduler, confirm no sync process is running, then remove it.
  const attempt = tryCreateLock(lockPath, target);
  if (!attempt.ok) return { ok: false, reason: attempt.reason };
  return attempt;
}

// After a write attempt fails, only undo content that is still exactly what
// this run wrote. Content from any other writer is never overwritten, and
// restoration is reported only after a successful read-back.
function recoverOwnWrite({ config, initial, wroteHash, write, read }) {
  const current = read(config.target);
  if (!current.ok) return { targetState: 'unknown', restored: false };
  if (current.sha256 === initial.sha256) return { targetState: 'original', restored: false };
  if (current.sha256 !== wroteHash) return { targetState: 'diverged', restored: false };
  try {
    write(config.target, initial.bytes.toString('utf8'), initial.mode);
  } catch {
    return { targetState: 'unknown', restored: false };
  }
  const check = read(config.target);
  if (check.ok && check.sha256 === initial.sha256) return { targetState: 'restored', restored: true };
  return { targetState: 'unknown', restored: false };
}

export async function runSync({
  syncConfig, apply = false, restore = false, snapshotPath = null,
  write = atomicWrite, read = readTarget, fetchImpl = fetch,
}) {
  // Only a remote fetch needs the deployment trust source; offline snapshots
  // and backup restore stay independent of the environment.
  const requireTrusted = !restore && !snapshotPath;
  const validated = validateSyncConfig(syncConfig, { requireTrusted });
  if (!validated.ok) return result('reject', false, { reason: validated.reason });
  const config = validated.config;
  if (restore && apply) return result('reject', false, { reason: 'restore_conflicts_with_apply', provider: config.provider });
  if (restore && snapshotPath) return result('reject', false, { reason: 'restore_conflicts_with_snapshot', provider: config.provider });
  // Refuse before doing anything if any write path became a symlink after validation.
  for (const path of [config.target, config.backup, config.lock]) {
    if (isSymlink(path)) return result('reject', false, { reason: 'path_symlink_forbidden', provider: config.provider });
  }

  let lock = null;
  if (apply || restore) {
    lock = acquireLock(config.target, config.lock);
    if (!lock.ok) return result('reject', false, { reason: lock.reason, provider: config.provider });
  }
  try {
    if (restore) {
      if (isSymlink(config.backup)) {
        return result('reject', false, { reason: 'path_symlink_forbidden', provider: config.provider });
      }
      let backupBytes;
      let backupFd = -1;
      try {
        backupFd = openSync(config.backup, constants.O_RDONLY | constants.O_NOFOLLOW);
        const backupStat = fstatSync(backupFd);
        if (!backupStat.isFile()) {
          return result('reject', false, { reason: 'backup_unreadable', provider: config.provider });
        }
        if (backupStat.size > MAX_TARGET_BYTES) {
          return result('reject', false, { reason: 'backup_too_large', provider: config.provider });
        }
        backupBytes = readFileSync(backupFd);
      } catch {
        return result('reject', false, { reason: 'backup_unreadable', provider: config.provider });
      } finally {
        if (backupFd >= 0) { try { closeSync(backupFd); } catch {} }
      }
      if (backupBytes.length > MAX_TARGET_BYTES) {
        return result('reject', false, { reason: 'backup_too_large', provider: config.provider });
      }
      const backupJson = parseJsonBytes(backupBytes, 'backup_invalid');
      if (!backupJson.ok) return result('reject', false, { reason: backupJson.reason, provider: config.provider });
      if (findCredentialLike(backupJson.value)) {
        return result('reject', false, { reason: 'target_credentials_not_allowed', provider: config.provider });
      }
      const located = locateProvider(backupJson.value, config.provider);
      if (!located.ok) return result('reject', false, { reason: located.reason, provider: config.provider });
      // Never restore onto an unreadable or credential-bearing target.
      const current = read(config.target);
      if (!current.ok) {
        return result('reject', false, { reason: 'target_unreadable', provider: config.provider });
      }
      const currentJson = parseJsonBytes(current.bytes, 'target_invalid');
      if (!currentJson.ok) return result('reject', false, { reason: currentJson.reason, provider: config.provider });
      if (findCredentialLike(currentJson.value)) {
        return result('reject', false, { reason: 'target_credentials_not_allowed', provider: config.provider });
      }
      if (!lock.owned()) return result('reject', false, { reason: 'lock_lost' });
      try {
        write(config.target, backupBytes.toString('utf8'), current.mode);
      } catch {
        return result('reject', false, { reason: 'restore_write_failed', provider: config.provider });
      }
      // Restore is reported successful only on a real read-back match.
      const verify = read(config.target);
      if (!verify.ok || verify.sha256 !== hashBytes(backupBytes)) {
        return result('reject', false, { reason: 'restore_verify_failed', provider: config.provider });
      }
      return result('restored', true, { provider: config.provider, restored: true });
    }

    const initial = read(config.target);
    if (!initial.ok) return result('reject', false, { reason: initial.reason, provider: config.provider });
    const targetJson = parseJsonBytes(initial.bytes, 'target_invalid');
    if (!targetJson.ok) return result('reject', false, { reason: targetJson.reason, provider: config.provider });
    if (findLossyJsonNumber(initial.bytes.toString('utf8')) !== null) {
      return result('reject', false, { reason: 'target_number_not_lossless', provider: config.provider });
    }
    if (findCredentialLike(targetJson.value)) {
      return result('reject', false, { reason: 'target_credentials_not_allowed', provider: config.provider });
    }
    const beforeLocate = locateProvider(targetJson.value, config.provider);
    if (!beforeLocate.ok) return result('reject', false, { reason: beforeLocate.reason, provider: config.provider });

    const upstream = await loadUpstream(config, snapshotPath, fetchImpl);
    if (!upstream.ok) return result('reject', false, { reason: upstream.reason, provider: config.provider });
    const plan = planSync({ configDocument: targetJson.value, providerId: config.provider, upstreamPayload: upstream.payload });
    if (!plan.ok) return plan;
    const { models, ...planSummary } = plan;
    if (!apply || planSummary.action === 'unchanged') {
      return { ...planSummary, mode: apply ? 'apply' : 'preview', ...(apply ? { applied: false } : {}) };
    }

    const nextDocument = targetDocumentForPlan(targetJson.value, config.provider, models);
    const newText = JSON.stringify(nextDocument, null, 2) + '\n';
    // The target reader rejects files larger than 4 MiB; never replace the
    // target with output that could not be read back (and therefore could not
    // be recovered/restored by this tool). Reject before writing the backup.
    if (Buffer.byteLength(newText, 'utf8') > MAX_TARGET_BYTES) {
      return result('reject', false, { reason: 'target_too_large', provider: config.provider });
    }
    const newHash = hashBytes(Buffer.from(newText, 'utf8'));

    // Drift check #1: before touching backup or target.
    const drift = read(config.target);
    if (!drift.ok) return result('reject', false, { reason: 'target_drift', provider: config.provider });
    if (drift.sha256 !== initial.sha256) {
      return result('reject', false, { reason: 'target_drift', provider: config.provider });
    }

    if (!lock.owned()) return result('reject', false, { reason: 'lock_lost' });
    // Backup exact previous bytes before replacing; target itself is untouched.
    if (isSymlink(config.backup) || isSymlink(config.target)) {
      return result('reject', false, { reason: 'path_symlink_forbidden', provider: config.provider });
    }
    try {
      write(config.backup, initial.bytes.toString('utf8'), 0o600);
    } catch {
      return result('reject', false, { reason: 'backup_write_failed', provider: config.provider });
    }

    // Drift check #2: after backup and immediately before replacing the target.
    const drift2 = read(config.target);
    if (!drift2.ok || drift2.sha256 !== initial.sha256) {
      // The backup already exists at this point; table it as written so the
      // summary does not imply nothing changed on disk.
      return result('reject', false, { reason: 'target_drift', provider: config.provider, backupWritten: true });
    }

    try {
      if (!lock.owned()) return result('reject', false, { reason: 'lock_lost', backupWritten: true });
      write(config.target, newText, initial.mode);
    } catch {
      const recovery = recoverOwnWrite({ config, initial, wroteHash: newHash, write, read });
      return result('reject', false, {
        reason: 'write_failed', provider: config.provider, targetState: recovery.targetState, restored: recovery.restored,
      });
    }

    // Post-write verification: read back what is actually on disk now.
    const verify = read(config.target);
    if (!verify.ok) {
      // Cannot safely inspect; do not overwrite a possibly concurrent writer.
      return result('reject', false, {
        reason: 'verify_failed', provider: config.provider, targetState: 'unknown', restored: false,
      });
    }
    if (verify.sha256 !== newHash) {
      // Someone else changed the file after our rename: never overwrite them.
      return result('reject', false, {
        reason: 'target_drift', provider: config.provider, targetState: 'diverged', restored: false,
      });
    }
    const verifiedDoc = parseJsonBytes(verify.bytes, 'verify_failed');
    if (!verifiedDoc.ok) {
      const recovery = recoverOwnWrite({ config, initial, wroteHash: newHash, write, read });
      return result('reject', false, {
        reason: 'verify_failed', provider: config.provider, targetState: recovery.targetState, restored: recovery.restored,
      });
    }
    return { ...planSummary, mode: 'apply', action: 'updated', applied: true };
  } finally {
    lock?.release();
  }
}

const USAGE = 'usage: claude-models-sync.mjs --config <sync.json> [--snapshot <file>] [--apply | --restore]\n';

async function main(argv) {
  const allowed = new Set(['--config', '--snapshot', '--apply', '--restore']);
  const values = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!allowed.has(token) || values.has(token)) {
      process.stderr.write(USAGE);
      return 2;
    }
    if (token === '--config' || token === '--snapshot') {
      const value = argv[i + 1];
      // A following flag is a missing value, not a filename: `--snapshot --apply`
      // must never be read as a snapshot file literally named `--apply`.
      if (value === undefined || value === '' || value.startsWith('--')) {
        process.stderr.write(USAGE);
        return 2;
      }
      values.set(token, value);
      i += 1;
    } else {
      values.set(token, true);
    }
  }
  const configPath = values.get('--config');
  const snapshotPath = values.get('--snapshot') ?? null;
  if (!configPath) {
    process.stderr.write(USAGE);
    return 2;
  }
  let syncConfig;
  try {
    syncConfig = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch {
    process.stdout.write(JSON.stringify(result('reject', false, { reason: 'sync_config_invalid' })) + '\n');
    return 1;
  }
  const outcome = await runSync({
    syncConfig,
    apply: values.get('--apply') === true,
    restore: values.get('--restore') === true,
    snapshotPath,
  });
  process.stdout.write(JSON.stringify(summarizeOutcome(outcome)) + '\n');
  return outcome.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main(process.argv.slice(2)));
}
