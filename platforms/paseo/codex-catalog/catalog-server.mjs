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
import { spawn } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { TRUSTED_CODEX_CLIS } from './deployment-policy.mjs';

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
// Same-family temporary inheritance only matches gpt-<numeric version>-<series>.
const GPT_FAMILY_RE = /^gpt-(\d+(?:\.\d+)*)-([A-Za-z0-9][A-Za-z0-9._-]*)$/;
const GPT_FAMILY_EQUIV_RE = /^gpt-(\d+(?:\.\d+)*)-([a-z][a-z0-9]*)$/;
const FAST_SERVICE_TIER_IDS = new Set(['fast', 'priority']);
const MODEL_OVERRIDE_KEYS = ['description', 'reasoningLevels', 'defaultReasoningLevel', 'serviceTiers',
  'additionalSpeedTiers', 'defaultServiceTier'];
const CLIENT_VERSION_RE = /^[A-Za-z0-9._-]{1,32}$/;
const CLIENT_VERSION_QUERY_RE = /^client_version=([A-Za-z0-9._-]{1,32})$/;
const REFRESH_DEFAULTS = { timeoutMs: 3000, maxBytes: 4194304, retryIntervalMs: 30000 };
const REFRESH_MAX_MODELS = 5000;
// Explicit finite timeout constants: configuration may only select one of
// these fixed budgets, never supply an arbitrary duration to a timer.
const REFRESH_TIMEOUT_FAST_MS = 150;
const REFRESH_TIMEOUT_DEFAULT_MS = 3000;
const REFRESH_MAX_BYTES_MIN = 256;
const REFRESH_MAX_BYTES_MAX = 4194304;
const REFRESH_RETRY_MIN_MS = 10;
const REFRESH_RETRY_MAX_MS = 86400000;
// Deployment trust source for the local Codex CLI: a static, installation-
// maintained module (deployment-policy.mjs), never the environment or runtime
// configuration. Configuration may only assert one exact path from the list;
// the list entry itself is returned and used for filesystem/spawn operations.
function trustedCodexClis() {
  return Array.isArray(TRUSTED_CODEX_CLIS) ? TRUSTED_CODEX_CLIS : [];
}

function resolveTrustedCodexCli(configured) {
  for (const trustedCli of trustedCodexClis()) {
    if (typeof trustedCli !== 'string' || trustedCli === '' || trustedCli.includes('\0')) continue;
    if (!isAbsolute(trustedCli)) continue;
    if (trustedCli === configured) return trustedCli;
  }
  return null;
}

function resolveRefreshTimeoutMs(value) {
  if (value === undefined) return REFRESH_TIMEOUT_DEFAULT_MS;
  if (value === REFRESH_TIMEOUT_FAST_MS) return REFRESH_TIMEOUT_FAST_MS;
  if (value === REFRESH_TIMEOUT_DEFAULT_MS) return REFRESH_TIMEOUT_DEFAULT_MS;
  fatal(`codexRefresh.timeoutMs: must be one of ${REFRESH_TIMEOUT_FAST_MS}, ${REFRESH_TIMEOUT_DEFAULT_MS}`);
}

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
  checkKeys(raw, MODEL_OVERRIDE_KEYS, label);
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
  checkKeys(raw, ['gatewayLabel', 'upstream', 'inheritBaseTiers', 'inheritLowerFamilyTemplates', 'models',
    'metadata', 'supplement', 'nativeCatalog', 'modelFilter', 'speedTierFilter', 'queryMode',
    'modelRules', 'equivalenceMode', 'manualSpeedTiersReplace'], `route ${path}`);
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
    inheritLowerFamilyTemplates: raw.inheritLowerFamilyTemplates === true,
    speedTierFilter: null,
    queryMode: 'ignore',
    equivalenceMode: false,
    manualSpeedTiersReplace: false,
    modelRules: [],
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
    checkKeys(native, ['url', 'query', 'timeoutMs', 'clientVersionFromQuery'], `route ${path}.nativeCatalog`);
    if (native.query !== undefined) {
      fatal(`route ${path}.nativeCatalog.query: put the fixed query inside nativeCatalog.url instead`);
    }
    if (native.clientVersionFromQuery !== undefined && typeof native.clientVersionFromQuery !== 'boolean') {
      fatal(`route ${path}.nativeCatalog.clientVersionFromQuery: expected a boolean`);
    }
    if (typeof native.url !== 'string') fatal(`route ${path}.nativeCatalog.url: expected a string`);
    const nativeUrl = checkUpstream(native.url, `route ${path}.nativeCatalog.url`);
    // The native catalog receives the same caller Bearer, so it must stay on
    // the primary origin. Fixed mode uses configuration's client_version; the
    // opt-in dynamic mode inserts only a validated caller client_version value.
    if (new URL(nativeUrl).origin !== new URL(route.upstream).origin) {
      fatal(`route ${path}.nativeCatalog.url: must share the origin of the route upstream`);
    }
    const parsed = new URL(nativeUrl);
    if (native.clientVersionFromQuery === true) {
      if (native.url.includes('?') || parsed.search !== '') {
        fatal(`route ${path}.nativeCatalog.url: must not carry a query when clientVersionFromQuery is true`);
      }
    } else {
      for (const key of parsed.searchParams.keys()) {
        if (key !== 'client_version') {
          fatal(`route ${path}.nativeCatalog.url: only the fixed client_version query is allowed`);
        }
      }
      const versions = parsed.searchParams.getAll('client_version');
      if (versions.length !== 1 || !CLIENT_VERSION_RE.test(versions[0])) {
        fatal(`route ${path}.nativeCatalog.url: exactly one client_version value is required`);
      }
    }
    route.nativeCatalog = {
      url: nativeUrl,
      clientVersionFromQuery: native.clientVersionFromQuery === true,
      timeoutMs: isPositiveInt(native.timeoutMs) ? native.timeoutMs : limits.nativeCatalogTimeoutMs,
    };
  }
  if (raw.inheritLowerFamilyTemplates !== undefined && typeof raw.inheritLowerFamilyTemplates !== 'boolean') {
    fatal(`route ${path}.inheritLowerFamilyTemplates: expected a boolean`);
  }
  for (const key of ['equivalenceMode', 'manualSpeedTiersReplace']) {
    if (raw[key] !== undefined) {
      if (typeof raw[key] !== 'boolean') fatal(`route ${path}.${key}: expected a boolean`);
      route[key] = raw[key];
    }
  }
  if (raw.queryMode !== undefined) {
    if (raw.queryMode !== 'ignore' && raw.queryMode !== 'client_version') {
      fatal(`route ${path}.queryMode: expected ignore or client_version`);
    }
    route.queryMode = raw.queryMode;
  }
  if (route.nativeCatalog?.clientVersionFromQuery === true && route.queryMode !== 'client_version') {
    fatal(`route ${path}: nativeCatalog.clientVersionFromQuery requires queryMode client_version`);
  }
  if (raw.modelRules !== undefined) {
    if (!Array.isArray(raw.modelRules)) fatal(`route ${path}.modelRules: expected an array`);
    route.modelRules = raw.modelRules.map((rule, index) => {
      const label = `route ${path}.modelRules[${index}]`;
      if (!rule || typeof rule !== 'object' || Array.isArray(rule)) fatal(`${label}: expected an object`);
      checkKeys(rule, ['pattern', 'flags', ...MODEL_OVERRIDE_KEYS], label);
      if (typeof rule.pattern !== 'string' || rule.pattern.length < 2 || rule.pattern.length > 256
        || !rule.pattern.startsWith('^') || !rule.pattern.endsWith('$')) {
        fatal(`${label}.pattern: expected a ^-anchored, $-terminated regex string up to 256 chars`);
      }
      if (rule.flags !== undefined && rule.flags !== '' && rule.flags !== 'i') {
        fatal(`${label}.flags: only empty string or i is allowed`);
      }
      let regex;
      try {
        regex = new RegExp(rule.pattern, rule.flags || '');
      } catch {
        fatal(`${label}.pattern: invalid regular expression`);
      }
      const fields = {};
      for (const key of MODEL_OVERRIDE_KEYS) {
        if (rule[key] !== undefined) fields[key] = rule[key];
      }
      return { regex, override: normalizeModelOverride(fields, label) };
    });
  }
  if (raw.speedTierFilter !== undefined && raw.speedTierFilter !== null) {
    const stf = raw.speedTierFilter;
    if (!stf || typeof stf !== 'object' || Array.isArray(stf)) {
      fatal(`route ${path}.speedTierFilter: expected an object`);
    }
    checkKeys(stf, ['allowServiceTierIds', 'allowServiceTierNames', 'allowAdditionalSpeedTiers',
      'dropDefaultServiceTier'], `route ${path}.speedTierFilter`);
    const stringList = (value, label) => {
      if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
        fatal(`${label}: expected an array of strings`);
      }
      return [...value];
    };
    if (stf.dropDefaultServiceTier !== undefined && typeof stf.dropDefaultServiceTier !== 'boolean') {
      fatal(`route ${path}.speedTierFilter.dropDefaultServiceTier: expected a boolean`);
    }
    route.speedTierFilter = {
      allowServiceTierIds: stf.allowServiceTierIds === undefined
        ? null : stringList(stf.allowServiceTierIds, `route ${path}.speedTierFilter.allowServiceTierIds`),
      allowServiceTierNames: stf.allowServiceTierNames === undefined
        ? null : stringList(stf.allowServiceTierNames, `route ${path}.speedTierFilter.allowServiceTierNames`),
      allowAdditionalSpeedTiers: stf.allowAdditionalSpeedTiers === undefined
        ? null : stringList(stf.allowAdditionalSpeedTiers,
          `route ${path}.speedTierFilter.allowAdditionalSpeedTiers`),
      dropDefaultServiceTier: stf.dropDefaultServiceTier === true,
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

  checkKeys(raw, ['listen', 'limits', 'routes', 'baseCatalog', 'codexRefresh'], 'config');
  let codexRefresh = null;
  if (raw.codexRefresh !== undefined && raw.codexRefresh !== null) {
    const cr = raw.codexRefresh;
    if (!cr || typeof cr !== 'object' || Array.isArray(cr)) fatal('codexRefresh: expected an object');
    checkKeys(cr, ['enabled', 'cli', 'timeoutMs', 'maxBytes', 'retryIntervalMs'], 'codexRefresh');
    if (cr.enabled !== undefined && typeof cr.enabled !== 'boolean') {
      fatal('codexRefresh.enabled: expected a boolean');
    }
    // Opt-in only: a missing or false `enabled` keeps the feature off.
    if (cr.enabled === true) {
      if (typeof cr.cli !== 'string' || !isAbsolute(cr.cli)) {
        fatal('codexRefresh.cli: expected an absolute path');
      }
      if (trustedCodexClis().length === 0) {
        fatal('codexRefresh: deployment-policy.mjs has no trusted Codex CLI entries');
      }
      const trustedCli = resolveTrustedCodexCli(cr.cli);
      if (trustedCli === null) {
        fatal('codexRefresh.cli: must exactly match an entry in deployment-policy.mjs');
      }
      const timeoutMs = resolveRefreshTimeoutMs(cr.timeoutMs);
      let maxBytes = REFRESH_DEFAULTS.maxBytes;
      if (cr.maxBytes !== undefined) {
        if (!isPositiveInt(cr.maxBytes)
          || cr.maxBytes < REFRESH_MAX_BYTES_MIN || cr.maxBytes > REFRESH_MAX_BYTES_MAX) {
          fatal(`codexRefresh.maxBytes: expected an integer between ${REFRESH_MAX_BYTES_MIN} and ${REFRESH_MAX_BYTES_MAX}`);
        }
        maxBytes = cr.maxBytes;
      }
      let retryIntervalMs = REFRESH_DEFAULTS.retryIntervalMs;
      if (cr.retryIntervalMs !== undefined) {
        if (!isPositiveInt(cr.retryIntervalMs)
          || cr.retryIntervalMs < REFRESH_RETRY_MIN_MS || cr.retryIntervalMs > REFRESH_RETRY_MAX_MS) {
          fatal(`codexRefresh.retryIntervalMs: expected an integer between ${REFRESH_RETRY_MIN_MS} and ${REFRESH_RETRY_MAX_MS}`);
        }
        retryIntervalMs = cr.retryIntervalMs;
      }
      // Propagate only the matched static policy entry, never the config value.
      codexRefresh = {
        enabled: true,
        cli: trustedCli,
        timeoutMs,
        maxBytes,
        retryIntervalMs,
      };
    } else {
      codexRefresh = { enabled: false };
    }
  }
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

  return { listen: { host: listenHost, port: listenPort }, limits, routes, baseCatalog, codexRefresh };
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

function cloneTemplate(template) {
  return JSON.parse(JSON.stringify(template));
}

// Refreshed CLI templates win by exact name; the static baseCatalog still
// provides any model the refreshed bundle lacks. Contract-specific tables:
// general routes read the general-normalized map, equivalence routes read the
// original-shape map; the contract table is selected before gap-filling.
function refreshTableFor(equivalenceMode) {
  const tables = CONFIG.refreshedTemplates;
  if (!tables) return null;
  return equivalenceMode ? tables.equivalence : tables.general;
}

function exactTemplateFor(id, equivalenceMode = false) {
  const refreshed = refreshTableFor(equivalenceMode);
  if (refreshed && refreshed.has(id)) return refreshed.get(id);
  return CONFIG.baseCatalog.get(id) || null;
}

// Only the exact canonical template may borrow from a strictly lower version
// of the same series. A same-version or higher version is never borrowed.
function knownTemplates(equivalenceMode = false) {
  const merged = new Map(CONFIG.baseCatalog);
  const refreshed = refreshTableFor(equivalenceMode);
  if (refreshed) {
    for (const [id, template] of refreshed) merged.set(id, template);
  }
  return merged;
}

function borrowCandidates(refreshFirst, equivalenceMode = false) {
  if (!refreshFirst) return knownTemplates(equivalenceMode);
  // Equivalence order mirrors the reference dynamicOfficial -> baseOfficial
  // traversal: refreshed entries first (in their own insertion order), then
  // base entries whose slug is not present in refreshed templates. Numeric
  // version ties are therefore decided by the first (refreshed) entry.
  const ordered = new Map();
  const refreshed = refreshTableFor(equivalenceMode);
  if (refreshed) {
    for (const [slug, template] of refreshed) ordered.set(slug, template);
  }
  for (const [slug, template] of CONFIG.baseCatalog) {
    if (!ordered.has(slug)) ordered.set(slug, template);
  }
  return ordered;
}

function lowerFamilyTemplateFor(id, strictSeries = false, equivalenceMode = false) {
  const pattern = strictSeries ? GPT_FAMILY_EQUIV_RE : GPT_FAMILY_RE;
  const match = pattern.exec(id);
  if (!match) return null;
  const target = match[1].split('.').map(Number);
  const series = match[2];
  let best = null;
  for (const [candidateId, template] of borrowCandidates(strictSeries, equivalenceMode)) {
    const other = pattern.exec(candidateId);
    if (!other || other[2] !== series) continue;
    const parts = other[1].split('.').map(Number);
    if (compareVersion(parts, target) >= 0) continue;
    if (!best || compareVersion(parts, best.parts) > 0) best = { parts, template };
  }
  return best ? best.template : null;
}

function compareVersion(a, b) {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const delta = (a[i] ?? 0) - (b[i] ?? 0);
    if (delta !== 0) return delta;
  }
  return 0;
}

// Borrow only reasoning levels, their default and the allowed Fast speed
// options. The target id stays; context window, prompt, tools, Ultrafast and
// default service tier are never copied.
function applyLowerFamilyBorrow(model, template, includeSpeed, equivalenceMode = false) {
  if (Array.isArray(template.supported_reasoning_levels)) {
    model.supported_reasoning_levels = cloneTemplate(template.supported_reasoning_levels);
  }
  if (typeof template.default_reasoning_level === 'string') {
    model.default_reasoning_level = template.default_reasoning_level;
  }
  if (!includeSpeed) return;
  if (Array.isArray(template.service_tiers)) {
    const tiers = template.service_tiers
      .filter((tier) => equivalenceMode
        ? (tier && typeof tier === 'object' && typeof tier.id === 'string'
          && typeof tier.name === 'string'
          && /^(fast|priority)$/i.test(tier.id) && /^fast$/i.test(tier.name))
        : (tier && typeof tier === 'object' && typeof tier.id === 'string'
          && tier.name === 'Fast' && FAST_SERVICE_TIER_IDS.has(tier.id)))
      .map((tier) => equivalenceMode
        ? { ...cloneTemplate(tier) }
        : ({ ...cloneTemplate(tier),
          description: typeof tier.description === 'string' ? tier.description : '' }));
    if (tiers.length || !equivalenceMode) model.service_tiers = tiers;
  }
  if (Array.isArray(template.additional_speed_tiers)) {
    const fast = template.additional_speed_tiers
      .filter((entry) => equivalenceMode
        ? (typeof entry === 'string' && /^fast$/i.test(entry))
        : (typeof entry === 'string' && entry === 'Fast'));
    if (fast.length) model.additional_speed_tiers = fast;
    else if (equivalenceMode) delete model.additional_speed_tiers;
  }
  delete model.default_service_tier;
}

// Route speed policy applies to template-derived fields before explicit route
// declarations, so explicit model overrides always win. null means "no policy".
function applySpeedTierFilter(model, filter, equivalenceMode = false) {
  if (!filter) return;
  const matches = (value, allowed) => {
    if (allowed === null) return true;
    if (typeof value !== 'string') return false;
    return equivalenceMode
      ? allowed.some((entry) => entry.toLowerCase() === value.toLowerCase())
      : allowed.includes(value);
  };
  if (Array.isArray(model.service_tiers)) {
    model.service_tiers = model.service_tiers.filter((tier) => {
      if (!tier || typeof tier !== 'object') return false;
      return matches(tier.id, filter.allowServiceTierIds) && matches(tier.name, filter.allowServiceTierNames);
    });
    const allowListActive = filter.allowServiceTierIds !== null || filter.allowServiceTierNames !== null;
    if (equivalenceMode && allowListActive && model.service_tiers.length === 0) {
      delete model.service_tiers;
    }
  }
  if (filter.allowAdditionalSpeedTiers !== null) {
    if (Array.isArray(model.additional_speed_tiers)) {
      model.additional_speed_tiers = model.additional_speed_tiers
        .filter((entry) => typeof entry === 'string' && matches(entry, filter.allowAdditionalSpeedTiers));
      if (equivalenceMode && model.additional_speed_tiers.length === 0) {
        delete model.additional_speed_tiers;
      }
    }
  }
  if (Array.isArray(model.service_tiers) && typeof model.default_service_tier === 'string'
    && !model.service_tiers.some((tier) => tier && tier.id === model.default_service_tier)) {
    delete model.default_service_tier;
  }
  if (filter.dropDefaultServiceTier) delete model.default_service_tier;
}

function mergedModelOverride(route, id) {
  const matched = route.modelRules.find((rule) => rule.regex.test(id));
  const exact = route.models[id] || null;
  if (!matched) return exact;
  const merged = { ...matched.override, ...exact };
  // A rule's default never outlives a different exact levels/tiers list unless
  // that exact declaration explicitly sets its own default too.
  if (exact && exact.reasoningLevels !== undefined && exact.defaultReasoningLevel === undefined) {
    delete merged.defaultReasoningLevel;
  }
  if (exact && exact.serviceTiers !== undefined && exact.defaultServiceTier === undefined) {
    delete merged.defaultServiceTier;
  }
  return merged;
}

function applyModelOverride(model, override, manualSpeedTiersReplace = false, equivalenceMode = false) {
  if (!override) return;
  if (manualSpeedTiersReplace && override.serviceTiers !== undefined) {
    delete model.service_tiers;
    delete model.additional_speed_tiers;
    delete model.default_service_tier;
  }
  if (!override) return;
  if (override.description !== undefined) model.description = override.description;
  if (override.reasoningLevels !== undefined) {
    model.supported_reasoning_levels = override.reasoningLevels.map((l) => ({ ...l }));
  }
  if (override.defaultReasoningLevel !== undefined) {
    model.default_reasoning_level = override.defaultReasoningLevel;
  } else if (override.reasoningLevels !== undefined
    && typeof model.default_reasoning_level === 'string'
    && !model.supported_reasoning_levels.some((level) => level.effort === model.default_reasoning_level)) {
    // Explicit reasoning levels replace the template/borrowed levels. Keep an
    // inherited default only when the explicit list still contains it; an
    // explicit defaultReasoningLevel above always wins, even when empty.
    delete model.default_reasoning_level;
  }
  if (override.serviceTiers !== undefined) {
    model.service_tiers = override.serviceTiers.map((tier) => equivalenceMode
      ? { ...tier }
      : ({ ...tier, description: typeof tier.description === 'string' ? tier.description : '' }));
  }
  if (override.additionalSpeedTiers !== undefined) {
    model.additional_speed_tiers = [...override.additionalSpeedTiers];
  }
  if (override.defaultServiceTier !== undefined) {
    model.default_service_tier = override.defaultServiceTier;
  } else if (override.serviceTiers !== undefined && typeof model.default_service_tier === 'string'
    && !model.service_tiers.some((tier) => tier && tier.id === model.default_service_tier)) {
    delete model.default_service_tier;
  }
}

// Refresh rows are pre-validated per contract and stored in contract-specific
// tables; general routes consume the general-normalized Map and equivalence
// routes the original-shape Map, selected before native gap-filling. There is
// deliberately no post-hoc normalization or O(n) template identity scan here.

function descriptor(id, meta, route, native = null) {
  const bundled = exactTemplateFor(id, route.equivalenceMode);
  const borrowing = !bundled && route.inheritLowerFamilyTemplates;
  const borrowed = borrowing ? lowerFamilyTemplateFor(id, route.equivalenceMode, route.equivalenceMode) : null;
  const model = bundled
    ? cloneTemplate(bundled)
    : (borrowed ? (() => {
      const base = minimalDescriptor(id, route, meta);
      applyLowerFamilyBorrow(base, borrowed, route.inheritBaseTiers, route.equivalenceMode);
      return base;
    })() : minimalDescriptor(id, route, meta));

  // A route that does not declare this gateway's speed tiers (or has no
  // evidence for them) must not publish the bundled catalog's tiers either.
  if (bundled && !route.inheritBaseTiers) {
    delete model.service_tiers;
    delete model.additional_speed_tiers;
    delete model.default_service_tier;
  }
  applySpeedTierFilter(model, route.speedTierFilter, route.equivalenceMode);

  const override = mergedModelOverride(route, id);
  applyModelOverride(model, override, route.manualSpeedTiersReplace, route.equivalenceMode);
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
      .map((tier) => route.equivalenceMode
        ? { ...tier }
        : ({ ...tier, description: typeof tier.description === 'string' ? tier.description : '' }));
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
      // General mode keeps an existing template default; equivalence mode
      // mirrors native spread where a valid native default replaces a stale one.
      if (!explicitDefault && hasValidDefault
        && (route.equivalenceMode || model.default_reasoning_level === undefined)) {
        model.default_reasoning_level = native.defaultReasoningLevel;
      }
    }
  }
  return model;
}

// Trusted local Codex refresh. The CLI path comes only from the static
// installation policy module (deployment-policy.mjs); configuration can merely
// assert one exact path and is never used as a fallback for spawning. It is
// spawned directly without a shell and receives a fixed minimal environment
// (no inherited credentials). Only a complete, bounded, string-only
// `debug models --bundled` output replaces the in-memory template table.
// Concurrent catalog requests share one in-flight extraction; a failed run
// keeps the previous good table and is not retried until retryIntervalMs.
const REFRESH_EMPTY_ENV = { PATH: '/usr/bin:/bin', HOME: '/nonexistent', TMPDIR: '/tmp' };

function installSignature(cli) {
  try {
    const real = realpathSync(cli);
    const info = statSync(real);
    if (!info.isFile()) return null;
    // The nearest package.json under the resolved CLI's directory carries the
    // package version; a missing one still lets a path change trigger refresh.
    let version = '';
    let dir = dirname(real);
    for (let depth = 0; depth < 4; depth += 1) {
      try {
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
        if (pkg && typeof pkg.version === 'string' && pkg.version) { version = pkg.version; break; }
      } catch {}
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return { real, version, mtimeMs: info.mtimeMs, size: info.size };
  } catch {
    return null;
  }
}

function checkNullableString(value, label) {
  if (value !== undefined && value !== null && typeof value !== 'string') {
    throw new Error(`refresh_output_invalid: ${label}`);
  }
}

// Strict speed-field validation: compatible with `null`/missing descriptions
// (normalized later) but rejects non-string / malformed speed fields rather
// than silently dropping invalid upstream data into the template table.
function validateRefreshedSpeedFields(model) {
  const fail = () => { throw new Error('refresh_output_invalid: speed'); };
  if (model.service_tiers !== undefined && model.service_tiers !== null) {
    if (!Array.isArray(model.service_tiers)) fail();
    for (const tier of model.service_tiers) {
      if (!tier || typeof tier !== 'object' || Array.isArray(tier)) fail();
      if (typeof tier.id !== 'string' || tier.id.trim() === '') fail();
      if (typeof tier.name !== 'string' || tier.name.trim() === '') fail();
      checkNullableString(tier.description, 'service_tiers.description');
    }
  }
  if (model.additional_speed_tiers !== undefined && model.additional_speed_tiers !== null) {
    if (!Array.isArray(model.additional_speed_tiers)) fail();
    if (model.additional_speed_tiers.some((entry) => typeof entry !== 'string' || entry.trim() === '')) fail();
  }
  if (model.default_service_tier !== undefined && model.default_service_tier !== null
    && (typeof model.default_service_tier !== 'string' || model.default_service_tier.trim() === '')) fail();
  // Accepted aliases in bundled Codex models.json (snake_case only).
  for (const key of ['additional_speed_tiers', 'default_service_tier']) {
    if (model[key] === null) delete model[key];
  }
  if (model.service_tiers === null) delete model.service_tiers;
}

function refreshValidationMode() {
  const routes = [...(CONFIG.routes?.values() || [])];
  const eqCount = routes.filter((route) => route.equivalenceMode === true).length;
  if (eqCount === 0) return 'general';
  if (eqCount === routes.length) return 'equivalence';
  return 'mixed';
}

// Equivalence refresh contract mirrors the reference validateOfficialModels:
// 1..2000 unique slugs, speed fields must be arrays whenever present (null is
// rejected, never normalized away), tier id/name strings, additional_speed_tiers
// strings, non-empty effort strings and string/null default_reasoning_level.
// Rows are stored without field mutation so original template shapes survive.
function validateEquivRefreshedModel(m, seen) {
  const fail = () => { throw new Error('refresh_output_invalid: equivalence'); };
  if (!m || typeof m !== 'object' || Array.isArray(m)) fail();
  if (typeof m.slug !== 'string' || !ID_RE.test(m.slug) || seen.has(m.slug)) fail();
  if (m.display_name !== undefined && typeof m.display_name !== 'string') fail();
  if (m.default_reasoning_level !== undefined && m.default_reasoning_level !== null
    && typeof m.default_reasoning_level !== 'string') fail();
  if (m.supported_reasoning_levels !== undefined) {
    if (!Array.isArray(m.supported_reasoning_levels)) fail();
    for (const level of m.supported_reasoning_levels) {
      if (!level || typeof level !== 'object' || Array.isArray(level)
        || typeof level.effort !== 'string' || !level.effort) fail();
    }
  }
  if (m.service_tiers !== undefined) {
    if (!Array.isArray(m.service_tiers)) fail();
    for (const tier of m.service_tiers) {
      if (!tier || typeof tier !== 'object' || Array.isArray(tier)
        || typeof tier.id !== 'string' || typeof tier.name !== 'string') fail();
    }
  }
  if (m.additional_speed_tiers !== undefined) {
    if (!Array.isArray(m.additional_speed_tiers)
      || !m.additional_speed_tiers.every((x) => typeof x === 'string')) fail();
  }
  seen.add(m.slug);
}

function validateGeneralRefreshRows(parsed) {
  const map = new Map();
  for (const model of parsed.models) {
    if (!model || typeof model !== 'object' || Array.isArray(model)) throw new Error('refresh_output_invalid');
    if (typeof model.slug !== 'string' || !ID_RE.test(model.slug)) throw new Error('refresh_output_invalid');
    if (map.has(model.slug)) throw new Error('refresh_output_invalid');
    // display_name must be a non-empty string when present; wrong types or
    // empty values reject the whole batch rather than silently dropping one.
    if (model.display_name !== undefined
      && (typeof model.display_name !== 'string' || model.display_name.trim() === '')) {
      throw new Error('refresh_output_invalid: display_name');
    }
    if (model.description !== undefined && model.description !== null
      && typeof model.description !== 'string') {
      throw new Error('refresh_output_invalid: description');
    }
    if (model.description === null) delete model.description;
    if (model.context_window != null
      && (!Number.isSafeInteger(model.context_window) || model.context_window <= 0)) {
      throw new Error('refresh_output_invalid: context_window');
    }
    const efforts = new Set();
    if (model.supported_reasoning_levels !== undefined && model.supported_reasoning_levels !== null) {
      if (!Array.isArray(model.supported_reasoning_levels)) throw new Error('refresh_output_invalid');
      for (const level of model.supported_reasoning_levels) {
        if (!level || typeof level !== 'object' || Array.isArray(level)) throw new Error('refresh_output_invalid');
        if (!REASONING_EFFORTS.has(level.effort) || efforts.has(level.effort)) {
          throw new Error('refresh_output_invalid: effort');
        }
        efforts.add(level.effort);
        // description may be null in bundled output; normalize to '' below and
        // never reject a template for it.
        checkNullableString(level.description, 'reasoning_level.description');
        if (level.description === undefined || level.description === null) level.description = '';
      }
    }
    if (model.default_reasoning_level !== undefined && model.default_reasoning_level !== null
      && !efforts.has(model.default_reasoning_level)) {
      throw new Error('refresh_output_invalid: default_reasoning_level');
    }
    if (model.default_reasoning_level === null) delete model.default_reasoning_level;
    if (model.supported_reasoning_levels === null) delete model.supported_reasoning_levels;
    validateRefreshedSpeedFields(model);
    map.set(model.slug, model);
  }
  if (map.size === 0) throw new Error('refresh_output_empty');
  return map;
}

function parseRefreshedModels(text) {
  if (Buffer.byteLength(text, 'utf8') > (CONFIG.codexRefresh?.maxBytes ?? REFRESH_DEFAULTS.maxBytes)) {
    throw new Error('refresh_output_too_large');
  }
  const parsed = JSON.parse(text);
  const mode = refreshValidationMode();
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.models)) {
    throw new Error('refresh_output_invalid');
  }
  if (mode === 'general') {
    if (parsed.models.length > REFRESH_MAX_MODELS) throw new Error('refresh_output_invalid');
    const general = validateGeneralRefreshRows(parsed);
    return { general, equivalence: null };
  }
  if (parsed.models.length < 1 || parsed.models.length > 2000) {
    throw new Error('refresh_output_invalid');
  }
  const equivalence = new Map();
  const seen = new Set();
  for (const model of parsed.models) {
    validateEquivRefreshedModel(model, seen);
    equivalence.set(model.slug, model);
  }
  if (mode === 'mixed') {
    // Mixed routes (some equivalenceMode true, some false) share one refresh
    // batch: require the batch to pass BOTH contracts (stricter intersection).
    // The returned general-normalized Map is kept for general routes; the
    // original unmutated rows are kept for equivalence routes. Exact and
    // borrowed lookups select the contract table before gap-filling.
    const general = validateGeneralRefreshRows(structuredClone(parsed));
    return { general, equivalence };
  }
  return { general: null, equivalence };
}

const REFRESH = {
  successSig: null,
  templates: null,
  inflight: null,
  lastFailureAt: 0,
  failureSig: null,
  generation: 0,
};

function killChildProcessGroup(child) {
  // On POSIX the refresh CLI is spawned as its own process-group leader
  // (detached: true), so a wrapper script and any helper children it started
  // share one group. Killing the group cleans up the whole tree on timeout,
  // output overflow, startup failure or request-budget cancellation.
  if (!child || !child.pid) return;
  if (process.platform !== 'win32') {
    try { process.kill(-child.pid, 'SIGKILL'); return; } catch {}
  }
  try { child.kill('SIGKILL'); } catch {}
}

async function runCodexBundled(refresh) {
  return await new Promise((resolve, reject) => {
    // Include the running Node binary's directory so a trusted CLI whose
    // shebang is `#!/usr/bin/env node` (for example a mise-installed Codex)
    // resolves under this minimal, credential-free environment.
    const nodeDir = dirname(process.execPath);
    const path = REFRESH_EMPTY_ENV.PATH.split(':').includes(nodeDir)
      ? REFRESH_EMPTY_ENV.PATH
      : `${nodeDir}:${REFRESH_EMPTY_ENV.PATH}`;
    // Resolve the static policy entry again at the spawn boundary; never use
    // the configured path to spawn.
    const trustedCli = resolveTrustedCodexCli(refresh.cli);
    if (trustedCli === null) {
      throw new Error('refresh_spawn_failed');
    }
    const child = spawn(trustedCli, ['debug', 'models', '--bundled'], {
      env: { ...REFRESH_EMPTY_ENV, PATH: path },
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      detached: process.platform !== 'win32',
    });
    const stdoutChunks = [];
    let bytes = 0;
    let settled = false;
    let timer = null;
    // `kill` is only set for the failure paths that must stop the child tree
    // (timeout, output overflow, spawn failure): on a normal close the child
    // has already exited and its PID may have been recycled, so never signal
    // it again. The refresh timeout and maxBytes bound the shared extraction
    // independently of any single catalog request's remaining budget.
    const finish = (error, value, kill = false) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (kill) killChildProcessGroup(child);
      if (error) reject(error); else resolve(value);
    };
    // Map the validated timeout to one of the fixed finite constants so the
    // timer never takes an arbitrary duration from configuration.
    const timerMs = refresh.timeoutMs === REFRESH_TIMEOUT_FAST_MS
      ? REFRESH_TIMEOUT_FAST_MS : REFRESH_TIMEOUT_DEFAULT_MS;
    timer = setTimeout(() => finish(new Error('refresh_timeout'), undefined, true), timerMs);
    child.stdout.on('data', (chunk) => {
      if (settled) return;
      bytes += chunk.length;
      if (bytes > refresh.maxBytes) {
        finish(new Error('refresh_output_too_large'), undefined, true);
        return;
      }
      stdoutChunks.push(chunk);
    });
    child.stderr.on('data', () => {});
    child.once('error', () => finish(new Error('refresh_spawn_failed'), undefined, true));
    child.once('close', (code) => {
      if (code !== 0) return finish(new Error('refresh_exit_nonzero'));
      try {
        // Decode once after all chunks arrive: a multi-byte UTF-8 character
        // split across chunks must not be converted piecewise.
        finish(null, parseRefreshedModels(Buffer.concat(stdoutChunks).toString('utf8')));
      } catch (error) {
        finish(error);
      }
    });
  });
}

function sameInstall(a, b) {
  return Boolean(a && b && a.real === b.real && a.version === b.version);
}

// Cache key for already-loaded templates: include the file identity so an
// in-place CLI update with an unchanged package version is still detected.
function sameInstallSig(a, b) {
  return sameInstall(a, b) && a.mtimeMs === b.mtimeMs && a.size === b.size;
}

function maybeRefreshCodex() {
  const refresh = CONFIG.codexRefresh;
  if (!refresh || refresh.enabled !== true) return;
  const trustedCli = resolveTrustedCodexCli(refresh.cli);
  if (trustedCli === null) return;
  const sig = installSignature(trustedCli);
  if (!sig) return;
  // Success is keyed only by the install that actually produced the current
  // templates. A failed upgrade keeps the old templates but never marks the
  // new install as succeeded, so it remains eligible for retry.
  if (REFRESH.templates && sameInstallSig(REFRESH.successSig, sig)) return;
  if (REFRESH.inflight) {
    // If the CLI changes while an extraction for the old install is running,
    // its result is discarded and a fresh extraction starts afterwards.
    if (!sameInstallSig(REFRESH.inflight.targetSig, sig)) REFRESH.inflight.state.stale = true;
    return;
  }
  if (REFRESH.lastFailureAt && sameInstallSig(REFRESH.failureSig, sig)
    && Date.now() - REFRESH.lastFailureAt < refresh.retryIntervalMs) return;
  const generation = ++REFRESH.generation;
  const targetSig = sig;
  const state = { stale: false };
  const promise = (async () => {
    try {
      const templates = await runCodexBundled(refresh);
      const latest = installSignature(trustedCli);
      if (state.stale || generation !== REFRESH.generation || !sameInstallSig(latest, targetSig)) return;
      CONFIG.refreshedTemplates = templates;
      REFRESH.templates = templates;
      REFRESH.successSig = targetSig;
      REFRESH.lastFailureAt = 0;
      REFRESH.failureSig = null;
    } catch {
      // Keep previous good templates and the static baseCatalog; back off
      // only for this failing install, leaving any other (upgraded) install
      // free to try immediately.
      if (!state.stale && generation === REFRESH.generation) {
        REFRESH.lastFailureAt = Date.now();
        REFRESH.failureSig = targetSig;
      }
    } finally {
      if (REFRESH.inflight === promise) REFRESH.inflight = null;
      // Also re-extract when the install changed while the child was running
      // even if no request observed the change yet; its result was discarded
      // by the signature check above.
      const current = installSignature(trustedCli);
      if (state.stale || !sameInstallSig(current, targetSig)) maybeRefreshCodex();
    }
  })();
  promise.targetSig = targetSig;
  promise.state = state;
  REFRESH.inflight = promise;
}

async function awaitRefreshWithin(deadline) {
  const pending = REFRESH.inflight;
  if (!pending) return;
  const left = deadline - Date.now();
  if (left <= 0) return;
  let timer;
  try {
    await Promise.race([pending, new Promise((resolve) => {
      timer = setTimeout(resolve, left);
      timer.unref?.();
    })]);
  } finally {
    clearTimeout(timer);
  }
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
function extractIds(payload, allowIds = null, filter = null, limitBeforeFilter = false) {
  const ids = parseIdList(payload);
  if (!ids) return null;
  if (limitBeforeFilter) {
    const capped = ids.slice(0, CONFIG.limits.maxModels);
    const allowed = allowIds ? capped.filter((id) => allowIds.includes(id)) : capped;
    return filterModelIds(allowed, filter);
  }
  const allowed = allowIds ? ids.filter((id) => allowIds.includes(id)) : ids;
  const visible = filterModelIds(allowed, filter);
  return visible.slice(0, CONFIG.limits.maxModels);
}

// Optional native catalog for a route. Runs beside the primary call, shares
// the caller Bearer and the request deadline, and can only gap-fill reasoning
// levels for slugs the primary list already admitted. Any failure degrades to
// an empty map; the primary list, order and status code are unaffected.
function parseNativeEfforts(payload, equivalenceMode = false) {
  let parsed;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return new Map();
  }
  // Equivalence mode keeps the native body bounded only by maxBodyBytes and the
  // shared deadline (like the local reference), without a separate row cap.
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.models)
    || (!equivalenceMode && parsed.models.length > NATIVE_MODELS_MAX)) {
    return new Map();
  }
  const bySlug = new Map();
  for (const entry of parsed.models) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    // Exact slug match, no trimming: a padded slug must never resolve to a
    // different primary id.
    const slug = typeof entry.slug === 'string' ? entry.slug : '';
    if (!ID_RE.test(slug) || (!equivalenceMode && bySlug.has(slug))) continue;
    const rawLevels = entry.supported_reasoning_levels;
    if (!Array.isArray(rawLevels) || rawLevels.length === 0 || rawLevels.length > NATIVE_LEVELS_MAX) continue;
    const seen = new Set();
    const levels = [];
    for (const level of rawLevels) {
      if (!level || typeof level !== 'object' || Array.isArray(level)) continue;
      const effort = typeof level.effort === 'string'
        ? (equivalenceMode ? level.effort : level.effort.trim())
        : '';
      if (!REASONING_EFFORTS.has(effort) || seen.has(effort)) continue;
      seen.add(effort);
      const rawDescription = typeof level.description === 'string' ? level.description.trim() : '';
      levels.push({ effort, description: equivalenceMode ? effort : (rawDescription || effort) });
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

function startNativeCatalog(route, token, deadline, clientVersion = null) {
  const dynamicVersion = route.nativeCatalog.clientVersionFromQuery === true;
  if (dynamicVersion && !clientVersion) return null;
  const controller = new AbortController();
  const promise = (async () => {
    try {
      const left = deadline - Date.now();
      if (left <= 0) return new Map();
      let targetUrl = route.nativeCatalog.url;
      if (dynamicVersion) {
        const u = new URL(route.nativeCatalog.url);
        u.searchParams.set('client_version', clientVersion);
        targetUrl = u.toString();
      }
      const response = await fetch(targetUrl, {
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
      return parseNativeEfforts(await readLimited(response, CONFIG.limits.maxBodyBytes), route.equivalenceMode);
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

// Startup check as documented: begin one extraction if the configured CLI is
// new or changed. The result is shared with concurrent catalog requests.
maybeRefreshCodex();

const server = http.createServer(async (req, res) => {
  const rawUrl = typeof req.url === 'string' ? req.url : '';
  const path = rawUrl.split('?')[0];
  const route = CONFIG.routes.get(path);
  if (!route) {
    send(res, 404, { error: 'not_found' });
    return log(404, 0);
  }
  let clientVersion = null;
  if (route.queryMode === 'client_version') {
    const qi = rawUrl.indexOf('?');
    const q = qi < 0 ? '' : rawUrl.slice(qi + 1);
    const qm = qi < 0 ? null : CLIENT_VERSION_QUERY_RE.exec(q);
    if (rawUrl.length > 256 || rawUrl[0] !== '/' || (q !== '' && !qm)) {
      send(res, 404, { error: 'not_found' });
      return log(404, 0, null, route);
    }
    clientVersion = qm ? qm[1] : null;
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
  // Start the request clock before checking the local CLI install, so any
  // synchronous filesystem inspection for a refresh is charged to this
  // request's shared budget rather than extending it.
  const startedAt = Date.now();
  const deadline = startedAt + CONFIG.limits.totalBudgetMs;
  // Only an authenticated catalog request can observe or trigger a refresh.
  maybeRefreshCodex();
  // One deadline for the primary upstream, metadata and supplement. Optional
  // hops start only after authentication, so a rejected request never produces
  // an outbound call.
  const metadata = route.metadata ? startMetadata(route.metadata, deadline) : null;
  const supplement = route.supplement ? startSupplement(route, token, deadline) : null;
  const nativeCatalog = route.nativeCatalog ? startNativeCatalog(route, token, deadline, clientVersion) : null;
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
  const ids = extractIds(payload, null, route.modelFilter, route.equivalenceMode);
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

  await awaitRefreshWithin(deadline);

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
