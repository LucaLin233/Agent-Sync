import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  type PluginSurfaceProps,
  type SettingsState,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { setupMetadataRpc, type SetupMetadata } from "../shared/metadata";
import { agentSetupSettings, type AgentSetupSettings } from "../shared/settings";

type Ready = Extract<SettingsState<typeof agentSetupSettings.schema>, { status: "ready" }>;

function ErrorText({ text, style }: { text: string; style: { color: string } }) {
  return <Text accessibilityRole="alert" style={style}>{text}</Text>;
}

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
    includeSkillIndex: settings.includeSkillIndex,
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
  const toast = useToast();
  const [meta, setMeta] = useState<SetupMetadata | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [draft, setDraft] = useState<AgentSetupSettings | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newId, setNewId] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [showSource, setShowSource] = useState(false);
  const [showPublic, setShowPublic] = useState(false);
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
        baseRevision.current = settings.revision;
      }
    }).catch((failure: unknown) => {
      setMeta(null);
      setMetaError("受信配置读取失败："
        + (failure instanceof Error ? failure.message : String(failure))
        + "。请点重试；在此之前不会显示服务列表。");
    });
  }, [metadata]);

  // RPC 不能在 render 里发：首次挂载与手动重试都只走这里。
  useEffect(loadMeta, [loadMeta]);

  // 保存或重载后的受控快照：表单与基础 revision 跟随服务端，除非用户正在编辑未保存的改动。
  useEffect(() => {
    if (loadedRevision.current === settings.revision) return;
    loadedRevision.current = settings.revision;
    if (dirty.current) return;
    baseRevision.current = settings.revision;
    if (meta !== null) setDraft(formValues(meta.settings));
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

  const save = useCallback(async () => {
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
    // 只提交开关与（旧版遗留的）收窄绑定；顶层 provider 与 mcpEnabled 不再写回，
    // 默认所有已登记 provider，避免把有效值固化成用户覆盖。
    const allowed = new Map((meta?.mcp.servers ?? []).map((server) => [server.id, server.allowedProviders]));
    // 共享 provider 不再写回：省略即全部已登记 provider，避免把元数据值固化成覆盖。
    // 技能索引没有独立开关：不写回，沿用已保存值或受信配置，随共享启动一起生效。
    const payload: AgentSetupSettings = {
      sharedEnabled: draft.sharedEnabled,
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
  }, [draft, loadMeta, settings, toast]);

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
      <SettingsSection title="共享提示词">
        <SettingsCard>
          <SettingsSwitch
            label="共享启动提示词"
            hint="默认注入到所有已登记提供商；已配置的技能索引随共享启动一起生效。"
            value={draft.sharedEnabled ?? false}
            disabled={settings.saving || !meta.shared.configured}
            onValueChange={(value) => edit((current) => ({ ...current, sharedEnabled: value }))}
          />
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
          <SettingsSwitch
            label="配置来源与范围"
            hint="共享与 MCP 各自的 provider 范围、目标与服务详情。"
            value={showSource}
            onValueChange={setShowSource}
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
