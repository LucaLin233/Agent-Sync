import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { Text } from "./fonts/text";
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
import { prepareSave, publicUrlError } from "./save";

type Ready = Extract<SettingsState<typeof agentSetupSettings.schema>, { status: "ready" }>;

function ErrorText({ text, style }: { text: string; style: { color: string } }) {
  return <Text accessibilityRole="alert" style={style}>{text}</Text>;
}

/**
 * 新版只编辑 MCP 开关。逐服务的旧收窄绑定留在草稿中，由 buildPayload 决定是否写回。
 */
function formValues(settings: SetupMetadata["settings"]): AgentSetupSettings {
  return {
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

  const save = useCallback(async (): Promise<boolean> => {
    if (draft === null || meta === null || meta.settingsAvailable === false) return false;
    setError(null);
    setNotice(null);
    setSaveBusy(true);
    try {
      const prepared = prepareSave({ draft, meta });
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
  }, [draft, loadMeta, meta, settings, toast, waitForRevision]);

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
                label="MCP 范围"
                hint="每个服务默认使用受信配置允许的提供商，旧设置保留已有收窄绑定。"
              />
              <SettingsRow
                label="配置边界"
                hint="目标、变量名和命令由 daemon 受信配置决定；角色与技能由 Paseo/Provider 原生提供。"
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
