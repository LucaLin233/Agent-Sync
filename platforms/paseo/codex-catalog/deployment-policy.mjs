// Deployment-maintained static trust policy for catalog-server.mjs and
// claude-models-sync.mjs. The default is empty: both integrations are disabled.
//
// During installation, the deployer edits this installed copy (same ownership
// and permissions as the service code) and lists exact literal values:
//   * TRUSTED_CODEX_CLIS: absolute paths to trusted local Codex CLI binaries;
//   * TRUSTED_CLAUDE_SYNC_URLS: complete credential-free HTTPS endpoints with
//     no query string and no fragment.
// Never populate this module from environment variables, runtime configuration
// or another dynamic source. Configuration files may only assert an exact
// match against one of these entries; the matched entry itself is used.
export const TRUSTED_CODEX_CLIS = Object.freeze([]);
export const TRUSTED_CLAUDE_SYNC_URLS = Object.freeze([]);
