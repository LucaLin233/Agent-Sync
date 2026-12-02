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

/** 保存前与运行层同口径的地址校验：https、无 userinfo、无 query、无 fragment。 */
function publicUrlError(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "地址不是合法 URL";
  }
  if (url.protocol !== "https:") return "只接受 https:// 地址";
  if (url.username || url.password) return "地址不能带用户名或密码";
  if (url.search) return "地址不能带查询串";
  if (url.hash) return "地址不能带片段";
  return null;
}

/**
 * 新版只编辑开关。顶层 provider 与逐服务 provider 绑定不写回：
 * 共享默认覆盖全部已登记 provider，MCP 默认覆盖该服务在受信配置里的全部允许项。
 * 旧版字段仍由服务端读取兼容，但这里不会把元数据的有效值当成用户覆盖保存。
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

/** 只是旧版显式收窄过的绑定才回写；等于全部允许项就省略，继续跟随受信配置。 */
function narrowed(binding: string[] | undefined, allowed: string[] | undefined): string[] | undefined {
  if (binding === undefined || allowed === undefined) return undefined;
  if (binding.length === allowed.length && allowed.every((id) => binding.includes(id))) return undefined;
  return binding;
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
  // 只有「用户已开始编辑且尚未保存」时才阻止外部快照覆盖表单。
  const dirty = useRef(false);
  const loadedRevision = useRef<string | null>(null);
  // 草稿的起始 revision：草稿一旦脏，其它设备的保存不会改变它，从而在保存时如实报冲突。
  const baseRevision = useRef<string | null>(null);

  const loadMeta = useCallback(() => {
    setMetaError(null);
    void metadata({}).then((value) => {
      setMeta(value);
      if (!dirty.current) {
        setDraft(formValues(value.settings));
        setPromptDraft(value.settings.sharedPrompt ?? value.shared.startup.text);
        baseRevision.current = settings.revision;
      }
    }).catch((failure: unknown) => {
      setMeta(null);
      setMetaError("受信配置读取失败："
        + (failure instanceof Error ? failure.message : String(failure))
        + "。请点重试；在此之前不会显示服务列表。");
    });
  }, [metadata, settings.revision]);

  // RPC 不能在 render 里发：首次挂载与手动重试都只走这里。
  useEffect(loadMeta, [loadMeta]);

  // 保存或重载后的受控快照：表单跟随服务端，除非用户正在编辑未保存的改动。
  useEffect(() => {
    if (loadedRevision.current === settings.revision) return;
    loadedRevision.current = settings.revision;
    if (dirty.current) return;
    baseRevision.current = settings.revision;
    if (meta !== null) {
      setDraft(formValues(meta.settings));
      setPromptDraft(meta.settings.sharedPrompt ?? meta.shared.startup.text);
    }
  }, [meta, settings.revision]);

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
          ? existing.map((entry) => (entry.id === id ? { id, enabled } : entry))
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

  const toggleImported = useCallback((name: string, enabled: boolean) => {
    edit((current) => {
      const disabled = new Set(current.disabledSkills ?? []);
      if (enabled) disabled.delete(name);
      else disabled.add(name);
      return { ...current, disabledSkills: [...disabled] };
    });
  }, [edit]);

  const save = useCallback(async (promptOverride?: string) => {
    if (draft === null) return;
    setError(null);
    setNotice(null);
    for (const entry of draft.publicServers ?? []) {
      const urlError = publicUrlError(entry.url);
      if (urlError !== null) {
        setError(entry.id + "：" + urlError);
        return;
      }
    }
    // 恢复默认时显式传空串；其余情况用输入框正文。
    const promptValue = promptOverride ?? promptDraft;
    // 客户端没有 Buffer：按字符数先挡一次；服务端仍按 UTF-8 字节和受信上限复核。
    if (promptValue.length > (meta?.shared.maxStartupBytes ?? 65536)) {
      setError("共享提示词过长，超过受信配置的 " + (meta?.shared.maxStartupBytes ?? 65536) + " 字节上限");
      return;
    }
    // 只提交开关与（旧版遗留的）收窄绑定；顶层 provider 与 mcpEnabled 不再写回，
    // 默认所有已登记 provider，避免把有效值固化成用户覆盖。
    const allowed = new Map((meta?.mcp.servers ?? []).map((server) => [server.id, server.allowedProviders]));
    // 共享 provider 不再写回：省略即全部已登记 provider，避免把元数据值固化成覆盖。
    // 索引走自己的 skillsEnabled；旧 includeSkillIndex 不再由界面写回。
    const payload: AgentSetupSettings = {
      sharedEnabled: draft.sharedEnabled,
      // 保存过 skillsEnabled 后两个开关独立；索引不再跟随共享启动。
      skillsEnabled: draft.skillsEnabled ?? false,
      // 空白或与受信启动件相同都明确写空串（恢复默认），这样「恢复默认」才能清掉
      // 已保存的自定义；否则把当前正文写回，但绝不把默认大段原文固化成自定义。
      sharedPrompt: promptValue.trim() === "" || promptValue === (meta?.shared.startup.defaultText ?? "")
        ? ""
        : promptValue,
      disabledSkills: [...(draft.disabledSkills ?? [])],
      servers: (draft.servers ?? []).map((entry) => {
        const binding = narrowed(entry.providers, allowed.get(entry.id) ?? meta?.providers);
        return binding === undefined
          ? { id: entry.id, enabled: entry.enabled }
          : { id: entry.id, enabled: entry.enabled, providers: binding };
      }),
      publicServers: (draft.publicServers ?? []).map((entry) => {
        const binding = narrowed(entry.providers, meta?.providers);
        return binding === undefined
          ? { id: entry.id, enabled: entry.enabled, url: entry.url }
          : { id: entry.id, enabled: entry.enabled, providers: binding, url: entry.url };
      }),
    };
    // 用草稿的起始 revision 保存：期间其它设备保存过就报冲突，不会静默覆盖。
    const ok = await settings.save(payload, baseRevision.current ?? settings.revision);
    if (!ok) {
      setError(settings.saveError ?? "保存失败：设置已在别处修改，请重载后重试");
      return;
    }
    dirty.current = false;
    setNotice("已保存；新会话生效，正在运行的会话不受影响。");
    toast.show("设置已保存，新会话生效", { variant: "success" });
    loadMeta();
    return true;
  }, [draft, loadMeta, meta?.shared.maxStartupBytes, meta?.shared.startup.defaultText, promptDraft, settings, toast]);

  const reload = useCallback(() => {
    dirty.current = false;
    setError(null);
    setNotice(null);
    void settings.reload().then(loadMeta);
  }, [loadMeta, settings]);

  if (metaError !== null) {
    return (
      <SettingsSection title="读取设置">
        <SettingsCard>
          <ErrorText text={metaError} style={style} />
          <SettingsAction label="重新读取" actionLabel="重试" onPress={loadMeta} />
        </SettingsCard>
      </SettingsSection>
    );
  }
  if (meta === null || draft === null) return <Text style={style}>正在读取受信配置…</Text>;

  const trusted = meta.mcp.servers;
  const serverValue = (id: string) => (draft.servers ?? []).find((entry) => entry.id === id)?.enabled ?? false;
  const publicServers = draft.publicServers ?? [];

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title="子任务同步等待">
        <SettingsCard>
          <SettingsRow
            label="paseo_wait_child"
            hint={"受管前台父会话可用的只读能力：在父轮内等待一个直接子任务完成，默认 120 秒，可缩短等待时间。"
              + "要使用它，就在创建该父会话自身的 create_agent 请求的 labels 里设 \"paseo.child-wait\": \"true\"。"}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="共享提示词与技能索引">
        <SettingsCard>
          <SettingsSwitch
            label="共享启动提示词"
            hint={"注入到所有已登记提供商：" + (meta.providers.join(", ") || "无")
              + "。原文由受信配置或下方自定义提供。"}
            value={draft.sharedEnabled ?? false}
            disabled={settings.saving || !meta.shared.configured}
            onValueChange={(value) => edit((current) => ({ ...current, sharedEnabled: value }))}
          />
          <SettingsSwitch
            label="技能索引"
            hint="在启动提示词之后追加受管与已导入技能的元数据和真实路径；正文按需读取。"
            value={draft.skillsEnabled ?? false}
            disabled={settings.saving || !meta.shared.configured}
            onValueChange={(value) => edit((current) => ({ ...current, skillsEnabled: value }))}
          />
          <SettingsAction
            label="提示词正文"
            hint={!draft.sharedEnabled
              ? "共享启动提示词已关闭，此处正文不会注入"
              : (meta.shared.startup.source === "custom" ? "当前为自定义正文" : "当前为受信启动件正文")}
            actionLabel="查看与编辑"
            disabled={!meta.shared.configured}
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
            <SettingsRow key={skill.name} label={skill.name}
              hint={["受管", skill.description].filter(Boolean).join(" · ")} />
          ))}
          {meta.shared.importedError && <SettingsRow label="导入目录读取失败" hint={meta.shared.importedError} />}
          {meta.shared.imported.map((skill) => (
            <View key={skill.name} style={{ gap: 8 }}>
              <SettingsSwitch
                label={skill.name}
                hint={["已导入", skill.description].filter(Boolean).join(" · ")}
                value={!(draft.disabledSkills ?? []).includes(skill.name)}
                disabled={settings.saving || removing}
                onValueChange={(enabled) => toggleImported(skill.name, enabled)}
              />
              <SettingsAction
                label={"管理 " + skill.name}
                actionLabel="⋯"
                disabled={settings.saving || removing}
                onPress={() => { setImportError(null); setRemoveTarget(skill.name); }}
              />
            </View>
          ))}
          {meta.shared.managed.length === 0 && meta.shared.imported.length === 0
            && !meta.shared.managedError && !meta.shared.importedError && <SettingsRow label="还没有可用技能" />}
          <SettingsAction
            label="通过链接导入技能"
            actionLabel={showImport ? "收起" : "展开"}
            disabled={!meta.shared.importedRoot || importing}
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
              disabled={settings.saving}
              onValueChange={(enabled) => changeServer(server.id, enabled)}
            />
          ))}
          {publicServers.map((server) => (
            <SettingsSwitch
              key={server.id}
              label={server.id}
              hint={"无认证 · " + server.url}
              value={server.enabled}
              disabled={settings.saving}
              onValueChange={(enabled) => changePublic(server.id, { enabled })}
            />
          ))}
        </SettingsCard>
      </SettingsSection>

      <SettingsCard>
        {error && <SettingsRow label="保存失败" hint={error} />}
        {importError && <SettingsRow label="技能操作失败" hint={importError} />}
        {importNotice && <SettingsRow label={importNotice} />}
        {notice && <SettingsRow label={notice} />}
        <SettingsAction
          label="保存设置"
          actionLabel={settings.saving ? "保存中…" : "保存"}
          disabled={settings.saving}
          onPress={save}
        />
        <SettingsAction label="重新读取" actionLabel="重载" disabled={settings.saving} onPress={reload} />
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
                hint="每个服务注入到它在受信配置允许的全部提供商，与共享提示词的 provider 范围相互独立。"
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
                    + " · 注入范围 " + (server.allowedProviders.join(", ") || "无")}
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
                disabled={settings.saving}
              />
              <SettingsInput
                label="HTTPS 地址"
                hint="无凭据、无查询串、无片段的 https:// 地址；不支持 headers、环境变量、命令或参数。"
                initialValue={newUrl}
                onChangeText={setNewUrl}
                placeholder="https://example.com/mcp"
                disabled={settings.saving}
              />
              <SettingsAction label="加入列表" actionLabel="加入" disabled={settings.saving} onPress={addPublic} />
              {publicServers.map((server) => (
                <View key={server.id} style={{ gap: 8 }}>
                  <SettingsInput
                    label={server.id + " 的地址"}
                    initialValue={server.url}
                    onChangeText={(value) => changePublic(server.id, { url: value })}
                    disabled={settings.saving}
                  />
                  <SettingsAction
                    label={"移除 " + server.id}
                    actionLabel="移除"
                    disabled={settings.saving}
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
        onOpenChange={(open) => { if (!settings.saving) setShowPrompt(open); }}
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
            editable={!settings.saving}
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
            actionLabel={settings.saving ? "保存中…" : "恢复并保存"}
            disabled={settings.saving || meta.shared.startup.error !== null}
            onPress={async () => {
              editPrompt(meta.shared.startup.defaultText);
              await save("");
            }}
          />
          <SettingsAction
            label="保存共享提示词"
            actionLabel={settings.saving ? "保存中…" : "保存"}
            disabled={settings.saving}
            onPress={async () => { if (await save()) setShowPrompt(false); }}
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
