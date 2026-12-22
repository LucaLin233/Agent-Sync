import { ConfigError } from "./config";
import { parseFrontmatter } from "./shared";

const MAX_FILE_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024;
const MAX_FILES = 100;
const MAX_DIRECTORIES = 100;
const MAX_TREE_BYTES = 8 * 1024 * 1024;

export interface PackageFile {
  path: string;
  content: string;
}

interface Repository {
  owner: string;
  repo: string;
}

interface Snapshot extends Repository {
  commit: string;
  tree: string;
}

interface TreeEntry {
  path: string;
  type: string;
  mode: string;
  size?: number;
}

function invalidLink(): never {
  throw new ConfigError("skill_url_invalid");
}

function partsOf(raw: string): { url: URL; parts: string[] } {
  let url: URL;
  let parts: string[];
  try {
    url = new URL(raw);
    parts = url.pathname.replace(/^\//, "").replace(/\/$/, "").split("/").map(decodeURIComponent);
  } catch {
    return invalidLink();
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash
      || parts.some((part) => !part || part === "." || part === ".." || /[\/\\\0]/.test(part))) {
    return invalidLink();
  }
  return { url, parts };
}

function repoOf(parts: string[]) {
  const [owner, repo] = parts;
  if (!owner || !repo || !/^[a-zA-Z0-9-]+$/.test(owner) || !/^[a-zA-Z0-9_.-]+$/.test(repo)) {
    return invalidLink();
  }
  return { owner, repo };
}

function api(repo: Pick<Repository, "owner" | "repo">, endpoint = ""): string {
  return "https://api.github.com/repos/" + repo.owner + "/" + repo.repo + endpoint;
}

function rawUrl(repo: Repository, rev: string, path: string): string {
  return "https://raw.githubusercontent.com/" + repo.owner + "/" + repo.repo
    + "/" + encodeURIComponent(rev) + "/" + path.split("/").map(encodeURIComponent).join("/");
}

function checkedSha(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{40}$/i.test(value)) {
    throw new ConfigError("skill_download_failed");
  }
  return value;
}

async function resolveCommit(repo: Repository, ref: string, signal: AbortSignal): Promise<Snapshot> {
  const result = JSON.parse(await fetchText(api(repo, "/commits/" + encodeURIComponent(ref)),
    signal, MAX_TOTAL_BYTES));
  return { ...repo, commit: checkedSha(result?.sha), tree: checkedSha(result?.commit?.tree?.sha) };
}

function safePath(path: string): boolean {
  return path.length <= 512 && !/[\\\0]/.test(path)
    && path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

async function fetchText(url: string, signal: AbortSignal, maxBytes: number): Promise<string> {
  const response = await fetch(url, { redirect: "error", signal, headers: { "User-Agent": "Paseo-Agent-Setup" } });
  if (!response.ok || !response.body) throw new ConfigError("skill_download_failed");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new ConfigError("file_too_large");
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
  } catch {
    throw new ConfigError("content_invalid");
  }
}

async function readTree(snapshot: Snapshot, signal: AbortSignal): Promise<TreeEntry[]> {
  const endpoint = "/git/trees/" + encodeURIComponent(snapshot.tree) + "?recursive=1";
  const result = JSON.parse(await fetchText(api(snapshot, endpoint), signal, MAX_TREE_BYTES));
  if (!Array.isArray(result.tree) || result.truncated) throw new ConfigError("skill_download_failed");
  return result.tree;
}

function regularFile(entry: TreeEntry): boolean {
  return entry.type === "blob" && (entry.mode === "100644" || entry.mode === "100755");
}

async function packageAt(
  snapshot: Snapshot,
  tree: TreeEntry[],
  directory: string,
  signal: AbortSignal,
  reuse?: { path: string; content: string },
): Promise<PackageFile[]> {
  const prefix = directory ? directory + "/" : "";
  const entries = tree.filter((entry) => entry.path.startsWith(prefix));
  if (!entries.some((entry) => entry.path === prefix + "SKILL.md" && regularFile(entry))) {
    throw new ConfigError("skill_md_missing");
  }
  const files: TreeEntry[] = [];
  let size = 0;
  let directories = 0;
  for (const entry of entries) {
    if (!safePath(entry.path.slice(prefix.length))) throw new ConfigError("path_invalid");
    if (entry.type === "tree") {
      if (++directories > MAX_DIRECTORIES) throw new ConfigError("files_count_invalid");
      continue;
    }
    if (!regularFile(entry)) throw new ConfigError("skill_special_file");
    if (!Number.isInteger(entry.size) || entry.size! < 0) throw new ConfigError("skill_download_failed");
    if (entry.size! > MAX_FILE_BYTES) throw new ConfigError("file_too_large");
    size += entry.size!;
    if (size > MAX_TOTAL_BYTES) throw new ConfigError("package_too_large");
    files.push(entry);
    if (files.length > MAX_FILES) throw new ConfigError("files_count_invalid");
  }

  const output: PackageFile[] = [];
  for (let index = 0; index < files.length; index += 8) {
    output.push(...await Promise.all(files.slice(index, index + 8).map(async (entry) => ({
      path: entry.path.slice(prefix.length),
      content: reuse?.path === entry.path
        ? reuse.content
        : await fetchText(rawUrl(snapshot, snapshot.commit, entry.path), signal, MAX_FILE_BYTES),
    }))));
  }
  return output;
}

async function resolveSkillsSh(parts: string[], signal: AbortSignal): Promise<PackageFile[]> {
  if (parts.length !== 3) return invalidLink();
  const slug = parts[2];
  const coordinates = repoOf(parts);
  const info = JSON.parse(await fetchText(api(coordinates), signal, MAX_TOTAL_BYTES));
  if (typeof info.default_branch !== "string" || !info.default_branch) {
    throw new ConfigError("skill_download_failed");
  }
  const snapshot = await resolveCommit(coordinates, info.default_branch, signal);
  const tree = await readTree(snapshot, signal);
  const candidates = tree.filter((entry) =>
    regularFile(entry) && safePath(entry.path)
    && (entry.path === "SKILL.md" || entry.path.endsWith("/SKILL.md")));
  if (candidates.length > 60) throw new ConfigError("skill_directory_required");
  const matches: { entry: TreeEntry; content: string }[] = [];
  for (let index = 0; index < candidates.length; index += 8) {
    const batch = await Promise.all(candidates.slice(index, index + 8).map(async (entry) => {
      const content = await fetchText(rawUrl(snapshot, snapshot.commit, entry.path), signal, MAX_FILE_BYTES);
      return parseFrontmatter(content).name === slug ? { entry, content } : null;
    }));
    matches.push(...batch.filter((match): match is { entry: TreeEntry; content: string } => match !== null));
  }
  if (matches.length !== 1) throw new ConfigError("skill_directory_required");
  const match = matches[0];
  const directory = match.entry.path.slice(0, -"SKILL.md".length).replace(/\/$/, "");
  return packageAt(snapshot, tree, directory, signal, { path: match.entry.path, content: match.content });
}

export async function downloadSkill(link: string): Promise<PackageFile[]> {
  const { url, parts } = partsOf(link);
  const signal = AbortSignal.timeout(20_000);
  try {
    if (url.hostname === "skills.sh" || url.hostname === "www.skills.sh") {
      return await resolveSkillsSh(parts, signal);
    }
    if (url.hostname === "raw.githubusercontent.com") {
      repoOf(parts);
      if (parts.length < 4 || parts.at(-1) !== "SKILL.md") return invalidLink();
      return [{ path: "SKILL.md", content: await fetchText(url.href, signal, MAX_FILE_BYTES) }];
    }
    if (url.hostname !== "github.com") return invalidLink();
    const repo = repoOf(parts);
    const ref = parts[3];
    const path = parts.slice(4).join("/");
    if (!ref || !safePath(path)) return invalidLink();
    if (parts[2] === "blob" && parts.at(-1) === "SKILL.md") {
      return [{ path: "SKILL.md", content: await fetchText(rawUrl(repo, ref, path), signal, MAX_FILE_BYTES) }];
    }
    if (parts[2] !== "tree") return invalidLink();
    const snapshot = await resolveCommit(repo, ref, signal);
    return await packageAt(snapshot, await readTree(snapshot, signal), path, signal);
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError("skill_download_failed");
  }
}
