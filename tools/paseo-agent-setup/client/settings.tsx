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
import { ignoredReason, prepareSave, publicUrlError, serviceCanEnable, unadoptedAfterSave } from "./save";

type Ready = Extract<SettingsState<typeof agentSetupSettings.schema>, { status: "ready" }>;

function ErrorText({ text, style }: { text: string; style: { color: string } }) {
  return <Text accessibilityRole="alert" style={style}>{text}</Text>;
}

/**
 * 角色保护与 MCP 服务分别保存。逐服务的旧收窄绑定留在草稿中，由 buildPayload 决定是否写回。
 */
function formValues(settings: SetupMetadata["settings"]): AgentSetupSettings {
  return {
    ...(settings.roleGuard ? { roleGuard: settings.roleGuard } : {}),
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
  const metadata = useRpc(setupMetadataRpc);
  const style = useMemo(() => ({ color: theme.colors.foreground }), [theme]);
  // invalid 状态必须在明确有受信配置（configured === true）时才允许恢复；读取失败或未配置都不能
  // 用重置去覆盖/改写原设置文档。这里独立读取元数据，不等待 ready 页面挂载。
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);
  const invalid = settings.status === "invalid";
  const invalidRevision = settings.status === "invalid" ? settings.revision : null;
  useEffect(() => {
    if (!invalid) return;
    let cancelled = false;
    setConfigured(null);
    setMetaError(null);
    metadata({}).then((value) => {
      if (!cancelled) setConfigured(value.configured === true);
    }).catch((failure: unknown) => {
      if (cancelled) return;
      setConfigured(false);
      setMetaError("受信配置状态读取失败："
        + (failure instanceof Error ? failure.message : String(failure)));
    });
    return () => { cancelled = true; };
  }, [invalid, invalidRevision, metadata]);
  if (settings.status === "loading") return <Text style={style}>正在读取设置…</Text>;
  if (settings.status !== "ready") {
    const blocked = settings.status === "invalid" && configured !== true;
    const reason = metaError !== null
      ? metaError
      : configured === null
        ? "正在读取受信配置状态…"
        : "尚未配置受信 agent-setup.json；未配置时不能重置，原设置文档不会被改动。";
    return (
      <SettingsSection title="读取设置">
        <SettingsCard>
          <ErrorText text={settings.error} style={style} />
          <SettingsAction label="重新读取" actionLabel="重试" onPress={settings.reload} />
          {settings.status === "invalid" ? (
            <>
              <SettingsAction
                label="恢复受信配置"
                actionLabel="重置"
                disabled={blocked}
                onPress={() => { if (!blocked) void settings.reset(); }}
              />
              {blocked ? <SettingsRow label="重置不可用" hint={reason} /> : null}
            </>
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
  const [unadopted, setUnadopted] = useState<Array<{ id: string; kind: string; reason: string }>>([]);
  // 只有「用户已开始编辑且尚未保存」时才阻止外部快照覆盖表单。
  const dirty = useRef(false);
  const loadedRevision = useRef<string | null>(null);
  // 草稿的起始 revision：草稿一旦脏，其它设备的保存不会改变它，从而在保存时如实报冲突。
  const baseRevision = useRef<string | null>(null);
  // 最新一次渲染看到的 revision；回包必须与它一致，才能把表单与 revision 一起采用。
  const currentRevision = useRef(settings.revision);
  const metaRequest = useRef(0);
  const revisionWaiters = useRef<Array<() => void>>([]);
  // 最近一次与当前 revision 对齐并被表单采用的元数据；保存后核对采用结果时复用同一快照。
  const adoptedMeta = useRef<SetupMetadata | null>(null);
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
          // 服务端元数据仍是旧 revision：有界重试，等待设置快照追上；耗尽后给出可重试错误，
          // 不能留下 draft===null 的永久“正在读取”状态。
          if (attempt === 9) {
            setMetaError("受信配置版本尚未与当前设置同步。请点重试；在此之前不会显示服务列表。");
            return false;
          }
          await new Promise((resolve) => setTimeout(resolve, 0));
          continue;
        }
        // 表单与草稿起始 revision 在同一批更新里采用，不能先用新 revision
        // 配旧表单，否则下一次保存会静默覆盖别人的选择。
        setDraft(formValues(value.settings));
        adoptedMeta.current = value;
        baseRevision.current = revision;
        loadedRevision.current = revision;
        return !value.settingsError && value.settingsAvailable !== false && value.configured !== false;
      } catch (failure: unknown) {
        if (request !== metaRequest.current) return false;
        setMeta(null);
        setMetaError("受信配置读取失败："
          + (failure instanceof Error ? failure.message : String(failure))
          + "。请点重试；在此之前不会显示服务列表。");
        return false;
      }
    }
    if (request === metaRequest.current) {
      setMetaError("受信配置读取未在有限次重试内完成。请点重试；在此之前不会显示服务列表。");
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

  // 无受信配置或尚无有效快照时，都不允许把表单写回设置文档。
  const persistenceBlocked = meta?.configured === false || meta?.settingsAvailable === false;
  const blockedReason = meta?.configured === false
    ? "尚未配置受信 agent-setup.json；请先由管理员配置，未配置时不能新增、保存或重置。"
    : meta?.settingsAvailable === false
      ? "尚无有效设置快照；当前仅显示受信配置，请重载或恢复受信配置后再操作。"
      : null;

  const addPublic = useCallback(() => {
    if (persistenceBlocked) {
      setError(blockedReason ?? "当前不能修改设置");
      return;
    }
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
    // 新加入的公开服务按当前 provider 可用性初始化开关；没有接收方时保持关闭，
    // 不能先以 enabled:true 落进表单再靠保存报错。
    const canEnable = meta !== null && serviceCanEnable(undefined, meta.providers, meta.providers);
    edit((current) => ({
      ...current,
      publicServers: [...(current.publicServers ?? []), {
        id, enabled: canEnable, url: newUrl.trim(),
      }],
    }));
    setNewId("");
    setNewUrl("");
    setError(canEnable ? null : "新增服务没有可接收的 provider，已保持关闭；保存后会指出未采用");
  }, [blockedReason, draft?.publicServers, edit, meta, meta?.mcp.servers, newId, newUrl, persistenceBlocked]);

  const save = useCallback(async (): Promise<boolean> => {
    if (draft === null || meta === null || meta.configured === false || meta.settingsAvailable === false) return false;
    setError(null);
    setNotice(null);
    setUnadopted([]);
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
        setError("设置已写入，但生效未确认。请修正设置或重载核对。");
        return false;
      }
      // 保存后按服务 ID 核对服务端实际采用的 provider 集合与启停，未采用的项逐条指出。
      const effectiveMeta = adoptedMeta.current;
      const unadoptedNow = effectiveMeta === null
        ? [{ id: "", kind: "meta", reason: "无法重读有效设置以核对保存结果" }]
        : unadoptedAfterSave({ payload: prepared.payload, meta: effectiveMeta });
      if (unadoptedNow.length > 0) {
        setUnadopted(unadoptedNow);
        setError("已保存，但以下服务未按保存值采用："
          + unadoptedNow.map((item) => (item.id ? item.id + "（" + item.reason + "）" : item.reason)).join("；"));
        toast.show("设置已保存，但有未采用项", { variant: "warning" });
        return false;
      }
      setUnadopted([]);
      setNotice("已保存并重读；不中断当前正在运行的会话，新设置将在下一次交互式打开会话时装配（旧会话重开也可能采用；历史打开不注入）。");
      toast.show("设置已保存，将在下次交互式打开时装配", { variant: "success" });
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
    setUnadopted([]);
    void settings.reload()
      .then(() => waitForRevision(previous))
      .then(() => loadMeta(true));
  }, [loadMeta, settings, waitForRevision]);

  const reset = useCallback(async () => {
    if (meta?.configured === false) {
      setError("尚未配置受信 agent-setup.json；未配置时不能重置。");
      return;
    }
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
  }, [loadMeta, meta?.configured, settings, waitForRevision]);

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

  const guard = draft.roleGuard;
  const changeGuard = (patch: Partial<NonNullable<AgentSetupSettings["roleGuard"]>>) =>
    edit((current) => current.roleGuard
      ? { ...current, roleGuard: { ...current.roleGuard, ...patch } }
      : current);
  const trusted = meta.mcp.servers;
  const saveDisabled = settings.saving || saveBusy || persistenceBlocked;
  const editDisabled = settings.saving || saveBusy || persistenceBlocked;
  const serverValue = (id: string) => (draft.servers ?? []).find((entry) => entry.id === id)?.enabled ?? false;
  const publicServers = draft.publicServers ?? [];

  return (
    <View style={{ gap: 16 }}>
      {guard && (
        <SettingsSection title="受管角色">
          <SettingsCard>
            <SettingsSwitch label="创建保护" hint="检查受管角色正文，Claude 普通会话仍可使用"
              disabled={editDisabled} value={guard.enabled}
              onValueChange={(enabled) => changeGuard({ enabled })} />
            <SettingsSwitch label="装配诊断" hint="核对创建阶段与持久化结果，记录状态，不保存正文"
              disabled={editDisabled} value={guard.diagnostics}
              onValueChange={(diagnostics) => changeGuard({ diagnostics })} />
            {meta.providers.map((id) => (
              <SettingsSwitch key={id} label={id} hint="对该 Provider 应用以上设置"
                value={guard.providers.includes(id)} disabled={editDisabled}
                onValueChange={(selected) => changeGuard({
                  providers: selected ? [...new Set([...guard.providers, id])] : guard.providers.filter((p) => p !== id),
                })} />
            ))}
          </SettingsCard>
        </SettingsSection>
      )}
      <SettingsSection title="MCP 服务">
        <SettingsCard>
          {trusted.length === 0 && publicServers.length === 0
            ? <SettingsRow label="还没有可用的 MCP 服务" />
            : null}
          {trusted.map((server) => {
            const entry = (draft.servers ?? []).find((item) => item.id === server.id);
            const canEnable = serviceCanEnable(entry?.providers, server.allowedProviders, meta.providers);
            const requested = serverValue(server.id);
            // 空绑定/无交集时既不能开启，也不应把「已开」误显示为可用；关闭动作仍保留。
            const enableBlocked = !canEnable;
            const current = canEnable ? requested : false;
            const baseHint = server.auth
              ? "认证服务 · 目标与变量由宿主配置"
              : server.url ?? server.command ?? "无认证服务";
            return (
              <SettingsSwitch
                key={server.id}
                label={server.id}
                hint={baseHint + (enableBlocked ? " · 绑定为空或与许可范围无交集，不能开启" : "")}
                value={current}
                disabled={editDisabled || enableBlocked}
                onValueChange={(enabled) => {
                  if (enabled && !canEnable) {
                    setError("服务 " + server.id + " 的绑定为空或与许可范围无交集，不能开启");
                    return;
                  }
                  changeServer(server.id, enabled);
                }}
              />
            );
          })}
          {publicServers.map((server) => {
            const canEnable = serviceCanEnable(server.providers, meta.providers, meta.providers);
            // 没有接收方时既有条目也不能强开；按有效值显示为关闭。
            const enableBlocked = !canEnable;
            const current = canEnable ? server.enabled : false;
            return (
              <SettingsSwitch
                key={server.id}
                label={server.id}
                hint={"无认证 · " + server.url
                  + (enableBlocked ? " · 没有可接收的 provider，不能开启" : "")}
                value={current}
                disabled={editDisabled || enableBlocked}
                onValueChange={(enabled) => {
                  if (enabled && !canEnable) {
                    setError("服务 " + server.id + " 没有可接收的 provider，不能开启");
                    return;
                  }
                  changePublic(server.id, { enabled });
                }}
              />
            );
          })}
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
        {blockedReason && <SettingsRow label="设置不可写" hint={blockedReason} />}
        {unadopted.length > 0 && (
          <SettingsRow label="未采用的服务" hint={unadopted.map((item) =>
            (item.id ? item.id + "：" : "") + item.reason).join("；")} />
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
            disabled={settings.saving || saveBusy || meta.configured === false}
            onPress={() => { void reset(); }} />
        )}
        <SettingsRow label="下次交互式打开时装配" hint="不中断正在运行的会话；旧会话重开也可能采用，切换提供方后重开按目标范围装配；历史打开不注入。" />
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
                disabled={editDisabled}
              />
              <SettingsInput
                label="HTTPS 地址"
                hint="无凭据、无查询串、无片段的 https:// 地址；不支持 headers、环境变量、命令或参数。"
                initialValue={newUrl}
                onChangeText={setNewUrl}
                placeholder="https://example.com/mcp"
                disabled={editDisabled}
              />
              <SettingsAction label="加入列表" actionLabel="加入" disabled={editDisabled} onPress={addPublic} />
              {publicServers.map((server) => (
                <View key={server.id} style={{ gap: 8 }}>
                  <SettingsInput
                    label={server.id + " 的地址"}
                    initialValue={server.url}
                    onChangeText={(value) => changePublic(server.id, { url: value })}
                    disabled={editDisabled}
                  />
                  <SettingsAction
                    label={"移除 " + server.id}
                    actionLabel="移除"
                    disabled={editDisabled}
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
            <SettingsRow key={entry.id + entry.reason} label={entry.id} hint={ignoredReason(entry.reason)} />
          ))}
        </SettingsCard>
      )}
    </View>
  );
}
