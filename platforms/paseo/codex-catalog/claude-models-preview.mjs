#!/usr/bin/env node
// Offline, read-only preview for a Claude model list update.
//
// This tool NEVER talks to a network, NEVER reads credentials and NEVER writes
// any file. It takes two local JSON snapshots supplied by the operator:
//   * a Paseo configuration snapshot containing a Claude provider's `models`;
//   * the raw JSON body of an Anthropic-style `/v1/models` response.
// It validates the upstream response strictly, computes the exact merged model
// list that a future sync could propose, and prints the resulting plan as JSON.
// Automatic daemon writes are deliberately deferred until their safety
// properties (config-drift detection, concurrent-write locking and crash
// recovery) are verified against a live instance; this tool only previews.
//
// Usage:
//   node claude-models-preview.mjs --config config.snapshot.json \
//        --upstream models.snapshot.json [--provider claude-cchp]
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MAX_MODELS = 200;
const MAX_ID_LEN = 100;
const GENERIC_ID_RE = /^[\x21-\x7E]{1,100}$/;
const CLAUDE_ID_RE = /^claude-[a-z0-9](?:[a-z0-9._-]{0,91}[a-z0-9])?$/;

function cleanLabel(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > 0 && s.length <= 80 ? s : '';
}

export function fallbackLabel(id) {
  const tail = id.replace(/^claude-/, '');
  const parts = tail.split('-').filter(Boolean).map((p) => (/^[a-z]/.test(p) ? p[0].toUpperCase() + p.slice(1) : p));
  let label = parts.join(' ');
  label = label.replace(/(\d) (\d)(?!\d)/g, '$1.$2');
  return label || id;
}

export function isClaudeId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= MAX_ID_LEN && CLAUDE_ID_RE.test(id);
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

// Validate a raw upstream snapshot. A complete response must explicitly state
// has_more=false; any missing/true value keeps the existing list untouched.
export function validateUpstream(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray(payload.data)) {
    return { ok: false, reason: 'invalid_payload' };
  }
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
    models.push({ id, label: cleanLabel(item.display_name) || fallbackLabel(id) });
  }
  if (models.length === 0) return { ok: false, reason: 'no_claude_models' };
  return { ok: true, models };
}

// Preview rows follow upstream order. Retain projected preferences, report
// missing IDs separately and derive labels for new IDs. The previous default is
// preserved when still present, otherwise the first Opus or first row.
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

// Comparison key only: never synthesizes or moves a default, so a real
// default/isDefault change shows up as a diff.
export function stableModels(models) {
  const out = [];
  for (const m of Array.isArray(models) ? models : []) {
    const c = canonicalModel(m);
    if (!c) continue;
    out.push(m.isDefault === true ? { ...c, isDefault: true } : c);
  }
  return JSON.stringify(out);
}

function validPreferences(row) {
  return row !== null && typeof row === 'object' && !Array.isArray(row)
    && (row.label === undefined || typeof row.label === 'string')
    && (row.description === undefined || typeof row.description === 'string')
    && (row.isDefault === undefined || typeof row.isDefault === 'boolean');
}

function validStoredModel(row) {
  if (!validPreferences(row) || !isClaudeId(row.id)) return false;
  if (row.thinkingOptions === undefined) return true;
  return Array.isArray(row.thinkingOptions) && row.thinkingOptions.every((option) =>
    validPreferences(option) && typeof option.id === 'string' && GENERIC_ID_RE.test(option.id));
}

export function previewProvider({ configSnapshot, upstreamSnapshot, providerId = 'claude-cchp' }) {
  // Accept real Paseo configs (agents.providers, optionally wrapped in config)
  // as well as the legacy snapshot shapes (config.providers / providers).
  const providers = configSnapshot?.agents?.providers
    ?? configSnapshot?.config?.agents?.providers
    ?? configSnapshot?.config?.providers
    ?? configSnapshot?.providers;
  const provider = providers && typeof providers === 'object' ? providers[providerId] : null;
  if (!provider || typeof provider !== 'object' || provider.extends !== 'claude') {
    return { mode: 'preview', provider: providerId, ok: false, action: 'reject', reason: 'provider_invalid' };
  }
  const existing = provider.models;
  if (!Array.isArray(existing) || !existing.every(validStoredModel)
      || new Set(existing.map((row) => row.id)).size !== existing.length
      || existing.filter((row) => row.isDefault === true).length > 1) {
    return { mode: 'preview', provider: providerId, ok: false, action: 'reject', reason: 'existing_models_invalid' };
  }
  const validated = validateUpstream(upstreamSnapshot);
  if (!validated.ok) {
    return { mode: 'preview', provider: providerId, ok: false, action: 'reject', reason: validated.reason };
  }
  const desired = mergeClaudeModels(existing, validated.models);
  // Preview only: report which existing rows would be dropped if applied.
  // This never writes or confirms a deletion; it highlights the risk for the
  // operator to inspect before any future write path exists.
  const changed = stableModels(existing) !== stableModels(desired);
  return {
    mode: 'preview',
    provider: providerId,
    ok: true,
    action: changed ? 'would_update' : 'unchanged',
    existingCount: existing.length,
    incomingCount: validated.models.length,
    proposedCount: desired.length,
    removed: existing.map((m) => m && m.id).filter((id) => typeof id === 'string' && !desired.some((d) => d.id === id)),
    added: desired.filter((d) => !existing.some((m) => m && m.id === d.id)).map((d) => d.id),
    models: desired,
    autoWriteDeferred: true,
  };
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const configPath = arg('--config');
  const upstreamPath = arg('--upstream');
  const providerId = arg('--provider') || 'claude-cchp';
  if (!configPath || !upstreamPath) {
    process.stderr.write('usage: claude-models-preview.mjs --config <snapshot.json> --upstream <models.json> [--provider <id>]\n');
    return 2;
  }
  let configSnapshot;
  let upstreamSnapshot;
  try {
    configSnapshot = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch {
    process.stdout.write(JSON.stringify({ mode: 'preview', provider: providerId, ok: false, action: 'reject', reason: 'config_snapshot_invalid' }) + '\n');
    return 1;
  }
  try {
    upstreamSnapshot = JSON.parse(readFileSync(upstreamPath, 'utf8'));
  } catch {
    process.stdout.write(JSON.stringify({ mode: 'preview', provider: providerId, ok: false, action: 'reject', reason: 'upstream_snapshot_invalid' }) + '\n');
    return 1;
  }
  const plan = previewProvider({ configSnapshot, upstreamSnapshot, providerId });
  process.stdout.write(JSON.stringify(plan) + '\n');
  return plan.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2)));
}
