#!/usr/bin/env node
// Codex model catalog bridge.
//
// One loopback listener serves a small, fixed set of catalog routes. Every route
// has its own fixed upstream and its own metadata/tier configuration, so two
// gateways never share discovered models or capability claims.
//
// Security properties, deliberate — do not relax:
//   * binds a loopback address only; any other bind address is refused at startup;
//   * serves GET on an exact configured path only; other methods and paths are
//     rejected before any outbound request is made;
//   * requires a caller Bearer and forwards it only to that route's configured
//     upstreams. The token is never logged, stored or echoed back;
//   * never uses a caller-supplied destination, query value or header. Only the
//     configured upstream URL is fetched, always with `redirect: 'error'`;
//   * every hop is time-limited and every body is size-limited.
//
// Usage: node catalog-server.mjs [--config /path/to/catalog.json]
//        CATALOG_CONFIG=/path/to/catalog.json node catalog-server.mjs
import http from 'node:http';
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, sep } from 'node:path';

const GENERIC_INSTRUCTIONS =
  'You are a coding agent. Work directly in the shared workspace with the user, follow the client tool instructions and repository conventions.';

// Codex rejects a catalog whose ids are not printable ASCII without spaces.
const ID_RE = /^[\x21-\x7E]{1,200}$/;
const LOOPBACK_LISTEN_HOSTS = new Set(['127.0.0.1', '::1']);
// WHATWG URL keeps the brackets on an IPv6 hostname, so the upstream check
// needs the bracketed form that the listen check must not use.
const LOOPBACK_UPSTREAM_HOSTS = new Set(['127.0.0.1', '[::1]']);
// Optional model-family filter, enabled per route. Both patterns also match
// namespaced ids such as `vendor/claude-x` or `text-embedding-3-small`.
const CLAUDE_FAMILY_RE = /(^|[/.:_-])claude([/.:_-]|$)/i;
const EMBEDDING_FAMILY_RE = /(^|[/.:_-])embeddings?([/.:_-]|$)/i;
// Reasoning levels Codex can represent. Only these are copied from the
// optional native catalog; anything else in an upstream body is ignored.
const REASONING_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
const NATIVE_LEVELS_MAX = 16;
const NATIVE_MODELS_MAX = 2000;

const DEFAULTS = {
  listen: { host: '127.0.0.1', port: 18923 },
  limits: {
    upstreamTimeoutMs: 4000,
    metadataTimeoutMs: 1200,
    supplementTimeoutMs: 2500,
    nativeCatalogTimeoutMs: 2500,
    totalBudgetMs: 4500,
    maxBodyBytes: 524288,
    maxMetadataBytes: 131072,
    maxModels: 200,
  },
};

function fatal(message) {
  console.error(JSON.stringify({ event: 'config_invalid', error: message }));
  process.exit(2);
}

function isPositiveInt(value) {
  return Number.isInteger(value) && value > 0;
}

// https everywhere; plain http only towards a loopback literal, which keeps the
// offline tests hermetic without opening a production seam. Any fixed query has
// to live in this single validated URL, so nothing is assembled by hand later.
// Embedded credentials are refused: the caller Bearer is the only auth source.
function checkUpstream(url, label) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    fatal(`${label}: not a valid URL`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    fatal(`${label}: userinfo in the URL is not allowed`);
  }
  // A fragment is never sent upstream; accepting one would only hide a typo in
  // the fixed path or query.
  if (parsed.hash !== '') fatal(`${label}: fragments are not allowed`);
  if (parsed.protocol === 'https:') return parsed.toString();
  if (parsed.protocol === 'http:' && LOOPBACK_UPSTREAM_HOSTS.has(parsed.hostname)) return parsed.toString();
  fatal(`${label}: only https, or http towards loopback, is allowed`);
}

// Unknown keys are refused rather than ignored: a typo such as `query` or
// `url` next to a fixed URL would otherwise look accepted while doing nothing.
function checkKeys(object, allowed, label) {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) fatal(`${label}.${key}: unknown field`);
  }
}

function checkIdList(list, label) {
  if (!Array.isArray(list) || list.length === 0) fatal(`${label}: expected a non-empty array`);
  for (const id of list) {
    if (typeof id !== 'string' || !ID_RE.test(id)) fatal(`${label}: invalid model id`);
  }
  return [...list];
}

function checkLevels(levels, label) {
  if (!Array.isArray(levels)) fatal(`${label}: expected an array`);
  return levels.map((level, index) => {
    if (!level || typeof level !== 'object') fatal(`${label}: each level must be an object`);
    checkKeys(level, ['effort', 'description'], `${label}[${index}]`);
    if (typeof level.effort !== 'string' || typeof level.description !== 'string') {
      fatal(`${label}: each level needs effort and description`);
    }
    return { effort: level.effort, description: level.description };
  });
}

function checkTiers(tiers, label) {
  if (!Array.isArray(tiers)) fatal(`${label}: expected an array`);
  return tiers.map((tier, index) => {
    if (!tier || typeof tier !== 'object') fatal(`${label}: each tier must be an object`);
    checkKeys(tier, ['id', 'name', 'description'], `${label}[${index}]`);
    if (typeof tier.id !== 'string' || typeof tier.name !== 'string') {
      fatal(`${label}: each tier needs id and name`);
    }
    if (tier.description !== undefined && typeof tier.description !== 'string') {
      fatal(`${label}: tier description must be a string`);
    }
    // Codex schema types description as a string; an omitted one becomes "".
    return { id: tier.id, name: tier.name, description: tier.description ?? '' };
  });
}

function normalizeModelOverride(raw, label) {
  if (!raw || typeof raw !== 'object') fatal(`${label}: expected an object`);
  checkKeys(raw, ['description', 'reasoningLevels', 'defaultReasoningLevel', 'serviceTiers',
    'additionalSpeedTiers', 'defaultServiceTier'], label);
  const out = {};
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string') fatal(`${label}.description: expected a string`);
    out.description = raw.description;
  }
  if (raw.reasoningLevels !== undefined) out.reasoningLevels = checkLevels(raw.reasoningLevels, `${label}.reasoningLevels`);
  if (raw.defaultReasoningLevel !== undefined) {
    if (typeof raw.defaultReasoningLevel !== 'string') fatal(`${label}.defaultReasoningLevel: expected a string`);
    out.defaultReasoningLevel = raw.defaultReasoningLevel;
  }
  if (raw.serviceTiers !== undefined) out.serviceTiers = checkTiers(raw.serviceTiers, `${label}.serviceTiers`);
  if (raw.additionalSpeedTiers !== undefined) {
    const speed = raw.additionalSpeedTiers;
    if (!Array.isArray(speed) || speed.some((entry) => typeof entry !== 'string')) {
      fatal(`${label}.additionalSpeedTiers: expected an array of strings`);
    }
    out.additionalSpeedTiers = speed;
  }
  if (raw.defaultServiceTier !== undefined) {
    if (typeof raw.defaultServiceTier !== 'string') fatal(`${label}.defaultServiceTier: expected a string`);
    out.defaultServiceTier = raw.defaultServiceTier;
  }
  return out;
}

function normalizeRoute(path, raw, limits) {
  if (path[0] !== '/') fatal(`route ${path}: path must start with /`);
  // The route key is matched against req.url's path only, so a query or
  // fragment in the key could never match. Refuse it instead of serving a
  // route that silently never responds.
  if (path.includes('?') || path.includes('#')) {
    fatal(`route ${path}: route key must not contain ? or #`);
  }
  if (!raw || typeof raw !== 'object') fatal(`route ${path}: expected an object`);
  checkKeys(raw, ['gatewayLabel', 'upstream', 'inheritBaseTiers', 'models', 'metadata', 'supplement',
    'nativeCatalog', 'modelFilter'], `route ${path}`);
  if (typeof raw.gatewayLabel !== 'string' || raw.gatewayLabel === '') {
    fatal(`route ${path}: gatewayLabel is required`);
  }
  const route = {
    path,
    gatewayLabel: raw.gatewayLabel,
    upstream: checkUpstream(raw.upstream, `route ${path}.upstream`),
    // Off by default: a gateway must not publish the bundled catalog's speed
    // tiers for a model that exists in both unless the operator opts in with
    // upstream evidence. Templates like context window still flow through.
    inheritBaseTiers: raw.inheritBaseTiers === true,
    models: {},
    metadata: null,
    supplement: null,
    nativeCatalog: null,
    modelFilter: { excludeClaude: false, excludeEmbedding: false },
    limits,
  };
  if (raw.models !== undefined) {
    if (!raw.models || typeof raw.models !== 'object') fatal(`route ${path}.models: expected an object`);
    for (const [id, value] of Object.entries(raw.models)) {
      if (!ID_RE.test(id)) fatal(`route ${path}.models: invalid model id`);
      route.models[id] = normalizeModelOverride(value, `route ${path}.models.${id}`);
    }
  }
  if (raw.metadata !== undefined && raw.metadata !== null) {
    if (typeof raw.metadata !== 'object') fatal(`route ${path}.metadata: expected an object`);
    checkKeys(raw.metadata, ['url', 'timeoutMs'], `route ${path}.metadata`);
    if (typeof raw.metadata.url !== 'string') fatal(`route ${path}.metadata.url: expected a string`);
    route.metadata = {
      url: checkUpstream(raw.metadata.url, `route ${path}.metadata.url`),
      timeoutMs: isPositiveInt(raw.metadata.timeoutMs) ? raw.metadata.timeoutMs : limits.metadataTimeoutMs,
    };
  }
  if (raw.supplement !== undefined && raw.supplement !== null) {
    const sup = raw.supplement;
    if (!sup || typeof sup !== 'object') fatal(`route ${path}.supplement: expected an object`);
    // `query` is called out on its own: it is a plausible typo with a specific fix.
    checkKeys(sup, ['url', 'allowIds', 'modelDescriptions', 'timeoutMs', 'query'],
      `route ${path}.supplement`);
    if (typeof sup.url !== 'string') fatal(`route ${path}.supplement.url: expected a string`);
    if (sup.query !== undefined) {
      fatal(`route ${path}.supplement.query: put the fixed query inside supplement.url instead`);
    }
    const supplementUrl = checkUpstream(sup.url, `route ${path}.supplement.url`);
    // The same caller Bearer is sent to both hops, so the supplemental catalog
    // must stay on the primary catalog's origin. Anonymous metadata may not.
    if (new URL(supplementUrl).origin !== new URL(route.upstream).origin) {
      fatal(`route ${path}.supplement.url: must share the origin of the route upstream`);
    }
    const descriptions = {};
    if (sup.modelDescriptions !== undefined) {
      if (!sup.modelDescriptions || typeof sup.modelDescriptions !== 'object') {
        fatal(`route ${path}.supplement.modelDescriptions: expected an object`);
      }
      for (const [id, value] of Object.entries(sup.modelDescriptions)) {
        if (typeof value !== 'string') fatal(`route ${path}.supplement.modelDescriptions.${id}: expected a string`);
        descriptions[id] = value;
      }
    }
    route.supplement = {
      url: supplementUrl,
      // Only these exact ids may ever be appended; nothing else is admitted,
      // even when the upstream returns more.
      allowIds: checkIdList(sup.allowIds, `route ${path}.supplement.allowIds`),
      modelDescriptions: descriptions,
      timeoutMs: isPositiveInt(sup.timeoutMs) ? sup.timeoutMs : limits.supplementTimeoutMs,
    };
  }
  if (raw.nativeCatalog !== undefined && raw.nativeCatalog !== null) {
    const native = raw.nativeCatalog;
    if (!native || typeof native !== 'object' || Array.isArray(native)) {
      fatal(`route ${path}.nativeCatalog: expected an object`);
    }
    checkKeys(native, ['url', 'query', 'timeoutMs'], `route ${path}.nativeCatalog`);
    if (native.query !== undefined) {
      fatal(`route ${path}.nativeCatalog.query: put the fixed query inside nativeCatalog.url instead`);
    }
    if (typeof native.url !== 'string') fatal(`route ${path}.nativeCatalog.url: expected a string`);
    const nativeUrl = checkUpstream(native.url, `route ${path}.nativeCatalog.url`);
    // The native catalog receives the same caller Bearer, so it must stay on
    // the primary origin. Its query is fixed configuration, never caller input.
    if (new URL(nativeUrl).origin !== new URL(route.upstream).origin) {
      fatal(`route ${path}.nativeCatalog.url: must share the origin of the route upstream`);
    }
    const parsed = new URL(nativeUrl);
    for (const key of parsed.searchParams.keys()) {
      if (key !== 'client_version') {
        fatal(`route ${path}.nativeCatalog.url: only the fixed client_version query is allowed`);
      }
    }
    const versions = parsed.searchParams.getAll('client_version');
    if (versions.length !== 1 || !/^[A-Za-z0-9._-]{1,32}$/.test(versions[0])) {
      fatal(`route ${path}.nativeCatalog.url: exactly one client_version value is required`);
    }
    route.nativeCatalog = {
      url: nativeUrl,
      timeoutMs: isPositiveInt(native.timeoutMs) ? native.timeoutMs : limits.nativeCatalogTimeoutMs,
    };
  }
  if (raw.modelFilter !== undefined && raw.modelFilter !== null) {
    const filter = raw.modelFilter;
    if (!filter || typeof filter !== 'object' || Array.isArray(filter)) {
      fatal(`route ${path}.modelFilter: expected an object`);
    }
    checkKeys(filter, ['excludeClaude', 'excludeEmbedding'], `route ${path}.modelFilter`);
    for (const key of ['excludeClaude', 'excludeEmbedding']) {
      if (filter[key] !== undefined && typeof filter[key] !== 'boolean') {
        fatal(`route ${path}.modelFilter.${key}: expected a boolean`);
      }
    }
    route.modelFilter = {
      excludeClaude: filter.excludeClaude === true,
      excludeEmbedding: filter.excludeEmbedding === true,
    };
  }
  return route;
}

// The config file is named on the command line, so it is the one place where an
// operator-supplied path reaches the filesystem. Two directories are trusted,
// and the read happens only inside a branch that positively matched one of
// them, so a refusal can never fall through to opening the file:
//   * `/etc/codex-catalog` — the documented deployment location;
//   * the directory the service was started in — chosen by whoever launches it,
//     never by the caller of this process.
// A working directory of `/` gives the prefix `//`, which no canonical path
// starts with, so it authorizes nothing extra while the default directory keeps
// working exactly as before (typical systemd units start in `/`).
// The path must be absolute, and the file must be regular and of bounded size,
// opened O_NOFOLLOW so the last component cannot become a symlink after the
// check. Reading a config is not a general file-read service: anything outside
// the two directories is refused with exit code 2.
const DEFAULT_CONFIG_DIR = '/etc/codex-catalog';
const LAUNCH_DIR = realpathSync(process.cwd());
const CONFIG_MAX_BYTES = 262144;

function readConfigText(configPath) {
  if (typeof configPath !== 'string' || configPath === '') {
    throw new Error('config: no path given; use --config or CATALOG_CONFIG');
  }
  if (!isAbsolute(configPath)) {
    throw new Error(`config: ${configPath} must be an absolute path`);
  }
  const resolved = realpathSync(configPath);

  if (resolved.startsWith(DEFAULT_CONFIG_DIR + sep)) {
    const fd = openSync(resolved, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = fstatSync(fd);
      if (!info.isFile()) throw new Error(`config: ${configPath} is not a regular file`);
      if (info.size > CONFIG_MAX_BYTES) {
        throw new Error(`config: ${configPath} is larger than ${CONFIG_MAX_BYTES} bytes`);
      }
      return readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  }
  if (resolved.startsWith(LAUNCH_DIR + sep)) {
    const fd = openSync(resolved, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = fstatSync(fd);
      if (!info.isFile()) throw new Error(`config: ${configPath} is not a regular file`);
      if (info.size > CONFIG_MAX_BYTES) {
        throw new Error(`config: ${configPath} is larger than ${CONFIG_MAX_BYTES} bytes`);
      }
      return readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  }
  throw new Error(`config: ${configPath} is outside ${DEFAULT_CONFIG_DIR} and ${LAUNCH_DIR}`);
}

function loadConfig(configPath) {
  let text;
  try {
    text = readConfigText(configPath);
  } catch (error) {
    fatal(error.message);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    fatal(`cannot read ${configPath}: parse error`);
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fatal('config: expected an object');
  if (raw.listen !== undefined) {
    if (!raw.listen || typeof raw.listen !== 'object') fatal('listen: expected an object');
    checkKeys(raw.listen, ['host', 'port'], 'listen');
  }
  const listenHost = raw.listen?.host ?? DEFAULTS.listen.host;
  if (!LOOPBACK_LISTEN_HOSTS.has(listenHost)) {
    fatal('listen.host must be a loopback address; remote listening is not supported');
  }
  const listenPort = raw.listen?.port ?? DEFAULTS.listen.port;
  if (!Number.isInteger(listenPort) || listenPort < 0 || listenPort > 65535) {
    fatal('listen.port must be an integer between 0 and 65535');
  }

  checkKeys(raw, ['listen', 'limits', 'routes', 'baseCatalog'], 'config');
  const limits = { ...DEFAULTS.limits };
  for (const [key, value] of Object.entries(raw?.limits ?? {})) {
    if (!(key in limits)) fatal(`limits.${key}: unknown limit`);
    if (!isPositiveInt(value)) fatal(`limits.${key}: expected a positive integer`);
    limits[key] = value;
  }

  const routes = new Map();
  const rawRoutes = raw?.routes;
  if (!rawRoutes || typeof rawRoutes !== 'object' || Array.isArray(rawRoutes)
    || Object.keys(rawRoutes).length === 0) {
    fatal('routes: expected at least one route');
  }
  for (const [path, value] of Object.entries(rawRoutes)) {
    routes.set(path, normalizeRoute(path, value, limits));
  }

  const baseCatalog = new Map();
  if (raw.baseCatalog !== undefined) {
    if (typeof raw.baseCatalog !== 'string') fatal('baseCatalog: expected a path string');
    let document;
    try {
      document = JSON.parse(readFileSync(raw.baseCatalog, 'utf8'));
    } catch (error) {
      fatal(`cannot read baseCatalog: ${error.code || 'parse error'}`);
    }
    if (!Array.isArray(document?.models)) fatal('baseCatalog: expected a models array');
    for (const model of document.models) {
      if (model && typeof model.slug === 'string') baseCatalog.set(model.slug, model);
    }
  }

  return { listen: { host: listenHost, port: listenPort }, limits, routes, baseCatalog };
}

const CONFIG = loadConfig(
  process.argv.includes('--config')
    ? process.argv[process.argv.indexOf('--config') + 1]
    : process.env.CATALOG_CONFIG || '',
);

function factsLine(meta) {
  const parts = [];
  if (meta) {
    if (Number.isInteger(meta.maxInputTokens) && meta.maxInputTokens > 0) {
      parts.push(`maxInputTokens=${meta.maxInputTokens}`);
    }
    if (Number.isInteger(meta.maxOutputTokens) && meta.maxOutputTokens > 0) {
      parts.push(`maxOutputTokens=${meta.maxOutputTokens}`);
    }
    if (meta.supportsReasoning === true) parts.push('supportsReasoning=true');
  }
  return parts.length ? ` Vendor metadata: ${parts.join(', ')}.` : ' No vendor metadata available.';
}

// Structurally minimal Codex entry for an id the bundled catalog does not know.
// No inherited prompt, tools, images or context window; nothing inferred.
function minimalDescriptor(id, route, meta) {
  return {
    slug: id,
    display_name: id,
    description: `Listed by the ${route.gatewayLabel} gateway.${factsLine(meta)}`,
    supported_reasoning_levels: [],
    shell_type: 'shell_command',
    visibility: 'list',
    supported_in_api: true,
    priority: 1000,
    support_verbosity: false,
    truncation_policy: { mode: 'tokens', limit: 10000 },
    experimental_supported_tools: [],
    base_instructions: GENERIC_INSTRUCTIONS,
  };
}

function descriptor(id, meta, route, native = null) {
  const bundled = CONFIG.baseCatalog.get(id);
  const model = bundled ? { ...bundled } : minimalDescriptor(id, route, meta);

  // A route that does not declare this gateway's speed tiers (or has no
  // evidence for them) must not publish the bundled catalog's tiers either.
  if (bundled && !route.inheritBaseTiers) {
    delete model.service_tiers;
    delete model.additional_speed_tiers;
    delete model.default_service_tier;
  }

  const override = route.models[id];
  if (override?.description !== undefined) model.description = override.description;
  if (override?.reasoningLevels) model.supported_reasoning_levels = override.reasoningLevels;
  if (override?.defaultReasoningLevel !== undefined) model.default_reasoning_level = override.defaultReasoningLevel;
  if (override?.serviceTiers) model.service_tiers = override.serviceTiers;
  if (override?.additionalSpeedTiers) model.additional_speed_tiers = override.additionalSpeedTiers;
  if (override?.defaultServiceTier !== undefined) model.default_service_tier = override.defaultServiceTier;

  if (!bundled && !override?.description) {
    const supplemental = route.supplement?.modelDescriptions?.[id];
    if (supplemental) model.description = supplemental;
  }
  // Codex types every tier field as a string, and this holds for inherited
  // official templates too: a template with a missing description, a non-string
  // speed tier or an unknown shape must not leak into the response.
  if (Array.isArray(model.service_tiers)) {
    model.service_tiers = model.service_tiers
      .filter((tier) => tier && typeof tier === 'object'
        && typeof tier.id === 'string' && typeof tier.name === 'string')
      .map((tier) => ({ ...tier, description: typeof tier.description === 'string' ? tier.description : '' }));
  } else {
    delete model.service_tiers;
  }
  if (!Array.isArray(model.additional_speed_tiers)
    || model.additional_speed_tiers.some((entry) => typeof entry !== 'string')) {
    delete model.additional_speed_tiers;
  }
  if (typeof model.default_service_tier !== 'string') delete model.default_service_tier;

  // Optional native catalog: exact slug only, gap-filling only. Never adds a
  // model, changes the primary order, or touches speed tiers. Explicit route
  // declarations (including an explicit empty array/default) always win, and a
  // model that already has reasoning levels keeps its own default untouched.
  if (native) {
    const explicitLevels = override?.reasoningLevels !== undefined;
    const explicitDefault = override?.defaultReasoningLevel !== undefined;
    const currentLevels = Array.isArray(model.supported_reasoning_levels)
      ? model.supported_reasoning_levels
      : [];
    if (!explicitLevels && currentLevels.length === 0 && native.levels.length > 0) {
      model.supported_reasoning_levels = native.levels.map((level) => ({ ...level }));
      const hasValidDefault = typeof native.defaultReasoningLevel === 'string'
        && native.levels.some((level) => level.effort === native.defaultReasoningLevel);
      // Gap-fill only: an existing default (template or explicit) is kept.
      if (!explicitDefault && model.default_reasoning_level === undefined && hasValidDefault) {
        model.default_reasoning_level = native.defaultReasoningLevel;
      }
    }
  }
  return model;
}

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

function log(status, count, meta, route) {
  // Never logs headers, tokens, upstream bodies or upstream URLs.
  const line = { t: new Date().toISOString(), status, count, meta: meta || 'none' };
  if (route) line.gateway = route.gatewayLabel;
  console.log(JSON.stringify(line));
}

async function readLimited(response, limit) {
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > limit) throw new Error('body_too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// Every outbound hop of one request shares the caller's single deadline, even
// when a configured per-hop timeout is larger than the remaining budget.
function hopTimeout(configuredMs, deadline) {
  const left = deadline - Date.now();
  return Math.max(1, Math.min(configuredMs, left));
}

// Optional metadata runs beside the primary call but never extends the
// request: once the shared deadline passes it is abandoned and the catalog is
// published without vendor figures.
function startMetadata(metadata, deadline) {
  const controller = new AbortController();
  const promise = (async () => {
    try {
      const left = deadline - Date.now();
      if (left <= 0) return new Map();
      const response = await fetch(metadata.url, {
        method: 'GET',
        headers: { accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(Math.min(metadata.timeoutMs, left))]),
      });
      if (!response.ok) {
        try {
          await response.body?.cancel();
        } catch {}
        return new Map();
      }
      const parsed = JSON.parse(await readLimited(response, CONFIG.limits.maxMetadataBytes));
      const list = Array.isArray(parsed?.models)
        ? parsed.models
        : Array.isArray(parsed?.data?.models)
          ? parsed.data.models
          : null;
      if (!list) return new Map();
      const map = new Map();
      for (const item of list) {
        const name = item && typeof item.modelName === 'string' ? item.modelName.trim() : '';
        if (!name || !ID_RE.test(name)) continue;
        const meta = {};
        if (Number.isInteger(item.maxInputTokens) && item.maxInputTokens > 0) meta.maxInputTokens = item.maxInputTokens;
        if (Number.isInteger(item.maxOutputTokens) && item.maxOutputTokens > 0) meta.maxOutputTokens = item.maxOutputTokens;
        if (typeof item.supportsReasoning === 'boolean') meta.supportsReasoning = item.supportsReasoning;
        if (Object.keys(meta).length) map.set(name, meta);
      }
      return map;
    } catch {
      return new Map();
    }
  })();
  return {
    abort: () => controller.abort(),
    async within() {
      let timer;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()));
      });
      const result = await Promise.race([promise, timeout]);
      clearTimeout(timer);
      if (result === null) controller.abort();
      return result || new Map();
    },
  };
}

// One predicate used for both hops; returns the input array untouched when
// no filter is configured, so disabled behaviour stays identical to before.
function isModelFilteredOut(id, filter) {
  if (!filter) return false;
  if (filter.excludeClaude && CLAUDE_FAMILY_RE.test(id)) return true;
  if (filter.excludeEmbedding && EMBEDDING_FAMILY_RE.test(id)) return true;
  return false;
}

function filterModelIds(ids, filter) {
  if (!filter || (!filter.excludeClaude && !filter.excludeEmbedding)) return ids;
  return ids.filter((id) => !isModelFilteredOut(id, filter));
}

function parseIdList(payload) {
  let parsed;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  const list = parsed && Array.isArray(parsed.data) ? parsed.data : null;
  if (!list) return null;
  const ids = [];
  const seen = new Set();
  for (const item of list) {
    const id = item && typeof item.id === 'string' ? item.id.trim() : '';
    if (!ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

// allowIds and the route filter are applied before the maxModels cap, so
// disallowed or filtered rows never consume the visible quota.
function extractIds(payload, allowIds = null, filter = null) {
  const ids = parseIdList(payload);
  if (!ids) return null;
  const allowed = allowIds ? ids.filter((id) => allowIds.includes(id)) : ids;
  const visible = filterModelIds(allowed, filter);
  return visible.slice(0, CONFIG.limits.maxModels);
}

// Optional native catalog for a route. Runs beside the primary call, shares
// the caller Bearer and the request deadline, and can only gap-fill reasoning
// levels for slugs the primary list already admitted. Any failure degrades to
// an empty map; the primary list, order and status code are unaffected.
function parseNativeEfforts(payload) {
  let parsed;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return new Map();
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.models)
    || parsed.models.length > NATIVE_MODELS_MAX) {
    return new Map();
  }
  const bySlug = new Map();
  for (const entry of parsed.models) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    // Exact slug match, no trimming: a padded slug must never resolve to a
    // different primary id.
    const slug = typeof entry.slug === 'string' ? entry.slug : '';
    if (!ID_RE.test(slug) || bySlug.has(slug)) continue;
    const rawLevels = entry.supported_reasoning_levels;
    if (!Array.isArray(rawLevels) || rawLevels.length === 0 || rawLevels.length > NATIVE_LEVELS_MAX) continue;
    const seen = new Set();
    const levels = [];
    for (const level of rawLevels) {
      if (!level || typeof level !== 'object' || Array.isArray(level)) continue;
      const effort = typeof level.effort === 'string' ? level.effort.trim() : '';
      if (!REASONING_EFFORTS.has(effort) || seen.has(effort)) continue;
      seen.add(effort);
      const rawDescription = typeof level.description === 'string' ? level.description.trim() : '';
      levels.push({ effort, description: rawDescription || effort });
    }
    if (levels.length === 0) continue;
    const rawDefault = typeof entry.default_reasoning_level === 'string'
      ? entry.default_reasoning_level
      : '';
    // Only a valid upstream-provided default is passed through; missing or
    // invalid values are never inferred from the model family.
    const defaultReasoningLevel = seen.has(rawDefault) ? rawDefault : null;
    bySlug.set(slug, { levels, defaultReasoningLevel });
  }
  return bySlug;
}

function startNativeCatalog(route, token, deadline) {
  const controller = new AbortController();
  const promise = (async () => {
    try {
      const left = deadline - Date.now();
      if (left <= 0) return new Map();
      const response = await fetch(route.nativeCatalog.url, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.any([controller.signal,
          AbortSignal.timeout(Math.min(route.nativeCatalog.timeoutMs, left))]),
      });
      if (!response.ok) {
        try {
          await response.body?.cancel();
        } catch {}
        return new Map();
      }
      return parseNativeEfforts(await readLimited(response, CONFIG.limits.maxBodyBytes));
    } catch {
      return new Map();
    }
  })();
  return {
    abort: () => controller.abort(),
    async within() {
      const left = deadline - Date.now();
      if (left <= 0) {
        controller.abort();
        return new Map();
      }
      let timer;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), left);
      });
      const result = await Promise.race([promise, timeout]);
      clearTimeout(timer);
      if (result === null) controller.abort();
      return result || new Map();
    },
  };
}

// Optional second catalog for a route. Runs beside the primary call and is
// allowed to contribute only the exact ids on its allowlist; any failure,
// wrong status, redirect or unusable body simply yields nothing.
function startSupplement(route, token, deadline) {
  const controller = new AbortController();
  const promise = (async () => {
    try {
      const left = deadline - Date.now();
      if (left <= 0) return [];
      const response = await fetch(route.supplement.url, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.any([controller.signal,
          AbortSignal.timeout(Math.min(route.supplement.timeoutMs, left))]),
      });
      if (!response.ok) {
        try {
          await response.body?.cancel();
        } catch {}
        return [];
      }
      const ids = extractIds(await readLimited(response, CONFIG.limits.maxBodyBytes),
        route.supplement.allowIds, route.modelFilter);
      return ids || [];
    } catch {
      return [];
    }
  })();
  return {
    abort: () => controller.abort(),
    // Never wait past the caller's shared deadline; abandon the hop instead.
    async within() {
      const left = deadline - Date.now();
      if (left <= 0) {
        controller.abort();
        return [];
      }
      let timer;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), left);
      });
      const result = await Promise.race([promise, timeout]);
      clearTimeout(timer);
      if (result === null) controller.abort();
      return result || [];
    },
  };
}

const server = http.createServer(async (req, res) => {
  const path = typeof req.url === 'string' ? req.url.split('?')[0] : '';
  const route = CONFIG.routes.get(path);
  if (!route) {
    send(res, 404, { error: 'not_found' });
    return log(404, 0);
  }
  if (req.method !== 'GET') {
    send(res, 405, { error: 'method_not_allowed' });
    return log(405, 0);
  }
  const match = /^Bearer ([^\s]+)$/.exec(req.headers.authorization || '');
  if (!match) {
    send(res, 401, { error: 'unauthorized' });
    return log(401, 0);
  }
  const token = match[1];
  const startedAt = Date.now();
  // One deadline for the primary upstream, metadata and supplement. Optional
  // hops start only after authentication, so a rejected request never produces
  // an outbound call.
  const deadline = startedAt + CONFIG.limits.totalBudgetMs;
  const metadata = route.metadata ? startMetadata(route.metadata, deadline) : null;
  const supplement = route.supplement ? startSupplement(route, token, deadline) : null;
  const nativeCatalog = route.nativeCatalog ? startNativeCatalog(route, token, deadline) : null;
  // A failed primary needs no optional hops: drop them instead of waiting.
  const abandonOptional = () => {
    nativeCatalog?.abort();
    supplement?.abort();
    metadata?.abort();
  };

  let upstream;
  try {
    upstream = await fetch(route.upstream, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(hopTimeout(CONFIG.limits.upstreamTimeoutMs, deadline)),
    });
  } catch {
    abandonOptional();
    send(res, 502, { error: 'upstream_unavailable' });
    return log(502, 0, null, route);
  }
  if (!upstream.ok) {
    abandonOptional();
    const status = upstream.status === 401 || upstream.status === 403 ? upstream.status : 502;
    try {
      await upstream.body?.cancel();
    } catch {}
    send(res, status, { error: status === 401 ? 'unauthorized' : 'upstream_error' });
    return log(status, 0, null, route);
  }
  let payload;
  try {
    payload = await readLimited(upstream, CONFIG.limits.maxBodyBytes);
  } catch {
    abandonOptional();
    send(res, 502, { error: 'upstream_error' });
    return log(502, 0, null, route);
  }
  const filterActive = route.modelFilter.excludeClaude || route.modelFilter.excludeEmbedding;
  const ids = extractIds(payload, null, route.modelFilter);
  if (!ids) {
    abandonOptional();
    send(res, 502, { error: 'upstream_invalid' });
    return log(502, 0, null, route);
  }
  // With an active filter an all-excluded primary must fail closed rather
  // than publish an empty catalog; without a filter an empty primary keeps
  // its previous 200 behaviour.
  if (filterActive && ids.length === 0) {
    abandonOptional();
    send(res, 502, { error: 'upstream_no_codex_models' });
    return log(502, 0, null, route);
  }

  const [supplementIds, meta, nativeMap] = await Promise.all([
    supplement ? supplement.within() : [],
    metadata ? metadata.within() : new Map(),
    nativeCatalog ? nativeCatalog.within() : new Map(),
  ]);

  let allIds = ids;
  let extras = 0;
  for (const id of supplementIds) {
    if (allIds.length >= CONFIG.limits.maxModels) break;
    if (!allIds.includes(id)) {
      allIds = [...allIds, id];
      extras += 1;
    }
  }

  // Native reasoning levels are gap-filled only for ids the primary list
  // admitted; ids that exist only because of the supplement are left alone.
  const primaryIds = new Set(ids);
  const models = allIds.map((id) => descriptor(id, meta.get(id), route,
    primaryIds.has(id) ? (nativeMap.get(id) || null) : null));
  const enriched = models.filter((_, index) => meta.has(allIds[index])).length;
  send(res, 200, { models });
  const label = enriched ? `metadata_matched=${enriched}` : 'metadata_none';
  log(200, models.length, extras ? `${label} supplement=${extras}` : label, route);
});

server.listen(CONFIG.listen.port, CONFIG.listen.host, () => {
  const address = server.address();
  console.log(JSON.stringify({
    t: new Date().toISOString(),
    event: 'listening',
    host: CONFIG.listen.host,
    port: typeof address === 'object' && address ? address.port : CONFIG.listen.port,
    routes: [...CONFIG.routes.keys()],
  }));
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
