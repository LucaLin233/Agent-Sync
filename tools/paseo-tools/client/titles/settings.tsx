import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { Text } from "../fonts/text";
import { CHINESE_TITLES_SETTINGS, type ChineseTitlesSettings } from "../../shared/titles/settings";
import { titleCatalogRpc } from "../../shared/titles/rpc";

interface CatalogModel {
  id: string;
  label: string;
  isDefault: boolean;
  defaultThinkingOptionId?: string;
  thinkingOptions: Array<{ id: string; label: string; isDefault: boolean }>;
}
interface CatalogProvider {
  id: string;
  label: string;
  models: CatalogModel[];
}
interface Catalog {
  providers: CatalogProvider[];
}

function describeSaveFailure(saveError: string | null): string {
  if (!saveError) return "保存失败；设置可能已被其他客户端更新，请重试。";
  if (/revision|conflict|mismatch|stale|冲突/i.test(saveError)) {
    return `保存冲突：版本已被其他客户端更新（${saveError}），请重载后重试。`;
  }
  return `保存失败：${saveError}`;
}

/** The settings document is flat; compare every field so a remote edit is never ignored. */
function sameDocument(a: ChineseTitlesSettings, b: ChineseTitlesSettings): boolean {
  const left = a as unknown as Record<string, unknown>;
  const right = b as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (!Object.is(left[key], right[key])) return false;
  }
  return true;
}

export function ChineseTitlesSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(CHINESE_TITLES_SETTINGS);
  const loadCatalog = useRpc(titleCatalogRpc);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogState, setCatalogState] = useState<"loading" | "ready" | "error">("loading");
  const [draft, setDraft] = useState<{ values: ChineseTitlesSettings; revision: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latestRevision = useRef<string | null>(null);
  const latestValues = useRef<ChineseTitlesSettings | null>(null);
  const latestSaveError = useRef<string | null>(null);
  const pendingSwitchRevision = useRef<{ baseRevision: string; expected: ChineseTitlesSettings } | null>(null);
  if (settings.status === "ready") {
    latestRevision.current = settings.revision;
    latestValues.current = settings.values;
    latestSaveError.current = settings.saveError;
  }
  const ready = settings.status === "ready";
  const enabled = ready ? settings.values.enabled : null;
  const committedRevision = ready ? settings.revision : null;
  const committedValues = ready ? settings.values : null;

  // Reload the provider catalog whenever the module is turned on, including
  // entering the page while it is off and enabling it afterwards, or turning it
  // off and on again. The previous mount-only load left a stale empty catalog.
  useEffect(() => {
    if (!ready) return;
    if (!enabled) {
      setCatalog(null);
      setCatalogState("ready");
      return;
    }
    let alive = true;
    setCatalogState("loading");
    void loadCatalog({}).then(
      (result) => {
        if (!alive) return;
        setCatalog(result);
        setCatalogState("ready");
      },
      () => {
        if (!alive) return;
        setCatalogState("error");
      },
    );
    return () => { alive = false; };
  }, [loadCatalog, ready, enabled]);

  // A successful master-switch save advances the document revision without
  // committing the rest of the draft. Move the open draft's base revision
  // forward by exactly that committed save, so "保存设置" does not report a
  // false conflict later; an unrelated remote save must still conflict.
  useEffect(() => {
    if (!ready) return;
    const pending = pendingSwitchRevision.current;
    if (!pending) return;
    if (settings.revision === pending.baseRevision) return;
    pendingSwitchRevision.current = null;
    // Only the exact switch-only document we submitted allows the draft base
    // to move forward; a later revision with any other field changed is a
    // remote edit and must keep the draft's old revision so saving conflicts.
    if (!sameDocument(settings.values, pending.expected)) return;
    setDraft((current) => (
      current && current.revision === pending.baseRevision
        ? { ...current, revision: settings.revision }
        : current
    ));
  }, [ready, committedRevision, committedValues]);

  if (settings.status === "loading") {
    return <Text style={{ color: theme.colors.foregroundMuted }}>正在读取设置…</Text>;
  }
  if (settings.status !== "ready") {
    return <Text style={{ color: theme.colors.statusDanger }}>{settings.error}</Text>;
  }

  // The master switch applies immediately and is never part of the draft; the
  // naming controls below keep the draft-and-save behaviour.
  const values: ChineseTitlesSettings = draft
    ? { ...draft.values, enabled: settings.values.enabled }
    : settings.values;
  const update = (patch: Partial<ChineseTitlesSettings>) => {
    setError(null);
    setDraft((current) => ({
      values: { ...(current?.values ?? settings.values), ...patch, enabled: settings.values.enabled },
      revision: current?.revision ?? settings.revision,
    }));
  };
  const save = () => {
    if (!draft || settings.saving) return;
    setError(null);
    const next = { ...draft.values, enabled: settings.values.enabled };
    const baseRevision = draft.revision;
    void settings.save(next, baseRevision).then((ok) => {
      if (ok) {
        setDraft(null);
        setError(null);
      } else {
        setError(describeSaveFailure(latestSaveError.current));
      }
    });
  };
  const toggleEnabled = (nextEnabled: boolean) => {
    if (settings.saving) return;
    setError(null);
    const baseRevision = settings.revision;
    const expected: ChineseTitlesSettings = { ...settings.values, enabled: nextEnabled };
    void settings.save(expected, baseRevision).then((ok) => {
      if (!ok) {
        setError(describeSaveFailure(latestSaveError.current));
        return;
      }
      setError(null);
      // Only an already-open draft has a base revision to advance. A switch
      // with no draft simply saves the master switch.
      if (!draft) return;
      const revision = latestRevision.current;
      const committed = latestValues.current;
      if (revision && revision !== baseRevision) {
        // Advance only when the settled document is exactly the switch-only
        // document we submitted; a remote edit at a later revision must leave
        // the draft's old base so the next save reports a conflict.
        if (committed && sameDocument(committed, expected)) {
          setDraft((current) => (
            current && current.revision === baseRevision ? { ...current, revision } : current
          ));
        }
        return;
      }
      pendingSwitchRevision.current = { baseRevision, expected };
    });
  };
  // The SDK publishes saveError in a following render; prefer it over the
  // generic message stored when save() resolved false.
  const saveFailure = settings.saveError ? describeSaveFailure(settings.saveError) : error;

  const providerOptions = [
    { value: "", label: "自动选择就绪的 provider" },
    ...(catalog?.providers ?? []).map((provider) => ({ value: provider.id, label: provider.label })),
  ];
  if (values.provider && !providerOptions.some((option) => option.value === values.provider)) {
    providerOptions.push({ value: values.provider, label: `不可用：${values.provider}` });
  }
  const selectedProvider = catalog?.providers.find((provider) => provider.id === values.provider);
  const modelOptions = values.provider
    ? [
        { value: "", label: "模型默认" },
        ...(selectedProvider?.models ?? []).map((model) => ({ value: model.id, label: model.label })),
      ]
    : [{ value: "", label: "自动模型" }];
  if (values.model && !modelOptions.some((option) => option.value === values.model)) {
    modelOptions.push({ value: values.model, label: `不可用：${values.model}` });
  }
  const selectedModel = selectedProvider?.models.find((model) => model.id === values.model);
  const thinkingOptions = [
    { value: "", label: "默认思考档" },
    ...(selectedModel?.thinkingOptions ?? []).map((option) => ({ value: option.id, label: option.label })),
  ];
  if (values.thinkingOptionId && !thinkingOptions.some((option) => option.value === values.thinkingOptionId)) {
    thinkingOptions.push({ value: values.thinkingOptionId, label: `不可用：${values.thinkingOptionId}` });
  }
  const catalogHint =
    catalogState === "loading"
      ? "正在读取 daemon 的 provider 目录…"
      : catalogState === "error"
        ? "Provider 目录读取失败；保留已保存值，重新打开设置页可重试。"
        : (catalog?.providers.length ?? 0) === 0
          ? "当前没有就绪且有可选模型的 provider。"
          : undefined;

  return (
    <View style={{ gap: 20 }}>
      <SettingsSection title="自动命名">
        <SettingsCard>
          <SettingsSwitch
            label="启用中文标题"
            hint="总开关。关闭后移除标题面板与标题按钮，停止对账和自动命名；已生成的中文标题保留。"
            value={settings.values.enabled}
            disabled={settings.saving}
            onValueChange={toggleEnabled}
          />
          <SettingsSwitch
            label="新项目侧栏名称"
            hint="只写项目显示覆盖，不改目录。"
            value={values.autoNameProjects}
            disabled={settings.saving}
            onValueChange={(autoNameProjects) => update({ autoNameProjects })}
          />
          <SettingsSwitch
            label="新工作区标题"
            hint="首个真实任务到达时生成一次。"
            value={values.autoNameWorkspaces}
            disabled={settings.saving}
            onValueChange={(autoNameWorkspaces) => update({ autoNameWorkspaces })}
          />
          <SettingsSwitch
            label="新会话标题"
            hint="请关闭 Better Paseo 的「自动优化新任务标题」。"
            value={values.autoNameSessions}
            disabled={settings.saving}
            onValueChange={(autoNameSessions) => update({ autoNameSessions })}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Provider 与模型">
        <SettingsCard>
          <SettingsSelect
            label="Provider"
            hint={catalogHint ?? "只列已就绪、已启用且有可选模型的 provider。"}
            value={values.provider}
            options={providerOptions}
            disabled={settings.saving || catalogState === "loading"}
            onValueChange={(provider) => update({ provider, model: "", thinkingOptionId: "" })}
          />
          <SettingsSelect
            label="Model"
            hint={values.provider ? "只列该 provider 的可选模型。" : "先选择 Provider 才能限定模型。"}
            value={values.model}
            options={modelOptions}
            disabled={settings.saving || catalogState === "loading" || !values.provider}
            onValueChange={(model) => update({ model, thinkingOptionId: "" })}
          />
          <SettingsSelect
            label="Thinking 档位"
            hint={selectedModel ? "使用该模型提供的思考档位。" : "选择模型后可选。"}
            value={values.thinkingOptionId}
            options={thinkingOptions}
            disabled={settings.saving || catalogState === "loading" || !selectedModel}
            onValueChange={(thinkingOptionId) => update({ thinkingOptionId })}
          />
        </SettingsCard>
      </SettingsSection>
      {draft ? <SettingsAction label="保存设置" hint="修改会保留在本页，点击后按当前 revision 写入。" actionLabel="保存" onPress={save} disabled={settings.saving} /> : null}
      {settings.saving ? <Text style={{ color: theme.colors.foregroundMuted }}>正在保存…</Text> : null}
      {saveFailure ? <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{saveFailure}</Text> : null}
    </View>
  );
}
