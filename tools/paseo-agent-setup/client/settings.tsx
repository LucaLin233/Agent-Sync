import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View, useWindowDimensions } from "react-native";
import {
  type PluginSurfaceProps,
  type SettingsState,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import {
  Modal,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { importSkillRpc, removeSkillRpc } from "../shared/import";
import { setupMetadataRpc, type SetupMetadata } from "../shared/metadata";
import { agentSetupSettings, type AgentSetupSettings } from "../shared/settings";
import { prepareSave, publicUrlError } from "./save";

type Ready = Extract<SettingsState<typeof agentSetupSettings.schema>, { status: "ready" }>;

function ErrorText({ text, style }: { text: string; style: { color: string } }) {
  return <Text accessibilityRole="alert" style={style}>{text}</Text>;
}

const skillImportErrors: Record<string, string> = {
  skill_name_invalid: "SKILL.md 的 frontmatter 缺少合法 name（小写字母、数字、连字符）。",
  skill_md_missing: "包中缺少 SKILL.md。",
  skill_exists: "已导入同名技能，未覆盖。",
  skill_conflicts_with_managed: "技能名称与受管技能或核心技能冲突。",
  skill_import_busy: "同名技能正在导入或删除，请稍后重试。",
  skill_url_invalid: "只支持公开 GitHub 仓库目录、单个 SKILL.md 直链或 skills.sh 技能详情页。",
  skill_download_failed: "公开来源读取失败，或来源内容不是可导入的技能包。",
  skill_not_imported: "该技能不是当前 Paseo 导入目录中的技能。",
  skill_directory_required: "无法唯一定位技能，请使用 GitHub 技能目录链接。",
  skill_special_file: "技能包包含软链或子模块，请提供普通文件组成的技能包。",
  skill_cleanup_failed: "技能已移出索引，清理导入文件时失败。",
  content_invalid: "技能包只能包含 UTF-8 文本文件。",
  path_invalid: "包含越界或非法的相对路径；只允许普通目录段。",
  path_duplicate: "包含重复路径（大小写不敏感）。",
  path_conflict: "同一路径既当文件又当目录。",
  file_too_large: "单个文件超过 256 KiB。",
  package_too_large: "整包超过 1 MiB。",
  files_count_invalid: "文件数量超过 100。",
  import_root_invalid: "导入根目录不可用（可能是软链或被占用）。",
};

/**
 * 新版只编辑开关。逐服务的旧收窄绑定留在草稿中，由 buildPayload 决定是否写回。
 */
function formValues(settings: SetupMetadata["settings"]): AgentSetupSettings {
  return {
    sharedEnabled: settings.sharedEnabled,
    skillsEnabled: settings.skillsEnabled,
    ...(settings.sharedPrompt === undefined ? {} : { sharedPrompt: settings.sharedPrompt }),
    disabledSkills: [...(settings.disabledSkills ?? [])],
    servers: settings.servers.map((entry) => ({
      id: entry.id, enabled: entry.enabled, providers: entry.providers,
    })),
    publicServers: settings.publicServers.map((entry) => ({
      id: entry.id, enabled: entry.enabled, providers: entry.providers, url: entry.url,
    })),
  };
}

export function AgentSetupSettings({ theme }: PluginSurfaceProps) {
  const settings = useSettings(agentSetupSettings);
  const style = useMemo(() => ({ color: theme.colors.foreground }), [theme]);
  if (settings.status === "loading") return <Text style={style}>正在读取设置…</Text>;
  if (settings.status !== "ready") {
    return (
      <SettingsSection title="读取设置">
        <SettingsCard>
          <ErrorText text={settings.error} style={style} />
          <SettingsAction label="重新读取" actionLabel="重试" onPress={settings.reload} />
          {settings.status === "invalid" ? (
            <SettingsAction label="恢复受信配置" actionLabel="重置" onPress={settings.reset} />
          ) : null}
        </SettingsCard>
      </SettingsSection>
    );
  }
  return <ReadySettings settings={settings} theme={theme} style={style} />;
}

function ReadySettings({
  settings,
  theme,
  style,
}: {
  settings: Ready;
  theme: PluginSurfaceProps["theme"];
  style: { color: string };
}) {
  const metadata = useRpc(setupMetadataRpc);
  const importSkill = useRpc(importSkillRpc);
  const removeSkill = useRpc(removeSkillRpc);
  const toast = useToast();
  const { height } = useWindowDimensions();
  const [meta, setMeta] = useState<SetupMetadata | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [draft, setDraft] = useState<AgentSetupSettings | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newId, setNewId] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [showSource, setShowSource] = useState(false);
  const [showPublic, setShowPublic] = useState(false);
  const [showPrompt, setShowPrompt] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [promptDraft, setPromptDraft] = useState("");
  const [skillLink, setSkillLink] = useState("");
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);
  // 只有「用户已开始编辑且尚未保存」时才阻止外部快照覆盖表单。
  const dirty = useRef(false);
  const loadedRevision = useRef<string | null>(null);
  // 草稿的起始 revision：草稿一旦脏，其它设备的保存不会改变它，从而在保存时如实报冲突。
  const baseRevision = useRef<string | null>(null);
  // 最新一次渲染看到的 revision；回包必须与它一致，才能把表单与 revision 一起采用。
  const currentRevision = useRef(settings.revision);
  const metaRequest = useRef(0);
  const revisionWaiters = useRef<Array<() => void>>([]);
  currentRevision.current = settings.revision;

  const loadMeta = useCallback(async (reload = false): Promise<boolean> => {
    const request = ++metaRequest.current;
    setMetaError(null);
    // revision 可能在请求途中变化；只在回包与最新 revision 一致时原子采用快照，
    // 否则重试。期间用户开始编辑则丢弃回包，保留旧草稿与旧 revision。
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const revision = currentRevision.current;
      const startedDirty = dirty.current;
      try {
        const value = await metadata(reload && attempt === 0 ? { reload: true } : {});
        if (request !== metaRequest.current) return false;
        // 只读清单（含导入/删除后的技能列表）始终更新，导入或删除成功后
        // 即使还有未保存的开关草稿，也能立刻看到并切换新清单。
        setMeta(value);
        // 用户已编辑时保留旧草稿与旧 revision，慢回包不覆盖编辑中的草稿，
        // 保存时按旧 revision 如实报冲突。
        if (dirty.current || startedDirty) return true;
        if (revision !== currentRevision.current) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          continue;
        }
        if (!value.settingsError && value.settingsAvailable !== false
          && value.settingsRevision !== undefined && value.settingsRevision !== revision) {
          return false;
        }
        // 表单与草稿起始 revision 在同一批更新里采用，不能先用新 revision
        // 配旧表单，否则下一次保存会静默覆盖别人的选择。
        setDraft(formValues(value.settings));
        setPromptDraft(value.settings.sharedPrompt ?? value.shared.startup.text);
        baseRevision.current = revision;
        loadedRevision.current = revision;
        return !value.settingsError && value.settingsAvailable !== false;
      } catch (failure: unknown) {
        if (request !== metaRequest.current) return false;
        setMeta(null);
        setMetaError("受信配置读取失败："
          + (failure instanceof Error ? failure.message : String(failure))
          + "。请点重试；在此之前不会显示服务列表。");
        return false;
      }
    }
    return false;
  }, [metadata]);

  // reload 之后 revision 要到下一次提交才可见；等它真正提交再取元数据，
  // 避免把旧 revision 和新快照配在一起。
  useEffect(() => {
    const waiters = revisionWaiters.current;
    revisionWaiters.current = [];
    for (const resolve of waiters) resolve();
  }, [settings.revision]);

  const waitForRevision = useCallback((previous: string): Promise<void> => {
    if (currentRevision.current !== previous) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const waiter = () => {
        clearTimeout(timer);
        resolve();
      };
      // 兜底：revision 未变（例如服务端返回同一版本）时最多等 100ms。
      timer = setTimeout(() => {
        revisionWaiters.current = revisionWaiters.current.filter((entry) => entry !== waiter);
        resolve();
      }, 100);
      revisionWaiters.current.push(waiter);
    });
  }, []);

  // RPC 不能在 render 里发：首次挂载、外部 revision 变化和手动重试都只走这里。
  // 保存期间由 save 自己等待重读，避免两个请求互相顶掉。
  useEffect(() => {
    if (saveBusy || dirty.current) return;
    if (loadedRevision.current === settings.revision) return;
    void loadMeta();
  }, [loadMeta, saveBusy, settings.revision]);

  const edit = useCallback((next: (current: AgentSetupSettings) => AgentSetupSettings) => {
    dirty.current = true;
    setDraft((current) => (current === null ? current : next(current)));
  }, []);

  const changeServer = useCallback((id: string, enabled: boolean) => {
    edit((current) => {
      const existing = current.servers ?? [];
      return {
        ...current,
        servers: existing.some((entry) => entry.id === id)
          ? existing.map((entry) => (entry.id === id ? { ...entry, enabled } : entry))
          : [...existing, { id, enabled }],
      };
    });
  }, [edit]);

  const changePublic = useCallback((id: string, patch: Partial<{ enabled: boolean; url: string }>) => {
    edit((current) => ({
      ...current,
      publicServers: (current.publicServers ?? []).map((entry) => (
        entry.id === id ? { ...entry, ...patch } : entry
      )),
    }));
  }, [edit]);

  const addPublic = useCallback(() => {
    const id = newId.trim();
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) {
      setError("服务 ID 只能用小写字母、数字、下划线和连字符");
      return;
    }
    const name = "mcp_env_" + id.replace(/-/g, "_");
    const clash = (meta?.mcp.servers ?? []).some((server) => server.name === name)
      || (draft?.publicServers ?? []).some((server) => (
        server.id === id || "mcp_env_" + server.id.replace(/-/g, "_") === name
      ));
    if (clash) {
      setError("该 ID 归一后的 MCP 名 " + name + " 已被占用（- 与 _ 等价）；请换一个 ID");
      return;
    }
    const urlError = publicUrlError(newUrl.trim());
    if (urlError !== null) {
      setError(urlError);
      return;
    }
    edit((current) => ({
      ...current,
      publicServers: [...(current.publicServers ?? []), {
        id, enabled: true, url: newUrl.trim(),
      }],
    }));
    setNewId("");
    setNewUrl("");
    setError(null);
  }, [draft?.publicServers, edit, meta?.mcp.servers, newId, newUrl]);

  const runImport = useCallback(async () => {
    setImportError(null);
    setImportNotice(null);
    let url: URL;
    try {
      url = new URL(skillLink.trim());
    } catch {
      setImportError("请输入公开的 https:// 技能链接。");
      return;
    }
    if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search) {
      setImportError("链接必须使用 https，且不能带用户名、密码、查询参数或片段。");
      return;
    }
    setImporting(true);
    try {
      const result = await importSkill({ url: url.href });
      setSkillLink("");
      setImportNotice("已导入 " + result.name + "（" + result.files + " 个文件）。");
      toast.show("技能已导入", { variant: "success" });
      loadMeta();
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      const friendly = Object.entries(skillImportErrors).find(([code]) => message.includes(code))?.[1];
      setImportError("导入失败：" + (friendly ?? message) + "；未写入半包。");
    } finally {
      setImporting(false);
    }
  }, [importSkill, loadMeta, skillLink, toast]);

  const confirmRemove = useCallback(async () => {
    if (removeTarget === null) return;
    setRemoving(true);
    setImportError(null);
    setImportNotice(null);
    try {
      await removeSkill({ name: removeTarget });
      setImportNotice("已删除 " + removeTarget + "。正在运行的会话保持原指令。");
      toast.show("技能已删除", { variant: "success" });
      setRemoveTarget(null);
      loadMeta();
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      const friendly = Object.entries(skillImportErrors).find(([code]) => message.includes(code))?.[1];
      setImportError("删除失败：" + (friendly ?? message));
      if (message.includes("skill_cleanup_failed")) loadMeta();
    } finally {
      setRemoving(false);
    }
  }, [loadMeta, removeSkill, removeTarget, toast]);

  const editPrompt = (value: string) => {
    dirty.current = true;
    setPromptDraft(value);
  };

  /** 受管与导入技能共用停用名单：只影响索引，不改技能文件。 */
  const toggleSkill = useCallback((name: string, enabled: boolean) => {
    edit((current) => {
      const disabled = new Set(current.disabledSkills ?? []);
      if (enabled) disabled.delete(name);
      else disabled.add(name);
      return { ...current, disabledSkills: [...disabled] };
    });
  }, [edit]);

  const save = useCallback(async (override?: unknown): Promise<boolean> => {
    if (draft === null || meta === null || meta.settingsAvailable === false) return false;
    setError(null);
    setNotice(null);
    setSaveBusy(true);
    try {
      // Pressable 会传事件对象；只有显式字符串才是提示词覆盖值。
      const prepared = prepareSave({ draft, meta, promptDraft, override });
      if (prepared.error !== null) {
        setError(prepared.error);
        return false;
      }
      // 用草稿的起始 revision 保存：期间其它设备保存过就报冲突，不会静默覆盖。
      const sentRevision = baseRevision.current ?? settings.revision;
      const ok = await settings.save(prepared.payload, sentRevision);
      if (!ok) {
        setError(settings.saveError ?? "保存失败：设置已在别处修改，请重载后重试");
        return false;
      }
      dirty.current = false;
      // 保存成功后重读设置文档与受信元数据；失败时保留错误，不报成功。
      await settings.reload();
      // 等 useSettings 把 reload 后的 revision 真正提交，再按该 revision 取元数据；
      // 否则会把新 revision 配到旧表单上，下一次保存静默覆盖别人的选择。
      await waitForRevision(sentRevision);
      if (!(await loadMeta()) || loadedRevision.current !== currentRevision.current) {
        setError("设置已写入，但新会话生效未确认。请修正设置或重载核对。");
        return false;
      }
      setNotice("已保存并重读；新会话生效，正在运行的会话不受影响。");
      toast.show("设置已保存，新会话生效", { variant: "success" });
      return true;
    } catch (failure) {
      setError("保存失败：" + (failure instanceof Error ? failure.message : String(failure)));
      return false;
    } finally {
      setSaveBusy(false);
    }
  }, [draft, loadMeta, meta, promptDraft, settings, toast, waitForRevision]);

  const reload = useCallback(() => {
    const previous = currentRevision.current;
    dirty.current = false;
    setError(null);
    setNotice(null);
    void settings.reload()
      .then(() => waitForRevision(previous))
      .then(() => loadMeta(true));
  }, [loadMeta, settings, waitForRevision]);

  const reset = useCallback(async () => {
    const previous = currentRevision.current;
    setError(null);
    setSaveBusy(true);
    try {
      if (await settings.reset()) {
        dirty.current = false;
        await waitForRevision(previous);
        if (await loadMeta(true)) return;
      }
      setError("未能确认已恢复受信配置，请重载后重试。");
    } finally {
      setSaveBusy(false);
    }
  }, [loadMeta, settings, waitForRevision]);

  if (metaError !== null) {
    return (
      <SettingsSection title="读取设置">
        <SettingsCard>
          <ErrorText text={metaError} style={style} />
          <SettingsAction label="重新读取" actionLabel="重试" onPress={() => { void loadMeta(); }} />
        </SettingsCard>
      </SettingsSection>
    );
  }
  if (meta === null || draft === null) return <Text style={style}>正在读取受信配置…</Text>;

  const trusted = meta.mcp.servers;
  const saveDisabled = settings.saving || saveBusy || meta.settingsAvailable === false;
  const serverValue = (id: string) => (draft.servers ?? []).find((entry) => entry.id === id)?.enabled ?? false;
  const publicServers = draft.publicServers ?? [];

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title="共享提示词与技能索引">
        <SettingsCard>
          <SettingsSwitch
            label="共享启动提示词"
            hint={"注入到所有已登记提供商：" + (meta.providers.join(", ") || "无")
              + "。原文由受信配置或下方自定义提供。"}
            value={draft.sharedEnabled ?? false}
            disabled={settings.saving || saveBusy || !meta.shared.configured}
            onValueChange={(value) => edit((current) => ({ ...current, sharedEnabled: value }))}
          />
          <SettingsSwitch
            label="技能索引"
            hint="在启动提示词之后追加受管与已导入技能的元数据和真实路径；正文按需读取。"
            value={draft.skillsEnabled ?? false}
            disabled={settings.saving || saveBusy || !meta.shared.configured}
            onValueChange={(value) => edit((current) => ({ ...current, skillsEnabled: value }))}
          />
          <SettingsAction
            label="提示词正文"
            hint={!draft.sharedEnabled
              ? "共享启动提示词已关闭，此处正文不会注入"
              : (meta.shared.startup.source === "custom" ? "当前为自定义正文" : "当前为受信启动件正文")}
            actionLabel="查看与编辑"
            disabled={settings.saving || saveBusy || !meta.shared.configured}
            onPress={() => setShowPrompt(true)}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="技能">
        <SettingsCard>
          <SettingsRow label="会话技能索引" hint={draft.skillsEnabled
            ? "新会话会收到已启用技能的入口，正文按需读取。"
            : "技能索引已关闭，开启并保存后会用于新会话。"} />
          {importError && <SettingsRow label="技能操作失败" hint={importError} />}
          {importNotice && <SettingsRow label={importNotice} />}
          {meta.shared.managedError && <SettingsRow label="受管技能目录读取失败" hint={meta.shared.managedError} />}
          {meta.shared.managed.map((skill) => (
            <SettingsSwitch
              key={skill.name}
              label={skill.name}
              hint={["受管", skill.description].filter(Boolean).join(" · ")}
              value={!(draft.disabledSkills ?? []).includes(skill.name)}
              disabled={settings.saving || saveBusy || removing || skill.name === "luno-core"}
              onValueChange={(enabled) => toggleSkill(skill.name, enabled)}
            />
          ))}
          {meta.shared.importedError && <SettingsRow label="导入目录读取失败" hint={meta.shared.importedError} />}
          {meta.shared.imported.map((skill) => (
            <View key={skill.name} style={{ gap: 8 }}>
              <SettingsSwitch
                label={skill.name}
                hint={["已导入", skill.description].filter(Boolean).join(" · ")}
                value={!(draft.disabledSkills ?? []).includes(skill.name)}
                disabled={settings.saving || saveBusy || removing}
                onValueChange={(enabled) => toggleSkill(skill.name, enabled)}
              />
              <SettingsAction
                label={"管理 " + skill.name}
                actionLabel="⋯"
                disabled={settings.saving || saveBusy || removing}
                onPress={() => { setImportError(null); setRemoveTarget(skill.name); }}
              />
            </View>
          ))}
          {meta.shared.managed.length === 0 && meta.shared.imported.length === 0
            && !meta.shared.managedError && !meta.shared.importedError && <SettingsRow label="还没有可用技能" />}
          <SettingsAction
            label="通过链接导入技能"
            actionLabel={showImport ? "收起" : "展开"}
            disabled={settings.saving || saveBusy || !meta.shared.importedRoot || importing}
            onPress={() => setShowImport((value) => !value)}
          />
          {showImport && (
            <>
              <SettingsRow
                label="技能链接"
                hint="支持公开 GitHub 技能目录、SKILL.md 或 skills.sh 技能详情页。"
              />
              <SettingsInput
                label="公开链接"
                initialValue={skillLink}
                onChangeText={setSkillLink}
                placeholder="https://skills.sh/..."
                disabled={importing}
              />
              <SettingsAction
                label="导入到 Paseo 管理目录"
                actionLabel={importing ? "导入中…" : "导入"}
                disabled={importing || skillLink.trim() === ""}
                onPress={runImport}
              />
              <SettingsRow
                label="导入位置"
                hint={(meta.shared.importedRoot || "未配置")
                  + " · 同名、越界路径、软链或超过 100 个文件 / 1 MiB 会被拒绝。"}
              />
            </>
          )}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="MCP 服务">
        <SettingsCard>
          {trusted.length === 0 && publicServers.length === 0
            ? <SettingsRow label="还没有可用的 MCP 服务" />
            : null}
          {trusted.map((server) => (
            <SettingsSwitch
              key={server.id}
              label={server.id}
              hint={server.auth ? "认证服务 · 目标与变量由宿主配置" : server.url ?? server.command ?? "无认证服务"}
              value={serverValue(server.id)}
              disabled={settings.saving || saveBusy}
              onValueChange={(enabled) => changeServer(server.id, enabled)}
            />
          ))}
          {publicServers.map((server) => (
            <SettingsSwitch
              key={server.id}
              label={server.id}
              hint={"无认证 · " + server.url}
              value={server.enabled}
              disabled={settings.saving || saveBusy}
              onValueChange={(enabled) => changePublic(server.id, { enabled })}
            />
          ))}
        </SettingsCard>
      </SettingsSection>

      <SettingsCard>
        {meta.settingsError && (
          <SettingsRow
            label="设置状态"
            hint={meta.settingsAvailable
              ? "保存设置更新失败（" + meta.settingsError + "），当前沿用上一有效快照；可修正后重试或重载。"
              : "尚无有效设置快照（" + meta.settingsError + "），当前仅显示受信配置；请重载或恢复受信配置。"}
          />
        )}
        {error && <SettingsRow label="保存失败" hint={error} />}
        {importError && <SettingsRow label="技能操作失败" hint={importError} />}
        {importNotice && <SettingsRow label={importNotice} />}
        {notice && <SettingsRow label={notice} />}
        <SettingsAction
          label="保存设置"
          actionLabel={settings.saving || saveBusy ? "保存中…" : "保存"}
          disabled={saveDisabled}
          onPress={() => save()}
        />
        <SettingsAction label="重新读取" actionLabel="重载"
          disabled={settings.saving || saveBusy} onPress={reload} />
        {meta.settingsAvailable === false && (
          <SettingsAction label="恢复受信配置" actionLabel="重置"
            disabled={settings.saving || saveBusy} onPress={() => { void reset(); }} />
        )}
        <SettingsRow label="保存后只影响新会话" hint="正在运行的会话保持原指令。" />
      </SettingsCard>

      <SettingsSection title="详情">
        <SettingsCard>
          <SettingsAction
            label="配置来源与范围"
            actionLabel={showSource ? "收起" : "展开"}
            onPress={() => setShowSource((value) => !value)}
          />
          {showSource && (
            <>
              <SettingsRow
                label="共享提示词范围"
                hint={"注入到受信配置里的全部已登记提供商：" + (meta.providers.join(", ") || "无")}
              />
              <SettingsRow
                label="MCP 范围"
                hint="每个服务默认使用受信配置允许的提供商，旧设置保留已有收窄绑定。"
              />
              <SettingsRow label="受管检出" hint={meta.shared.checkout || "未配置"} />
              <SettingsRow label="技能根" hint={meta.shared.skillsRoot || "未配置"} />
              <SettingsRow
                label="配置边界"
                hint="目标、变量名、命令、共享路径都由 daemon 受信配置决定，这里只展示，不能填写。"
              />
              {trusted.map((server) => (
                <SettingsRow
                  key={server.id}
                  label={server.id}
                  hint={(server.auth
                    ? "认证 · 目标 " + server.auth.url + " · 变量 " + server.auth.tokenEnv
                      + " · 头 " + server.auth.header + (server.auth.prefix ? "（前缀 " + server.auth.prefix + "）" : "")
                    : server.url ?? server.command ?? "无认证服务")
                    + " · 传输 " + server.transport
                    + " · 允许范围 " + (server.allowedProviders.join(", ") || "无")
                    + " · 生效绑定 " + (meta.settings.servers.find((entry) => entry.id === server.id)
                      ?.providers.join(", ") || "无")}
                />
              ))}
            </>
          )}
        </SettingsCard>

        <SettingsCard>
          <SettingsSwitch
            label="添加或修改无认证 HTTPS 服务"
            hint="展开后填写 ID 与 https:// 地址；认证目标与命令不在这里改。"
            value={showPublic}
            onValueChange={setShowPublic}
          />
          {showPublic && (
            <>
              <SettingsInput
                label="服务 ID"
                hint="小写字母、数字、下划线和连字符；- 与 _ 归一为同一个 MCP 名。"
                initialValue={newId}
                onChangeText={setNewId}
                placeholder="public-tools"
                disabled={settings.saving || saveBusy}
              />
              <SettingsInput
                label="HTTPS 地址"
                hint="无凭据、无查询串、无片段的 https:// 地址；不支持 headers、环境变量、命令或参数。"
                initialValue={newUrl}
                onChangeText={setNewUrl}
                placeholder="https://example.com/mcp"
                disabled={settings.saving || saveBusy}
              />
              <SettingsAction label="加入列表" actionLabel="加入" disabled={settings.saving || saveBusy} onPress={addPublic} />
              {publicServers.map((server) => (
                <View key={server.id} style={{ gap: 8 }}>
                  <SettingsInput
                    label={server.id + " 的地址"}
                    initialValue={server.url}
                    onChangeText={(value) => changePublic(server.id, { url: value })}
                    disabled={settings.saving || saveBusy}
                  />
                  <SettingsAction
                    label={"移除 " + server.id}
                    actionLabel="移除"
                    disabled={settings.saving || saveBusy}
                    onPress={() => edit((current) => ({
                      ...current,
                      publicServers: (current.publicServers ?? []).filter((entry) => entry.id !== server.id),
                    }))}
                  />
                </View>
              ))}
            </>
          )}
        </SettingsCard>
      </SettingsSection>

      <Modal title="共享提示词" open={showPrompt}
        onOpenChange={(open) => { if (!settings.saving && !saveBusy) setShowPrompt(open); }}
      >
        <Modal.Content>
          {meta.shared.startup.error && (
            <ErrorText text={"默认正文读取失败（" + meta.shared.startup.error + "）"} style={style} />
          )}
          <TextInput
            accessibilityLabel="共享提示词正文"
            multiline
            scrollEnabled
            autoCorrect={false}
            autoCapitalize="none"
            textAlignVertical="top"
            value={promptDraft}
            onChangeText={editPrompt}
            placeholder="留空后保存即恢复默认正文"
            placeholderTextColor={theme.colors.foregroundMuted}
            editable={!settings.saving && !saveBusy}
            style={{
              height: Math.min(520, Math.max(170, Math.round(height * 0.48))),
              borderRadius: 12,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              color: theme.colors.foreground,
              paddingHorizontal: 14,
              paddingVertical: 12,
              fontSize: 15,
              lineHeight: 23,
            }}
          />
          <SettingsRow
            label="当前注入来源"
            hint={!draft.sharedEnabled
              ? "共享开关关闭，当前不会注入"
              : (meta.shared.startup.source === "custom" ? "自定义覆盖" : "受信 startupArtifact")}
          />
          <SettingsAction
            label="恢复默认正文"
            actionLabel={settings.saving || saveBusy ? "保存中…" : "恢复并保存"}
            disabled={saveDisabled || meta.shared.startup.error !== null}
            onPress={() => {
              editPrompt(meta.shared.startup.defaultText);
              void save("");
            }}
          />
          <SettingsAction
            label="保存共享提示词"
            actionLabel={settings.saving || saveBusy ? "保存中…" : "保存"}
            disabled={saveDisabled}
            onPress={() => { void save().then((ok) => { if (ok) setShowPrompt(false); }); }}
          />
        </Modal.Content>
      </Modal>

      <Modal
        title="删除技能"
        open={removeTarget !== null}
        onOpenChange={(open) => { if (!open && !removing) setRemoveTarget(null); }}
      >
        <Modal.Content>
          <Text style={style}>
            {removeTarget === null ? "" : "删除 “" + removeTarget + "” 的 Paseo 管理副本？"}
          </Text>
          <ErrorText text={importError ?? "此操作会移除技能文件，不能撤销。"}
            style={{ color: theme.colors.statusDanger }} />
          <SettingsAction
            label="确认删除"
            actionLabel={removing ? "删除中…" : "删除"}
            disabled={removing}
            onPress={confirmRemove}
          />
          <SettingsAction
            label="取消"
            actionLabel="取消"
            disabled={removing}
            onPress={() => setRemoveTarget(null)}
          />
        </Modal.Content>
      </Modal>

      {meta.ignored.length > 0 && (
        <SettingsCard>
          <SettingsRow label="服务端未接受的条目" />
          {meta.ignored.map((entry) => (
            <SettingsRow key={entry.id + entry.reason} label={entry.id} hint={entry.reason} />
          ))}
        </SettingsCard>
      )}
    </View>
  );
}
