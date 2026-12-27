import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

export type TitleStatus = "legacy" | "pending" | "generating" | "done" | "skipped" | "error";

export interface EntityTitleState {
  status: TitleStatus;
  title?: string;
  previousTitle?: string | null;
  at: string;
  error?: string;
  /** How many automatic model attempts this entity has already spent. */
  attempts?: number;
  /** The completed turn of the last attempt; a duplicate event on it never retries. */
  lastTurnId?: string | null;
  /** True once the one-time repair of a legacy done+model_failed entry was spent. */
  repairUsed?: boolean;
  /** True once a workspace spent its one model retry after a fallback title. */
  retryUsed?: boolean;
  /** The agent's workspace, recorded so a finished agent can skip untouched turns. */
  workspaceId?: string;
}

export interface ChineseTitlesState {
  version: 1;
  initialized: boolean;
  installedAt: string;
  projects: Record<string, EntityTitleState>;
  workspaces: Record<string, EntityTitleState>;
  agents: Record<string, EntityTitleState>;
}

/** Stable OS-home base; PASEO_HOME is used only as a hash namespace, never as a path. */
function pluginRoot(): string {
  const configured = process.env.PASEO_HOME?.trim() || join(homedir(), ".paseo");
  const namespace = createHash("sha256").update(configured).digest("hex").slice(0, 32);
  return resolve(homedir(), ".paseo", "plugin-data", "paseo-chinese-titles", "daemons", namespace);
}

/** Resolve a path and prove it stays inside this plugin's data directory. */
export function assertPluginPath(candidate: string): string {
  const root = pluginRoot();
  const resolved = resolve(candidate);
  if (resolved === root || resolved.startsWith(`${root}${sep}`)) return resolved;
  throw new Error("Plugin path escapes its data directory");
}

/** Build a path from fixed, separator-free segments only. */
export function safePluginPath(...segments: string[]): string {
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || segment.includes("/") || segment.includes("\\")) {
      throw new Error("Invalid plugin path segment");
    }
  }
  return assertPluginPath(join(pluginRoot(), ...segments));
}

export function pluginDataDir(): string {
  return assertPluginPath(pluginRoot());
}

export function helperDirectory(): string {
  return safePluginPath("helper");
}

export function isInsideDirectory(path: string | null | undefined, directory: string): boolean {
  if (!path) return false;
  const normalizedPath = resolve(path);
  const normalizedDirectory = resolve(directory);
  return normalizedPath === normalizedDirectory || normalizedPath.startsWith(`${normalizedDirectory}${sep}`);
}

export function newState(): ChineseTitlesState {
  return {
    version: 1,
    initialized: false,
    installedAt: new Date().toISOString(),
    projects: {},
    workspaces: {},
    agents: {},
  };
}

export async function loadState(): Promise<ChineseTitlesState> {
  const file = safePluginPath("state.json");
  try {
    const raw = await fs.readFile(file, "utf8");
    const parsed = JSON.parse(raw) as Partial<ChineseTitlesState>;
    if (parsed?.version !== 1) return newState();
    return {
      version: 1,
      initialized: parsed.initialized === true,
      installedAt: typeof parsed.installedAt === "string" ? parsed.installedAt : new Date().toISOString(),
      projects: parsed.projects ?? {},
      workspaces: parsed.workspaces ?? {},
      agents: parsed.agents ?? {},
    };
  } catch {
    return newState();
  }
}

let writeChain: Promise<void> = Promise.resolve();
let tempSequence = 0;

/**
 * Queue one atomic snapshot write behind the previous one. Each call still
 * snapshots immediately, so the writes keep the order they were requested in.
 * A failed write rejects only its own caller: the chain continues with the next
 * snapshot instead of staying rejected forever, and the temp file this write
 * created is removed before its real error is rethrown.
 */
export function saveState(
  state: ChineseTitlesState,
  isActive: () => boolean = () => true,
): Promise<void> {
  const snapshot = JSON.stringify(state, null, 2);
  const run = writeChain.then(async () => {
    // A disposed engine may have queued a save before its owner stopped. The
    // snapshot must never overwrite the state a fresh engine has since loaded.
    if (!isActive()) return;
    const dir = pluginDataDir();
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const file = safePluginPath("state.json");
    tempSequence += 1;
    const temp = safePluginPath(`.state-${process.pid}-${Date.now()}-${tempSequence}.tmp`);
    try {
      await fs.writeFile(temp, snapshot, { encoding: "utf8", mode: 0o600 });
      // The engine can be disposed while the write itself is blocked. Check
      // again immediately before the atomic replace and drop the temp file.
      if (!isActive()) {
        await fs.rm(temp, { force: true }).catch(() => undefined);
        return;
      }
      await fs.rename(temp, file);
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
  });
  // The chain must survive this write's failure; the caller still sees it.
  writeChain = run.catch(() => undefined);
  return run;
}

export function markBaseline(
  state: ChineseTitlesState,
  projects: readonly string[],
  workspaces: readonly string[],
  agents: readonly string[],
): boolean {
  if (state.initialized) return false;
  const now = new Date().toISOString();
  for (const id of projects) state.projects[id] ??= { status: "legacy", at: now };
  for (const id of workspaces) state.workspaces[id] ??= { status: "legacy", at: now };
  for (const id of agents) state.agents[id] ??= { status: "legacy", at: now };
  state.initialized = true;
  return true;
}
