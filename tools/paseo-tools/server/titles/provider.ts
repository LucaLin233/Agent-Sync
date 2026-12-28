import type { PaseoApi } from "./paseo-types";
import type { ChineseTitlesSettings } from "../../shared/titles/settings";

interface ProviderOverride {
  extends?: string;
  label?: string;
}

interface ProviderModel {
  id: string;
  label?: string;
  isDefault?: boolean;
  isSelectable?: boolean;
  defaultThinkingOptionId?: string;
  thinkingOptions?: readonly { id: string; label?: string; isDefault?: boolean }[];
}

interface ProviderEntry {
  provider: string;
  status: string;
  enabled?: boolean;
  label?: string;
  models?: readonly ProviderModel[];
}

export interface TitleProviderCatalog {
  providers: Array<{
    id: string;
    label: string;
    models: Array<{
      id: string;
      label: string;
      isDefault: boolean;
      defaultThinkingOptionId?: string;
      thinkingOptions: Array<{ id: string; label: string; isDefault: boolean }>;
    }>;
  }>;
}

export interface ResolvedTitleProvider {
  provider: string;
  model: string;
  thinkingOptionId?: string;
  /** The base provider behind the `extends` chain; only picks native helper options. */
  family: string;
}

/** The base provider an alias derives from; an unknown alias keeps its own id. */
function providerFamily(provider: string, overrides: Record<string, ProviderOverride>): string {
  let current = provider;
  for (let depth = 0; depth < 6; depth += 1) {
    const next = overrides[current]?.extends?.trim();
    if (!next) return current;
    current = next;
  }
  return current;
}

function selectModel(models: readonly ProviderModel[], configured: string): ProviderModel | null {
  // A saved choice keeps running even if it is no longer offered in the picker.
  if (configured) return models.find((model) => model.id === configured) ?? null;
  const selectable = models.filter((model) => model.isSelectable !== false);
  return selectable.find((model) => model.isDefault) ?? selectable[0] ?? null;
}

function thinkingFor(model: ProviderModel, configured: string): string | undefined {
  if (configured && model.thinkingOptions?.some((option) => option.id === configured)) return configured;
  return model.defaultThinkingOptionId;
}

async function modelsFor(paseo: PaseoApi, provider: string, entry?: ProviderEntry): Promise<readonly ProviderModel[]> {
  if (entry?.models && entry.models.length > 0) return entry.models;
  const catalog = await paseo.providers.listModels(provider);
  return (catalog.models ?? []) as unknown as readonly ProviderModel[];
}

async function readyEntries(paseo: PaseoApi): Promise<ProviderEntry[]> {
  const snapshot = await paseo.providers.snapshot();
  const entries = (snapshot.entries ?? []) as unknown as ProviderEntry[];
  // Snapshot order is the daemon's provider order (config order among the
  // enabled providers), so auto-detection keeps the configured sequence.
  return entries.filter((entry) => entry.enabled !== false && entry.status === "ready");
}

/**
 * The provider the helper will run on. A saved provider/model wins; otherwise
 * the first ready provider with a usable model, in daemon order.
 *
 * The only per-provider branch left is the native option set the helper needs
 * (`options` is validated strictly by each provider), so `family` still reads
 * the `extends` record — at generation time only.
 */
export async function resolveTitleProvider(
  paseo: PaseoApi,
  settings: ChineseTitlesSettings,
  isActive: () => boolean = () => true,
): Promise<ResolvedTitleProvider | null> {
  if (!isActive()) return null;
  const entries = await readyEntries(paseo);
  // The caller can be disposed or reloaded while the snapshot is in flight;
  // do not issue the next external read for an instance that is no longer live.
  if (!isActive()) return null;
  const config = await paseo.config.get();
  if (!isActive()) return null;
  const overrides = ((config.config.providers ?? {}) as Record<string, ProviderOverride>);

  const resolved = (entry: ProviderEntry, model: ProviderModel): ResolvedTitleProvider => ({
    provider: entry.provider,
    model: model.id,
    thinkingOptionId: thinkingFor(model, settings.thinkingOptionId),
    family: providerFamily(entry.provider, overrides),
  });

  if (settings.provider) {
    const entry = entries.find((candidate) => candidate.provider === settings.provider);
    if (!entry) throw new Error(`Provider ${settings.provider} is not configured, enabled or ready.`);
    if (!isActive()) return null;
    const models = await modelsFor(paseo, entry.provider, entry);
    if (!isActive()) return null;
    const model = selectModel(models, settings.model);
    if (!model) throw new Error(`Provider ${entry.provider} has no usable model.`);
    return resolved(entry, model);
  }

  for (const entry of entries) {
    if (!isActive()) return null;
    const models = await modelsFor(paseo, entry.provider, entry).catch(() => []);
    if (!isActive()) return null;
    const model = selectModel(models, settings.model);
    if (!model) continue;
    return resolved(entry, model);
  }
  throw new Error("No ready, enabled provider with a usable model is configured.");
}

/** Non-secret catalog for the settings screen: ready, enabled providers with selectable models. */
export async function listTitleProviderOptions(paseo: PaseoApi): Promise<TitleProviderCatalog> {
  const providers: TitleProviderCatalog["providers"] = [];
  for (const entry of await readyEntries(paseo)) {
    const models = await modelsFor(paseo, entry.provider, entry).catch(() => []);
    const selectable = models.filter((model) => model.isSelectable !== false);
    if (selectable.length === 0) continue;
    providers.push({
      id: entry.provider,
      label: entry.label?.trim() || entry.provider,
      models: selectable.map((model) => ({
        id: model.id,
        label: model.label?.trim() || model.id,
        isDefault: model.isDefault === true,
        ...(model.defaultThinkingOptionId ? { defaultThinkingOptionId: model.defaultThinkingOptionId } : {}),
        thinkingOptions: (model.thinkingOptions ?? []).map((option) => ({
          id: option.id,
          label: option.label?.trim() || option.id,
          isDefault: option.isDefault === true,
        })),
      })),
    });
  }
  return { providers };
}
