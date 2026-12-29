// 组件级夹具：转译真实 client/session-info.tsx，用 React Native / Paseo UI 薄桩验证胶囊、
// 桌面 popover、紧凑 Modal 与面板的四区首屏、异常置顶、失败/成功空/非空和暗色配色。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

import "./support/ts-resolve.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));

const RN_STUB = `
import React from "react";
const host = (name) => (props) => React.createElement(name, props, props.children);
// Real RN merges a style array before painting; flatten it here so tests assert
// the effective style, while fonts.test.mjs checks the array order itself.
const flat = (style) => Array.isArray(style)
  ? style.reduce((merged, item) => ({ ...merged, ...flat(item) }), {})
  : (style ?? {});
export const View = host("View");
export const Text = (props) => React.createElement("Text", { ...props, style: flat(props.style) }, props.children);
export const Pressable = host("Pressable");
export const ScrollView = host("ScrollView");
export const TextInput = (props) => React.createElement("TextInput", { ...props, style: flat(props.style) }, props.children);
export const Platform = { get OS() { return globalThis.__SESSION_INFO_UI__?.platformOS ?? "web"; } };
export function useWindowDimensions() { return { width: globalThis.__SESSION_INFO_UI__?.width ?? 960, height: 844 }; }
const animationEvent = (event) => {
  const events = globalThis.__SESSION_INFO_UI__?.animationEvents;
  if (Array.isArray(events)) events.push(event);
};
export const Animated = {
  Value: class {
    constructor(value) { this.value = value; }
    setValue(value) { this.value = value; }
    interpolate(config) { return { ...config, value: this.value }; }
  },
  View: (props) => React.createElement("Animated.View", { ...props, style: flat(props.style) }, props.children),
  timing: (value, config) => ({
    start() {
      animationEvent({
        type: "timing-start",
        fromValue: value.value,
        toValue: config.toValue,
        duration: config.duration,
        native: config.useNativeDriver,
      });
      value.setValue(config.toValue);
    },
    stop() { animationEvent({ type: "timing-stop" }); },
  }),
  loop: (animation) => ({
    start() {
      animationEvent({ type: "loop-start" });
      animation.start();
    },
    stop() {
      animationEvent({ type: "loop-stop" });
      animation.stop();
    },
  }),
};
`;

const CLIENT_STUB = `
export function useRpc(contract) { return globalThis.__SESSION_INFO_UI__.rpcs[contract.name]; }
export function useWorkspaceLayout() { return globalThis.__SESSION_INFO_UI__.workspaceLayout; }
export function useSettings() { return { status: "loading" }; }
export function useComposer() { return globalThis.__SESSION_INFO_UI__.composer ?? { context: "agent", setMetadata: async () => {} }; }
`;

const UI_STUB = `
import React from "react";
import { Pressable } from "react-native";
export const ComposerPill = (props) => React.createElement(Pressable, {
  accessibilityRole: "button", accessibilityLabel: props.title ?? props.label,
  icon: props.icon, label: props.label, onPress: props.onPress,
});
export const Icon = (props) => React.createElement("Icon", props);
export const ScrollView = (props) => React.createElement("ScrollView", props, props.children);
export const SettingsSection = (props) => React.createElement("SettingsSection", props, props.children);
export const SettingsCard = (props) => React.createElement("SettingsCard", props, props.children);
export const SettingsRow = (props) => React.createElement("SettingsRow", props, props.children);
export const SettingsSwitch = (props) => React.createElement("SettingsSwitch", props, props.children);
export const SettingsInput = (props) => React.createElement("SettingsInput", props, props.children);
export const SettingsAction = (props) => React.createElement("SettingsAction", props, props.children);
export const Modal = Object.assign((props) => React.createElement(
  "Modal",
  { open: props.open, title: props.title, onOpenChange: props.onOpenChange },
  props.open ? React.createElement("View", { testID: "modal-header", style: { flexDirection: "row", alignItems: "center" } },
    props.icon ? React.createElement("View", { testID: "modal-header-leading" }, props.icon) : null,
    React.createElement("Text", { testID: "modal-header-title", numberOfLines: 1 }, props.title),
    React.createElement(Pressable, {
      testID: "modal-header-close",
      accessibilityRole: "button",
      accessibilityLabel: "关闭",
      onPress: () => props.onOpenChange && props.onOpenChange(false),
    }),
  ) : null,
  props.children,
), { Content: (props) => React.createElement("ModalContent", props, props.children) });
export function useToast() { return { show() {}, error() {} }; }
`;

const FILES = [
  "client/session-info.tsx",
  "shared/session-info.ts",
  "client/fonts/text.tsx",
  "client/fonts/index.ts",
  "client/fonts/jetbrains-mono-data.ts",
];

const DARK = {
  colors: {
    surface0: "#111111", surface1: "#1c1c1c", surface2: "#2a2a2a", border: "#444444",
    foreground: "#f5f5f5", foregroundMuted: "#a0a0a0", accent: "#88aaff",
    accentForeground: "#000000", statusSuccess: "#44cc88", statusWarning: "#ffcc44",
    statusDanger: "#ff6666",
  },
  fontSize: { sm: 12, base: 14, lg: 16 },
};

async function loadModule(t, file, extraFiles = []) {
  const root = await mkdtemp(join(tmpdir(), "paseo-session-info-ui-"));
  if (t && typeof t.after === "function") {
    t.after(() => rm(root, { recursive: true, force: true }));
  }
  await symlink(join(REPO, "node_modules"), join(root, "node_modules"), "dir");
  for (const sourceFile of [...FILES, ...extraFiles]) {
    let source;
    try {
      source = await readFile(join(REPO, sourceFile), "utf8");
    } catch {
      if (extraFiles.includes(sourceFile)) continue;
      throw new Error("缺少夹具文件：" + sourceFile);
    }
    const output = ts.transpileModule(source, {
      fileName: sourceFile,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;
    const target = join(root, sourceFile.replace(/\.tsx?$/, ".js"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, output);
  }
  await mkdir(join(root, "stubs"), { recursive: true });
  await writeFile(join(root, "stubs", "react-native.js"), RN_STUB);
  await writeFile(join(root, "stubs", "plugin-client.js"), CLIENT_STUB);
  await writeFile(join(root, "stubs", "plugin-ui.js"), UI_STUB);
  const hook = `
export async function resolve(specifier, context, next) {
  if (specifier === "react-native") return next(${JSON.stringify(pathToFileURL(join(root, "stubs", "react-native.js")).href)}, context);
  if (specifier === "@getpaseo/plugin/client") return next(${JSON.stringify(pathToFileURL(join(root, "stubs", "plugin-client.js")).href)}, context);
  if (specifier === "@getpaseo/plugin/client/ui") return next(${JSON.stringify(pathToFileURL(join(root, "stubs", "plugin-ui.js")).href)}, context);
  try { return await next(specifier, context); }
  catch (error) {
    if (specifier.startsWith(".") && !/\\.[cm]?[jt]sx?$/.test(specifier)) return next(specifier + ".js", context);
    throw error;
  }
}`;
  register(`data:text/javascript,${encodeURIComponent(hook)}`);
  let targetFile = file.replace(/\.tsx?$/, ".js");
  if (file === "index.client.tsx") targetFile = "index.client.js";
  const module = await import(pathToFileURL(join(root, targetFile)).href);
  return { module, close: () => rm(root, { recursive: true, force: true }) };
}

function sampleInfo(overrides = {}) {
  return {
    generatedAt: "2026-12-27T12:00:00.000Z",
    agent: {
      ok: true, error: null, id: "agent_1", title: "测试会话", provider: "codex-cchp",
      model: "deepseek-flash", modeId: "full-access", thinkingOptionId: "high",
      status: "running", cwd: "/tmp/work", createdAt: "2026-12-27T10:30:00.000Z",
      contextUsage: { usedTokens: 12000, maxTokens: 128000 },
      workspaceId: "wks_1", background: false,
      parentAgentId: "parent_1", archived: false,
      capabilities: { supportsMcpServers: true, supportsStreaming: true },
      persistedSystemPrompt: { present: true, length: 50, sha256: "abc", roleName: "任务执行" },
      runtimeInfo: { model: "deepseek-flash", modeId: "full-access", thinkingOptionId: "high" },
    },
    prompt: {
      ok: true, error: null, declaredRole: "任务执行", roleKey: "implement", roleName: "任务执行",
      roleMatch: "exact", sourceForm: "wrapped", roleMatchSource: "wrapped",
      sourceFile: "/managed/subagents/IMPLEMENT.md", sourceLength: 30,
      profile: { id: "cchp-implement", name: "任务执行", provider: "codex-cchp", model: "deepseek-flash",
        modeId: "full-access", match: "exact", systemPromptLength: 50 },
      profilesError: null, note: "保存的角色提示词与当前部署逐字节一致。",
    },
    daemon: {
      ok: true, error: null,
      defaultSystemPrompt: false,
      appendSystemPrompt: { present: true, length: 12, sha256: "def" },
      mcp: { enabled: true, injectIntoAgents: true, note: "旧 mcp.enabled 仅作兼容配置；当前公共 API 不据此证明第三方 MCP 已加载。" },
      tools: { enabled: true, groups: { orchestration: true, browser: true } },
      providerToolPolicy: { provider: "codex-cchp", declared: true, enabled: true, disabledTools: ["shell"], note: "来自 provider 配置的 paseoTools 策略。" },
      openingCapabilities: { status: "captured", capturedAt: "2026-12-27T11:59:00.000Z", provider: "codex-cchp", workspaceId: "wks_1",
        tools: true, disabledTools: ["tool_x"], appendSystemPrompt: true, mcpServers: true, note: "打开时能力说明。" },
      pluginsEnabled: true,
      plugins: [{ id: "paseo-agent-setup", enabled: true, required: false, source: "directory", path: "/x" }],
      skillsSelection: { mode: "custom", skills: ["luca-core"] },
      envOverrideKeys: ["SECRET_TOKEN"],
      agentProfiles: [{ id: "cchp-implement", name: "任务执行", provider: "codex-cchp",
        model: "deepseek-flash", modeId: "full-access", systemPromptLength: 50 }],
      note: "配置声明说明",
    },
    skills: {
      declared: {
        ok: true, error: null, configured: false, enabled: false, managedRoot: "", importedRoot: "",
        disabled: [], managed: [],
        imported: [], managedError: null, importedError: null,
        note: "本插件不单独维护技能清单（由提供方原生发现承担），仅显示提供方返回的实时技能命令。",
      },
      live: {
        ok: true, error: null, total: 1,
        skills: [{ name: "luca-core", description: "核心" }],
        commands: [{ name: "luca-core", description: "核心", kind: "skill" }],
        note: "来自当前会话提供方返回的 skill 类命令；不证明技能正文已加载，也不推断来自插件索引。",
      },
    },
    mcp: {
      declared: {
        ok: true, error: null,
        servers: [{ id: "onlyboxes", name: "mcp_env_onlyboxes", enabled: true, transport: "http",
          hasAuth: false, providers: ["codex-cchp"], url: { scheme: "https", host: "example.invalid", hasQuery: true } }],
        note: "只表示本插件声明，不证明提供方已接受并加载。",
      },
      captured: { status: "captured", servers: [{ id: "onlyboxes", name: "mcp_env_onlyboxes", provider: "codex-cchp", providers: ["codex-cchp"] }], total: 1, truncated: false, note: "捕获说明" },
    },
    contributions: {
      status: "captured", stale: false, capturedAt: "2026-12-27T11:59:00.000Z",
      provider: "codex-cchp", workspaceId: "wks_1", reason: "create", purpose: "interactive",
      matched: true, contextMatches: true,
      appendSystemPrompt: [{ present: true, length: 200, sha256: "ghi" }],
      totalPrompt: 1, mcpServers: [{ id: "onlyboxes", name: "mcp_env_onlyboxes", provider: "codex-cchp", providers: ["codex-cchp"] }], totalMcpServers: 1,
      tools: ["dispatch_role"], totalTools: 1, truncated: false, note: "来自本插件本次会话打开增量。",
    },
    provider: {
      ok: true, error: null,
      catalog: { found: true, provider: "codex-cchp", status: "ready", enabled: true,
        source: "custom", label: "CCHP", error: null, modelsCount: 3,
        modes: ["full-access"], defaultModeId: "full-access", launchWrap: true },
      capabilities: { source: "agent_snapshot", values: { supportsMcpServers: true, supportsToolInvocations: false } },
      note: "provider 说明",
    },
    ...overrides,
  };
}

async function mountPanel(Component, props, rpcImpl, width = 960) {
  const React = await import("react");
  const { create, act } = await import("react-test-renderer");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.__SESSION_INFO_UI__ = { rpcs: { "session-info": rpcImpl }, width };
  let renderer;
  await act(async () => {
    renderer = create(React.createElement(Component, props));
    await new Promise((resolve) => setImmediate(resolve));
  });
  return { renderer, act };
}

function textOf(root) {
  return root.findAll((node) => node.type === "Text")
    .map((node) => {
      const flat = (value) => typeof value === "string" ? value
        : Array.isArray(value) ? value.map(flat).join("") : "";
      return flat(node.props.children);
    }).join("\n");
}

function hasRow(text, label, value) {
  return text.includes(label + "\n" + value);
}

function localStamp(iso) {
  const date = new Date(Date.parse(iso));
  const pad = (value) => String(value).padStart(2, "0");
  return String(date.getFullYear()) + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate())
    + " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

function cardOf(root, testID) {
  const card = root.findAll((node) => node.type === "View" && node.props.testID === testID)[0];
  assert.ok(card, "缺少卡片：" + testID);
  return card;
}

function byTestID(root, testID) {
  const node = root.findAll((item) => item.props.testID === testID)[0];
  assert.ok(node, "缺少元素：" + testID);
  return node;
}

function rowOf(root, prefix, index) {
  return byTestID(root, prefix + String(index));
}

function rowTexts(row) {
  return row.findAll((node) => node.type === "Text").map((node) => {
    const flat = (value) => typeof value === "string" ? value : Array.isArray(value) ? value.map(flat).join("") : "";
    return flat(node.props.children);
  });
}

function rowStatus(row) {
  const texts = rowTexts(row);
  return texts[texts.length - 1];
}

function rowStatusColor(row, label) {
  const node = row.findAll((node) => node.type === "Text" && node.props.children === label)[0];
  assert.ok(node, "缺少状态文字：" + label);
  return node.props.style?.color;
}

function rowHasIcon(row, name) {
  return row.findAll((node) => node.type === "Icon" && node.props.name === name).length > 0;
}

const DEFAULT_PROPS = {
  workspaceId: "wks_1", agentId: "agent_1", theme: DARK,
  layout: { compact: false, platform: "web" }, host: { id: "local", label: "本机" },
  navigation: {}, close: () => {}, openScreen: () => {},
};

test("胶囊：桌面宽屏原生标签；紧凑模式使用 Modal；宽屏移动保留宿主 popover", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const React = await import("react");
  const { create, act } = await import("react-test-renderer");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const calls = [];
  globalThis.__SESSION_INFO_UI__ = {
    rpcs: { "session-info": async () => sampleInfo() },
    workspaceLayout: { open: (target, options) => { calls.push({ target, options }); } },
  };
  let opened = null;
  let popoverCalls = 0;
  const render = async (layout) => {
    let renderer;
    await act(async () => {
      renderer = create(React.createElement(module.SessionInfoPill, {
        workspaceId: "wks_1", agentId: "agent_1", theme: DARK, layout,
        host: { id: "local", label: "本机" }, navigation: {}, openScreen: () => {},
        openPopover: (Content) => { popoverCalls += 1; opened = Content; },
      }));
    });
    const pills = renderer.root.findAll((node) => node.type === "Pressable" && node.props.label === "会话信息");
    assert.equal(pills.length, 1);
    assert.equal(pills[0].props.accessibilityLabel, "查看当前会话装配信息");
    assert.equal(pills[0].props.icon, "Info");
    await act(async () => { await pills[0].props.onPress(); });
    return renderer;
  };
  const desktop = await render({ compact: false, platform: "web" });
  assert.equal(opened, null, "桌面宽屏不打开 popover");
  assert.equal(popoverCalls, 0);
  assert.equal(desktop.root.findAll((node) => node.type === "Modal").length, 0, "桌面宽屏不使用 Modal");
  assert.deepEqual(calls, [{ target: { panelId: "current-session-info", params: { agentId: "agent_1" } }, options: { intent: "reveal" } }]);
  await render({ compact: false, platform: "web" });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.intent, "reveal");

  const compactIos = await render({ compact: true, platform: "ios" });
  assert.equal(popoverCalls, 0, "紧凑模式不再打开宿主底部面板");
  assert.equal(calls.length, 2, "紧凑模式不打开原生标签");
  assert.equal(opened, null);
  const compactIosModal = compactIos.root.findAll((node) => node.type === "Modal")[0];
  assert.ok(compactIosModal, "紧凑模式使用 Modal");
  assert.equal(compactIosModal.props.open, true, "打开后 Modal 为 open");
  assert.equal(compactIosModal.props.title, "当前会话信息");

  const wideIos = await render({ compact: false, platform: "ios" });
  assert.equal(opened, module.SessionInfoPanel, "宽屏 iOS 也走 popover");
  assert.equal(popoverCalls, 1);
  assert.equal(wideIos.root.findAll((node) => node.type === "Modal").length, 0);
  await render({ compact: false, platform: "android" });
  assert.equal(opened, module.SessionInfoPanel, "宽屏 Android 也走 popover");
  assert.equal(popoverCalls, 2);

  const compactWeb = await render({ compact: true, platform: "web" });
  assert.equal(popoverCalls, 2, "紧凑 Web 也使用 Modal，不走宿主 popover");
  assert.equal(compactWeb.root.findAll((node) => node.type === "Modal").length, 1, "紧凑 Web 使用 Modal");
  assert.equal(calls.length, 2, "Modal 分支不得打开原生标签");
});

test("紧凑 Modal：宿主标题与刷新、关闭单行，正文去重、刷新、切换会话与关闭重开", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const React = await import("react");
  const { create, act } = await import("react-test-renderer");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const rpcInputs = [];
  let currentInfo = sampleInfo();
  let workspaceOpens = 0;
  let popoverCalls = 0;
  globalThis.__SESSION_INFO_UI__ = {
    rpcs: {
      "session-info": async (input) => {
        rpcInputs.push(input);
        return currentInfo;
      },
    },
    width: 390,
    workspaceLayout: { open: () => { workspaceOpens += 1; } },
  };
  const pillProps = {
    workspaceId: "wks_1", agentId: "agent_1", theme: DARK,
    layout: { compact: true, platform: "ios" },
    host: { id: "local", label: "本机" }, navigation: {}, openScreen: () => {},
    openPopover: () => { popoverCalls += 1; },
  };
  let renderer;
  await act(async () => {
    renderer = create(React.createElement(module.SessionInfoPill, pillProps));
  });
  const closedModal = renderer.root.findAll((node) => node.type === "Modal")[0];
  assert.ok(closedModal, "紧凑模式挂载 Modal 容器");
  assert.equal(closedModal.props.open, false, "初始 Modal 关闭");
  assert.equal(renderer.root.findAll((node) => node.type === "ModalContent").length, 1, "Modal.Content 保留给宿主关闭过渡");
  assert.equal(renderer.root.findAll((node) => node.type === "View" && node.props.testID === "session-info-content").length, 0, "关闭时不挂载 SessionInfoView");
  assert.equal(rpcInputs.length, 0, "关闭时无后台 RPC");
  const pill = renderer.root.findAll((node) => node.type === "Pressable" && node.props.label === "会话信息")[0];
  assert.ok(pill, "存在会话信息胶囊");
  await act(async () => { await pill.props.onPress(); });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(rpcInputs.length, 1, "打开即读取当前会话");
  assert.equal(popoverCalls, 0, "紧凑模式不打开宿主 popover");
  assert.equal(workspaceOpens, 0, "紧凑模式不打开桌面标签");
  const modal = renderer.root.findAll((node) => node.type === "Modal")[0];
  assert.ok(modal, "紧凑模式展示 Modal");
  assert.equal(modal.props.title, "当前会话信息", "宿主 Modal 标题为当前会话信息");
  const header = byTestID(modal, "modal-header");
  assert.equal(header.props.style.flexDirection, "row", "刷新、标题与关闭同一行");
  const modalTitle = byTestID(modal, "modal-header-title");
  assert.equal(modalTitle.props.children, "当前会话信息");
  assert.equal(modalTitle.props.numberOfLines, 1, "宿主标题单行");
  const leading = byTestID(modal, "modal-header-leading");
  const headerRefresh = leading.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "刷新会话信息");
  assert.equal(headerRefresh.length, 1, "左侧提供可访问名称的刷新按钮");
  assert.equal(headerRefresh[0].props.style.width, 44, "刷新按钮 44pt 触摸宽度");
  assert.equal(headerRefresh[0].props.style.height, 44, "刷新按钮 44pt 触摸高度");
  const close = byTestID(modal, "modal-header-close");
  assert.equal(close.props.accessibilityLabel, "关闭", "关闭走宿主按钮");
  const modalContent = modal.findAll((node) => node.type === "ModalContent")[0];
  assert.ok(modalContent, "使用 Modal.Content");
  assert.equal(modalContent.props.scrollable, false, "Modal.Content 关闭宿主滚动，交由正文自身滚动");
  assert.equal(modalContent.props.contentContainerStyle.padding, 0, "正文内边距由 SessionInfoView 控制");
  const modalBody = byTestID(modal, "session-info-content");
  assert.equal(modal.findAll((node) => node.type === "View" && node.props.testID === "session-header").length, 0, "正文去掉重复 header");
  assert.equal(modalBody.findAll((node) => node.type === "Text" && node.props.children === "当前会话信息").length, 0, "正文不重复宿主标题");
  assert.equal(modal.findAll((node) => node.type === "Pressable" && node.props.accessibilityLabel === "刷新会话信息").length, 1, "整份 Modal 只有宿主头部的刷新按钮");
  const bodyScroll = modal.findAll((node) => node.type === "ScrollView");
  assert.equal(bodyScroll.length, 1, "正文保留唯一滚动容器");
  assert.equal(bodyScroll[0].props.contentContainerStyle.padding, 12, "紧凑正文内边距保持 12");
  assert.ok(textOf(modalBody).includes("任务执行"), "正文内容已加载");

  await act(async () => { await headerRefresh[0].props.onPress(); });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(rpcInputs.length, 2, "刷新按钮读取当前会话");
  assert.deepEqual(rpcInputs[1], { agentId: "agent_1" });

  await act(async () => { close.props.onPress(); });
  const closedAgain = renderer.root.findAll((node) => node.type === "Modal")[0];
  assert.equal(closedAgain.props.open, false, "宿主关闭后 Modal 关闭");
  assert.equal(renderer.root.findAll((node) => node.type === "View" && node.props.testID === "session-info-content").length, 0, "关闭后卸载 SessionInfoView");
  assert.equal(rpcInputs.length, 2, "关闭不产生后台 RPC");
  assert.equal(popoverCalls, 0);
  const pillAgain = renderer.root.findAll((node) => node.type === "Pressable" && node.props.label === "会话信息")[0];
  await act(async () => { await pillAgain.props.onPress(); });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(rpcInputs.length, 3, "关闭重开后重新读取");

  currentInfo = sampleInfo({ agent: { ...sampleInfo().agent, id: "agent_2", cwd: "/tmp/agent-2" } });
  await act(async () => {
    renderer.update(React.createElement(module.SessionInfoPill, { ...pillProps, agentId: "agent_2" }));
  });
  const duringSwitch = textOf(byTestID(renderer.root, "session-info-content"));
  assert.equal(duringSwitch.includes("/tmp/work"), false, "切换会话后不再显示前一个会话内容");
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(rpcInputs.length, 4, "切换会话时按新 agent 重读");
  assert.deepEqual(rpcInputs[3], { agentId: "agent_2" });
  assert.ok(textOf(renderer.root).includes("/tmp/agent-2"), "切换会话后显示新会话内容");

  const originalRpc = globalThis.__SESSION_INFO_UI__.rpcs["session-info"];
  globalThis.__SESSION_INFO_UI__.rpcs["session-info"] = async (input) => {
    rpcInputs.push(input);
    throw new Error("offline");
  };
  let errorRenderer;
  await act(async () => {
    errorRenderer = create(React.createElement(module.SessionInfoPill, { ...pillProps, agentId: "agent_error" }));
  });
  const errorPill = errorRenderer.root.findAll((node) => node.type === "Pressable" && node.props.label === "会话信息")[0];
  await act(async () => { await errorPill.props.onPress(); });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const errorModal = errorRenderer.root.findAll((node) => node.type === "Modal")[0];
  assert.equal(errorModal.findAll((node) => node.type === "View" && node.props.testID === "session-header").length, 0, "错误态正文无重复 header");
  assert.equal(errorModal.findAll((node) => node.type === "Pressable" && node.props.accessibilityLabel === "刷新会话信息").length, 1, "错误态只有头部一个刷新按钮");
  assert.equal(errorModal.findAll((node) => node.type === "Pressable" && node.props.accessibilityLabel === "重试读取会话信息").length, 1, "错误态保留正文重试按钮");
  assert.equal(errorModal.findAll((node) => node.type === "Text" && node.props.children === "当前会话信息").length, 1, "错误态仅宿主头部保留一次标题");
  globalThis.__SESSION_INFO_UI__.rpcs["session-info"] = originalRpc;
});

test("紧凑 Modal 刷新反馈：旋转、防连点、成功短显 Check、失败可重试，初开/切换/关闭不串并清理定时器", async (t) => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const mockedSetTimeout = globalThis.setTimeout;
  const mockedClearTimeout = globalThis.clearTimeout;
  const scheduledTimers = new Set();
  globalThis.setTimeout = (fn, ms, ...args) => {
    const id = mockedSetTimeout(() => {
      scheduledTimers.delete(id);
      fn(...args);
    }, ms);
    scheduledTimers.add(id);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    scheduledTimers.delete(id);
    mockedClearTimeout(id);
  };
  t.after(() => {
    t.mock.timers.reset();
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  });

  const { module } = await loadModule(t, "client/session-info.tsx");
  const React = await import("react");
  const { create, act } = await import("react-test-renderer");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const pending = [];
  globalThis.__SESSION_INFO_UI__ = {
    rpcs: {
      "session-info": (input) => new Promise((resolve, reject) => {
        pending.push({ input, resolve, reject });
      }),
    },
    width: 390,
    platformOS: "ios",
    workspaceLayout: { open() {} },
    animationEvents: [],
  };
  const pillProps = {
    workspaceId: "wks_1", agentId: "agent_1", theme: DARK,
    layout: { compact: true, platform: "ios" },
    host: { id: "local", label: "本机" }, navigation: {}, openScreen: () => {},
    openPopover: () => {},
  };
  const flush = () => act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const refreshButton = () => renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "刷新会话信息")[0];
  const leading = () => byTestID(renderer.root, "modal-header-leading");
  const checkIcons = () => leading().findAll((node) => node.type === "Icon" && node.props.name === "Check").length;
  const refreshIcons = () => leading().findAll((node) => node.type === "Icon" && node.props.name === "RefreshCw").length;
  const animationEvents = () => globalThis.__SESSION_INFO_UI__.animationEvents;

  let renderer;
  await act(async () => {
    renderer = create(React.createElement(module.SessionInfoPill, pillProps));
  });
  const pill = () => renderer.root.findAll((node) => node.type === "Pressable" && node.props.label === "会话信息")[0];
  await act(async () => { await pill().props.onPress(); });
  await flush();
  assert.equal(pending.length, 1, "初开自动读取一次");
  assert.equal(refreshButton().props.style.width, 44, "刷新按钮保持 44pt 触摸宽度");
  assert.equal(refreshButton().props.style.height, 44, "刷新按钮保持 44pt 触摸高度");
  assert.equal(refreshButton().props.disabled, true, "初开读取期间禁用刷新");
  assert.equal(checkIcons(), 0, "初开不显示成功反馈");
  await act(async () => { pending[0].resolve(sampleInfo()); });
  await flush();
  assert.equal(refreshButton().props.disabled, false, "初开读取完成后可刷新");
  assert.equal(checkIcons(), 0, "初开成功不显示 Check");
  assert.equal(refreshIcons(), 1, "初开完成保持静态刷新图标");
  assert.equal(scheduledTimers.size, 0, "初开完成无反馈定时器");
  assert.equal(animationEvents().some((event) => event.type === "loop-start"), false, "初开未启动旋转");

  await act(async () => { refreshButton().props.onPress(); });
  assert.equal(pending.length, 2, "手动刷新只发起一次读取");
  assert.equal(refreshButton().props.disabled, true, "刷新期间按钮禁用");
  assert.ok(animationEvents().some((event) => event.type === "loop-start"), "手动刷新启动循环旋转");
  const timingStart = animationEvents().find((event) => event.type === "timing-start");
  assert.ok(timingStart, "手动刷新使用定时动画");
  assert.equal(timingStart.fromValue, 0, "旋转动画从 0 开始");
  assert.equal(timingStart.toValue, 1, "旋转动画到 1 结束");
  assert.equal(timingStart.duration, 700, "旋转单圈时长 700ms");
  assert.equal(timingStart.native, true, "iOS 使用原生驱动");
  const animatedIcon = leading().findAll((node) => node.type === "Animated.View")[0];
  assert.ok(animatedIcon, "刷新图标位于 Animated.View 内");
  assert.deepEqual(animatedIcon.props.style.transform[0].rotate.inputRange, [0, 1], "旋转插值输入范围");
  assert.deepEqual(animatedIcon.props.style.transform[0].rotate.outputRange, ["0deg", "360deg"], "刷新图标使用旋转 transform");
  await act(async () => { refreshButton().props.onPress(); });
  assert.equal(pending.length, 2, "忙时连点不重复读取");
  await act(async () => { t.mock.timers.tick(100); });
  await act(async () => { pending[1].resolve(sampleInfo()); });
  await flush();
  assert.equal(checkIcons(), 0, "短暂旋转期间不提前显示成功");
  assert.equal(refreshIcons(), 1, "短暂旋转期间保持刷新图标");
  assert.equal(scheduledTimers.size, 1, "短暂旋转由定时器收口");
  await act(async () => { t.mock.timers.tick(299); });
  await flush();
  assert.equal(checkIcons(), 0, "未满最短旋转时间不显示成功");
  await act(async () => { t.mock.timers.tick(1); });
  await flush();
  assert.equal(checkIcons(), 1, "成功后显示 Check");
  assert.equal(refreshIcons(), 0, "成功时替换刷新图标");
  assert.equal(refreshButton().props.disabled, true, "成功反馈期间防连点");
  assert.ok(animationEvents().some((event) => event.type === "loop-stop"), "离开旋转态停止循环");
  await act(async () => { refreshButton().props.onPress(); });
  assert.equal(pending.length, 2, "成功反馈期间连点不重复读取");
  await act(async () => { t.mock.timers.tick(999); });
  await flush();
  assert.equal(checkIcons(), 1, "Check 约保留 1 秒");
  await act(async () => { t.mock.timers.tick(1); });
  await flush();
  assert.equal(checkIcons(), 0, "约 1 秒后还原");
  assert.equal(refreshIcons(), 1, "还原刷新图标");
  assert.equal(refreshButton().props.disabled, false, "还原后可再次刷新");
  assert.equal(scheduledTimers.size, 0, "成功反馈定时器已清");

  await act(async () => { refreshButton().props.onPress(); });
  assert.equal(pending.length, 3, "失败场景先发起刷新");
  await act(async () => { t.mock.timers.tick(50); });
  await act(async () => { pending[2].reject(new Error("offline")); });
  await flush();
  await act(async () => { t.mock.timers.tick(350); });
  await flush();
  assert.equal(checkIcons(), 0, "失败不报成功");
  assert.equal(refreshIcons(), 1, "失败还原刷新图标");
  assert.equal(refreshButton().props.disabled, false, "失败后可重试");
  assert.equal(scheduledTimers.size, 0, "失败不残留反馈定时器");
  assert.ok(textOf(renderer.root).includes("暂时无法读取当前会话信息"), "失败保留错误提示");
  await act(async () => { refreshButton().props.onPress(); });
  assert.equal(pending.length, 4, "失败后可再次读取");
  assert.equal(refreshButton().props.disabled, true, "重试期间禁用");
  await act(async () => { t.mock.timers.tick(400); });
  await act(async () => { pending[3].resolve(sampleInfo()); });
  await flush();
  assert.equal(checkIcons(), 1, "重试成功显示 Check");
  assert.equal(scheduledTimers.size, 1, "重试成功进入 1 秒短显");

  const close = byTestID(renderer.root, "modal-header-close");
  await act(async () => { close.props.onPress(); });
  await flush();
  assert.equal(scheduledTimers.size, 0, "成功短显期间关闭清理定时器");
  assert.equal(renderer.root.findAll((node) => node.type === "Modal")[0].props.open, false, "关闭后 Modal 收起");
  await act(async () => { await pill().props.onPress(); });
  await flush();
  assert.equal(pending.length, 5, "关闭重开重新读取");
  assert.equal(checkIcons(), 0, "重开初读不串上次成功");
  await act(async () => { pending[4].resolve(sampleInfo()); });
  await flush();
  await act(async () => { t.mock.timers.tick(1000); });
  await flush();
  assert.equal(checkIcons(), 0, "重开读取成功不显示 Check");
  assert.equal(refreshIcons(), 1, "重开保持刷新图标");
  assert.equal(scheduledTimers.size, 0, "重开无残留定时器");

  await act(async () => { refreshButton().props.onPress(); });
  assert.equal(pending.length, 6, "切换前发起手动刷新");
  await act(async () => { t.mock.timers.tick(400); });
  await act(async () => { pending[5].resolve(sampleInfo()); });
  await flush();
  assert.equal(checkIcons(), 1, "切换前处于成功短显");
  assert.equal(scheduledTimers.size, 1, "切换前存在成功定时器");
  await act(async () => {
    renderer.update(React.createElement(module.SessionInfoPill, { ...pillProps, agentId: "agent_2" }));
  });
  await flush();
  assert.equal(pending.length, 7, "切换会话按新身份重新读取");
  assert.deepEqual(pending[6].input, { agentId: "agent_2" });
  assert.equal(scheduledTimers.size, 0, "切换会话清理旧成功定时器");
  assert.equal(checkIcons(), 0, "切换后不串旧 Check");
  assert.equal(refreshIcons(), 1, "切换后保持刷新图标");
  await act(async () => { t.mock.timers.tick(1000); });
  await act(async () => { pending[6].resolve(sampleInfo({ agent: { ...sampleInfo().agent, id: "agent_2" } })); });
  await flush();
  assert.equal(checkIcons(), 0, "切换后初读成功不显示 Check");
  assert.equal(scheduledTimers.size, 0, "切换后无残留定时器");

  await act(async () => { refreshButton().props.onPress(); });
  const beforeSwitch = pending.length;
  await act(async () => { t.mock.timers.tick(100); });
  await act(async () => {
    renderer.update(React.createElement(module.SessionInfoPill, { ...pillProps, agentId: "agent_3" }));
  });
  await flush();
  assert.equal(pending.length, beforeSwitch + 1, "旋转中切换会按新会话读取");
  await act(async () => {
    pending[beforeSwitch - 1].resolve(sampleInfo({ agent: { ...sampleInfo().agent, id: "agent_2" } }));
  });
  await flush();
  assert.equal(checkIcons(), 0, "旧会话晚到结果不串新会话成功");
  assert.equal(refreshIcons(), 1, "旧会话晚到后保持新会话刷新图标");
  await act(async () => {
    pending[beforeSwitch].resolve(sampleInfo({ agent: { ...sampleInfo().agent, id: "agent_3" } }));
  });
  await flush();
  await act(async () => { t.mock.timers.tick(1000); });
  await flush();
  assert.equal(checkIcons(), 0, "新会话初读完成不显示 Check");
  assert.equal(scheduledTimers.size, 0, "切换与晚到后无残留定时器");

  await act(async () => { refreshButton().props.onPress(); });
  assert.equal(pending.length, beforeSwitch + 2, "旋转中关闭前发起读取");
  await act(async () => { t.mock.timers.tick(100); });
  await act(async () => { byTestID(renderer.root, "modal-header-close").props.onPress(); });
  await flush();
  assert.equal(scheduledTimers.size, 0, "旋转中关闭清理最短旋转定时器");
  await act(async () => {
    pending[beforeSwitch + 1].resolve(sampleInfo({ agent: { ...sampleInfo().agent, id: "agent_3" } }));
  });
  await flush();
  await act(async () => { await pill().props.onPress(); });
  await flush();
  assert.equal(pending.length, beforeSwitch + 3, "旋转中关闭后重开重新读取");
  assert.equal(checkIcons(), 0, "旧旋转结果不串成重开成功");
  assert.equal(refreshIcons(), 1, "重开保持刷新图标");
  await act(async () => {
    pending[beforeSwitch + 2].resolve(sampleInfo({ agent: { ...sampleInfo().agent, id: "agent_3" } }));
  });
  await flush();
  assert.equal(scheduledTimers.size, 0, "关闭重开初读后无残留定时器");

  // 手动刷新失败后的最短旋转定时器仍在途时，通过正文重试；旧定时器不得提前解锁头部刷新。
  const retryPendingIndex = pending.length;
  await act(async () => { refreshButton().props.onPress(); });
  assert.equal(pending.length, retryPendingIndex + 1, "失败前发起手动刷新");
  await act(async () => { t.mock.timers.tick(50); });
  await act(async () => { pending[retryPendingIndex].reject(new Error("offline")); });
  await flush();
  assert.equal(scheduledTimers.size, 1, "失败后最短旋转定时器仍在途");
  const bodyRetry = renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "重试读取会话信息")[0];
  assert.ok(bodyRetry, "失败正文可重试");
  await act(async () => { bodyRetry.props.onPress(); });
  assert.equal(pending.length, retryPendingIndex + 2, "正文重试发起一次读取");
  await act(async () => { t.mock.timers.tick(400); });
  assert.equal(refreshButton().props.disabled, true, "正文重试期间头部保持禁用，旧定时器不得提前解锁");
  await act(async () => { refreshButton().props.onPress(); });
  assert.equal(pending.length, retryPendingIndex + 2, "正文重试期间点击头部不产生额外读取");
  await act(async () => {
    pending[retryPendingIndex + 1].resolve(sampleInfo({ agent: { ...sampleInfo().agent, id: "agent_3" } }));
  });
  await flush();
  assert.equal(refreshButton().props.disabled, false, "正文重试完成后解锁");
  assert.equal(checkIcons(), 0, "正文重试成功不冒充手动刷新成功反馈");
  assert.equal(scheduledTimers.size, 0, "正文重试完成后无残留定时器");

  // 合法响应内 agent 读取失败时，手动刷新不得打勾报成功。
  await act(async () => { refreshButton().props.onPress(); });
  assert.equal(pending.length, retryPendingIndex + 3, "agent 读取失败前发起手动刷新");
  await act(async () => { t.mock.timers.tick(400); });
  await act(async () => {
    pending[retryPendingIndex + 2].resolve(sampleInfo({
      agent: { ...sampleInfo().agent, id: "agent_3", ok: false, error: "agent_read_failed", createdAt: null, contextUsage: null },
    }));
  });
  await flush();
  const failedAgentText = textOf(renderer.root);
  assert.ok(failedAgentText.includes("会话基础：无法读取当前会话"), "正文显示会话读取失败标题");
  assert.equal(checkIcons(), 0, "合法 agent_read_failed 不显示成功 Check");
  assert.equal(refreshIcons(), 1, "合法 agent_read_failed 还原刷新图标");
  assert.equal(refreshButton().props.disabled, false, "合法 agent_read_failed 后可重试");
  assert.equal(scheduledTimers.size, 0, "合法 agent_read_failed 不进入成功短显定时器");
});

test("原生独立标签页从 params.agentId 读取会话、无关闭按钮，revision 变化会重新读取", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  let calls = 0;
  const { renderer, act } = await mountPanel(module.SessionInfoNativePanel, {
    ...DEFAULT_PROPS, params: { agentId: "agent_1" }, revision: 1,
    tab: { id: "tab_1", state: undefined, setState() {}, setModified() {}, setTitle() {} },
  }, async (input) => {
    calls += 1;
    assert.deepEqual(input, { agentId: "agent_1" });
    return sampleInfo();
  });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(calls, 1);
  const text = textOf(renderer.root);
  assert.equal(text.includes("当前会话信息"), false, "桌面原生标签页移除重复页内标题");
  assert.equal(text.includes("概览"), false, "桌面原生标签页不新增概览标题行");
  assert.equal(renderer.root.findAll((node) => node.type === "View" && node.props.testID === "session-header").length, 0);
  assert.equal(renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "刷新会话信息").length, 1, "刷新整合进概览字段区，仍可刷新");
  assert.ok(renderer.root.findAll((node) => node.type === "View" && node.props.testID === "card-overview").length === 1);
  assert.equal(renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "关闭会话信息").length, 0, "原生标签页不显示 popover 关闭按钮");
  await act(async () => {
    const React = await import("react");
    renderer.update(React.createElement(module.SessionInfoNativePanel, {
      ...DEFAULT_PROPS, params: { agentId: "agent_1" }, revision: 2,
      tab: { id: "tab_1", state: undefined, setState() {}, setModified() {}, setTitle() {} },
    }));
  });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(calls, 2, "宿主 reveal 递增 revision 时重新读取");
});

test("Prism 首屏：横向概览、蓝青上下文条、双列技能、双配置卡；无模型与重复徽标", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const info = {
    ...base,
    mcp: {
      ...base.mcp,
      declared: {
        ...base.mcp.declared,
        servers: [
          { id: "onlyboxes", name: "mcp_env_onlyboxes", enabled: true, transport: "http",
            hasAuth: false, providers: ["codex-cchp"], url: null },
          { id: "exa", name: "mcp_env_exa", enabled: false, transport: "http",
            hasAuth: false, providers: ["codex-cchp"], url: null },
          { id: "claude-only", name: "mcp_env_claude_only", enabled: true, transport: "http",
            hasAuth: false, providers: ["claude-cchp"], url: null },
        ],
      },
    },
    daemon: {
      ...base.daemon,
      tools: { enabled: true, groups: { orchestration: true, schedules: false, browser: true } },
      providerToolPolicy: { ...base.daemon.providerToolPolicy, disabledTools: [] },
      openingCapabilities: { ...base.daemon.openingCapabilities, disabledTools: [] },
    },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoNativePanel, { ...DEFAULT_PROPS, params: { agentId: "agent_1" } }, async () => info, 960);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const text = textOf(renderer.root);
  for (const expected of [
    "任务执行", "运行中", "/tmp/work",
    localStamp("2026-12-27T10:30:00.000Z"), "上下文", "12,000 / 128,000 Token", "9%",
    "默认提示词", "已关闭",
    "技能", "luca-core", "MCP", "1/2 已启用", "OnlyBoxes", "已启用", "Exa", "已停用",
    "原生工具", "2/3 已启用", "会话派发", "定时任务与心跳", "浏览器",
  ]) {
    assert.ok(text.includes(expected), "缺少：" + expected + "\n" + text);
  }
  for (const hidden of [
    "当前会话信息", "概览", "展开高级详情", "诊断与细节", "模型", "思考档", "deepseek-flash", "high",
    "服务商", "提供方", "sha256", "cchp-implement", "claude-only", "claude-cchp",
    "目录声明", "已发现", "编排", "变更请求", "旧版本", "已启用徽标", "配置",
  ]) {
    assert.equal(text.includes(hidden), false, "首屏不应出现：" + hidden + "\n" + text);
  }
  assert.ok(!text.includes("已匹配"), "正常角色只显示名称");
  const summary = cardOf(renderer.root, "card-overview");
  assert.equal(summary.findAll((node) => node.type === "View" && node.props.testID === "session-info-content").length, 0);
  const fields = renderer.root.findAll((node) => node.type === "View" && node.props.testID === "overview-fields")[0];
  assert.equal(fields.props.style.flexDirection, "row", "宽屏概览横向排列");
  assert.equal(fields.findAll((node) => node.type === "Icon").length >= 4, true, "概览字段带线性图标");
  const progress = byTestID(renderer.root, "context-progress");
  assert.equal(progress.props.style.height, 10);
  const progressFill = byTestID(renderer.root, "context-progress-fill");
  assert.equal(progressFill.props.style.width, "9%", "进度比例按实际占用");
  assert.equal(progressFill.props.style.backgroundColor, "#3587ff", "Web 渐变保留基础底色");
  assert.equal(progressFill.props.style.backgroundImage, "linear-gradient(90deg, #3587ff, #50dcd9)", "Web 使用连续蓝青线性渐变");
  assert.equal(progressFill.props.style.borderRadius, 999);
  assert.equal(renderer.root.findAll((node) => String(node.props.testID ?? "").startsWith("context-progress-step-")).length, 0, "Web 不再渲染分段节点");
  const percent = byTestID(renderer.root, "context-percent");
  assert.equal(textOf(percent), "9%");
  assert.equal(percent.props.style.fontSize, 30, "用量百分比 30");
  const cardTitle = renderer.root.findAll((node) => node.type === "Text" && node.props.children === "技能")[0];
  assert.equal(cardTitle.props.style.fontSize, 18, "卡片标题 18");
  assert.equal(textOf(byTestID(renderer.root, "card-skills-count")), "1", "技能数量徽标展示真实数量");
  const bodyValue = renderer.root.findAll((node) => node.type === "Text" && node.props.children === "任务执行")[0];
  assert.equal(bodyValue.props.style.fontSize, 16, "正文 16");
  const contextTokens = byTestID(renderer.root, "context-tokens");
  assert.equal(contextTokens.props.style.fontSize, 14, "辅助标签 14");
  assert.equal(summary.props.style.padding, 18, "宽屏概览内边距收紧到 18");
  assert.equal(summary.props.style.gap, 12, "概览字段间距收紧到 12");
  assert.equal(renderer.root.findAll((node) => node.props.testID === "session-header").length, 0, "桌面无页内重复标题栏");
  assert.equal(renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "刷新会话信息").length, 1, "刷新按钮只出现一次");
  const overviewRefresh = fields.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "刷新会话信息");
  assert.equal(overviewRefresh.length, 1, "刷新融入概览字段区，不额外占行");
  assert.equal(summary.findAll((node) => node.type === "Text" && node.props.children === "概览").length, 0, "正常路径不再渲染概览标题");
  const grid = cardOf(renderer.root, "card-grid");
  assert.equal(grid.props.style.flexDirection, "row", "宽屏技能与右侧配置并排");
  const skills = cardOf(renderer.root, "card-skills");
  assert.equal(skills.props.style.flexGrow, 3);
  const config = cardOf(renderer.root, "config-column");
  assert.equal(config.props.style.flexGrow, 2);
  assert.deepEqual(
    config.findAll((node) => node.type === "View" && (node.props.testID === "card-mcp" || node.props.testID === "card-tools"))
      .map((node) => node.props.testID),
    ["card-mcp", "card-tools"],
    "右侧两张配置卡顺序叠放",
  );
  const mcpRow = rowOf(renderer.root, "mcp-row-", 0);
  assert.ok(rowHasIcon(mcpRow, "Box"), "OnlyBoxes 使用服务差异图标");
  assert.equal(rowStatusColor(mcpRow, "已启用"), DARK.colors.statusSuccess);
  assert.equal(mcpRow.props.style.paddingVertical, 8, "配置行纵向内边距收紧到 8");
  const mcpStatusText = mcpRow.findAll((node) => node.type === "Text" && node.props.children === "已启用")[0];
  assert.equal(mcpStatusText.props.style.fontSize, 14, "状态徽标 14");
  const mcpName = mcpRow.findAll((node) => node.type === "Text")[0];
  assert.equal(mcpName.props.style.fontSize, 16, "MCP 名称 16");
  assert.equal(mcpName.props.style.fontWeight, "500", "MCP 名称降低一级字重");
  assert.equal(skills.props.style.padding, 16, "卡片内边距收紧到 16");
  const disabledRow = rowOf(renderer.root, "mcp-row-", 1);
  assert.ok(rowHasIcon(disabledRow, "Search"), "Exa 使用检索图标");
  assert.equal(rowStatusColor(disabledRow, "已停用"), DARK.colors.foregroundMuted, "正常停用不标黄");
  const toolRow = rowOf(renderer.root, "tool-row-", 0);
  assert.equal(rowStatus(toolRow), "已启用");
  assert.equal(rowStatusColor(toolRow, "已启用"), DARK.colors.statusSuccess);
  for (const node of renderer.root.findAll((item) => item.type === "Text")) {
    assert.ok(node.props.style?.color, "Text 缺少颜色");
  }
  const scroll = renderer.root.findAll((node) => node.type === "ScrollView");
  assert.equal(scroll.length, 1);
  assert.equal(scroll[0].props.style.backgroundColor, DARK.colors.surface0);
  assert.equal(scroll[0].props.contentContainerStyle.padding, 16, "非 compact 固定 16 内边距，避免跨阈值布局倒退");
  assert.equal(scroll[0].props.contentContainerStyle.gap, undefined, "间距由内容容器维护");
  const content = cardOf(renderer.root, "session-info-content");
  assert.equal(content.props.style.maxWidth, 1254);
  assert.equal(content.props.style.gap, 20);
});

test("390 宽单列：概览纵向、技能单列、配置卡纵向、手机字号与 18DP 内边距", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const info = {
    ...sampleInfo(),
    skills: {
      ...sampleInfo().skills,
      live: {
        ...sampleInfo().skills.live,
        total: 4,
        skills: [{ name: "luca-core", description: "" }, { name: "paseo-plugin", description: "" },
          { name: "paseo-help", description: "" }, { name: "luca-work", description: "" }],
      },
    },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => info, 390);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const fields = renderer.root.findAll((node) => node.type === "View" && node.props.testID === "overview-fields")[0];
  assert.equal(fields.props.style.flexDirection, "column", "手机概览改为单列");
  const grid = cardOf(renderer.root, "card-grid");
  assert.equal(grid.props.style.flexDirection, "column", "手机技能与配置单列");
  const skills = cardOf(renderer.root, "card-skills");
  assert.equal(skills.find((node) => node.type === "View" && node.props.testID === "skills-grid").findAll(
    (node) => node.type === "View" && node.props.testID?.startsWith("skills-column-")
  ).length, 1, "390 宽技能单列");
  const percent = byTestID(renderer.root, "context-percent");
  assert.equal(percent.props.style.fontSize, 30, "手机百分比 30");
  const header = byTestID(renderer.root, "session-header");
  const title = header.findAll((node) => node.type === "Text" && node.props.children === "当前会话信息")[0];
  assert.equal(title.props.style.fontSize, 20, "非紧凑面板（原 popover）页内标题 20");
  assert.equal(header.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "刷新会话信息").length, 1, "非紧凑面板（原 popover）标题右侧保留刷新");
  assert.equal(renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "刷新会话信息").length, 1, "非紧凑面板（原 popover）概览不重复刷新按钮");
  assert.equal(cardOf(renderer.root, "card-overview").findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "刷新会话信息").length, 0, "非紧凑面板（原 popover）刷新只在标题栏");
  const roleLabel = renderer.root.findAll((node) => node.type === "Text" && node.props.children === "角色")[0];
  assert.equal(roleLabel.props.style.fontSize, 14, "辅助标签 14");
  const bodyText = renderer.root.findAll((node) => node.type === "Text" && node.props.children === "运行中")[0];
  assert.equal(bodyText.props.style.fontSize, 16, "概览状态值随正文 16");
  assert.equal(renderer.root.findAll((node) => node.props.testID === "role-match").length, 0);
  const skillName = renderer.root.findAll((node) => node.type === "Text" && node.props.children === "luca-core")[0];
  assert.equal(skillName.props.style.fontSize, 16, "移动技能名称 16");
  const scroll = renderer.root.findAll((node) => node.type === "ScrollView")[0];
  assert.equal(scroll.props.contentContainerStyle.padding, 16, "手机常规内边距 16");
  const compact = await mountPanel(module.SessionInfoPanel, {
    ...DEFAULT_PROPS, layout: { compact: true, platform: "ios" },
  }, async () => info, 390);
  await compact.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(compact.renderer.root.findAll((node) => node.type === "ScrollView")[0].props.contentContainerStyle.padding, 12);
});

test("744/756 非 compact 布局：外层内边距按稳定窗口宽度取值，onLayout 反馈不循环", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  for (const windowWidth of [744, 756]) {
    const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => sampleInfo(), windowWidth);
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    const content = cardOf(renderer.root, "session-info-content");
    assert.equal(typeof content.props.onLayout, "function");
    const scroll = () => renderer.root.findAll((node) => node.type === "ScrollView")[0];
    assert.equal(scroll().props.contentContainerStyle.padding, 16, String(windowWidth) + " 窄桌面内边距 16");
    for (const measured of [724, 700, 724, 700]) {
      await act(async () => {
        content.props.onLayout({ nativeEvent: { layout: { width: measured, height: 500 } } });
        await new Promise((resolve) => setImmediate(resolve));
      });
      assert.equal(scroll().props.contentContainerStyle.padding, 16, String(windowWidth) + " 实测宽度 " + measured + " 不得反向改变内边距");
    }
    const fields = renderer.root.findAll((node) => node.type === "View" && node.props.testID === "overview-fields")[0];
    assert.equal(fields.props.style.flexDirection, "column", "中等宽度概览改为两列/纵向稳定布局");
    const grid = cardOf(renderer.root, "card-grid");
    assert.equal(grid.props.style.flexDirection, "column", "中等宽度技能与配置纵向排列");
  }
});

test("930–960 非 compact 宽度递增：内边距固定 16，内容宽度与布局不降级", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  let previousContent = 0;
  let wideGridSeen = false;
  let wideOverviewSeen = false;
  for (let windowWidth = 930; windowWidth <= 960; windowWidth += 1) {
    const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => sampleInfo(), windowWidth);
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    const scroll = renderer.root.findAll((node) => node.type === "ScrollView")[0];
    assert.equal(scroll.props.contentContainerStyle.padding, 16, String(windowWidth) + " 非 compact 内边距固定 16");
    const content = cardOf(renderer.root, "session-info-content");
    const measured = windowWidth - 32;
    await act(async () => {
      content.props.onLayout({ nativeEvent: { layout: { width: measured, height: 500 } } });
      await new Promise((resolve) => setImmediate(resolve));
    });
    const gridDirection = cardOf(renderer.root, "card-grid").props.style.flexDirection;
    const overviewDirection = renderer.root.findAll((node) => node.type === "View" && node.props.testID === "overview-fields")[0].props.style.flexDirection;
    assert.ok(measured > previousContent, String(windowWidth) + " 内容宽度递增");
    if (wideGridSeen) assert.equal(gridDirection, "row", String(windowWidth) + " 加宽不得由双栏退回单栏");
    if (wideOverviewSeen) assert.equal(overviewDirection, "row", String(windowWidth) + " 加宽不得由横向概览退回纵向");
    if (gridDirection === "row") wideGridSeen = true;
    if (overviewDirection === "row") wideOverviewSeen = true;
    previousContent = measured;
  }
  assert.equal(wideGridSeen, true, "930–960 内至少达到双栏");
  assert.equal(wideOverviewSeen, true, "930–960 内至少达到横向概览");
});

test("非 Web 进度条使用基础底色与少量插值覆盖，不露底色暗缝", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, {
    ...DEFAULT_PROPS, layout: { compact: false, platform: "ios" },
  }, async () => sampleInfo(), 960);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const fill = byTestID(renderer.root, "context-progress-fill");
  assert.equal(fill.props.style.width, "9%");
  assert.equal(fill.props.style.backgroundColor, "#3587ff", "连续底色覆盖起点");
  assert.equal(fill.props.style.backgroundImage, undefined, "非 Web 不依赖 CSS backgroundImage");
  const steps = renderer.root.findAll((node) => node.type === "View" && String(node.props.testID ?? "").startsWith("context-progress-step-"));
  assert.equal(steps.length, 4, "少量插值覆盖控制节点数");
  const colors = steps.map((node) => node.props.style.backgroundColor);
  assert.equal(new Set(colors).size, 4, "插值颜色连续变化");
  assert.equal(steps[0].props.style.position, "absolute");
  assert.equal(steps[0].props.style.left, "0%");
  assert.equal(steps[0].props.style.width, "25%");
  assert.equal(steps[3].props.style.left, "75%");
  assert.equal(steps[3].props.style.backgroundColor, "rgb(80, 220, 217)", "末端到达青色");
});

test("上下文占用缺失时省略；创建时间缺失显示未提供；不展示模型与思考档", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const info = {
    ...base,
    agent: { ...base.agent, createdAt: null, contextUsage: null, model: null, thinkingOptionId: null, provider: null },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => info, 960);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const text = textOf(renderer.root);
  assert.ok(text.includes("创建时间\n未提供"));
  assert.equal(text.includes("上下文"), false, "无可靠占用时省略而非显示 0");
  assert.equal(text.includes("模型"), false);
  assert.equal(renderer.root.findAll((node) => node.props.testID === "context-progress").length, 0);

  const nativeMount = await mountPanel(module.SessionInfoNativePanel, {
    ...DEFAULT_PROPS, params: { agentId: "agent_1" },
  }, async () => info, 960);
  await nativeMount.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const nativeRefresh = nativeMount.renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "刷新会话信息");
  assert.equal(nativeRefresh.length, 1, "无上下文占用时桌面刷新仍可见");
  assert.equal(cardOf(nativeMount.renderer.root, "card-overview").findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "刷新会话信息").length, 1, "刷新位于概览字段区");
  assert.equal(textOf(nativeMount.renderer.root).includes("概览"), false, "无上下文占用时不新增标题行");
});

test("角色严格黄红：trimmed 绿、older 黄、mismatch 红，异常提示只在概览保留一次", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const variants = [
    { match: "trimmed", sourceForm: "wrapped", color: DARK.colors.statusSuccess, label: "已匹配", alert: false },
    { match: "older", sourceForm: "wrapped", color: DARK.colors.statusWarning, label: "会话版本较旧", alert: false },
    { match: "mismatch", sourceForm: "wrapped", color: DARK.colors.statusDanger, label: "不一致", alert: false },
  ];
  for (const variant of variants) {
    const info = {
      ...base,
      prompt: {
        ...base.prompt,
        roleMatch: variant.match,
        sourceForm: variant.sourceForm,
        note: "保存的角色提示词与当前部署不一致。",
        profile: { ...base.prompt.profile, match: variant.match === "trimmed" ? "exact" : variant.match },
      },
    };
    const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => info, 960);
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    const text = textOf(renderer.root);
    if (variant.match === "trimmed") assert.ok(!text.includes(variant.label));
    else assert.equal(rowStatusColor(cardOf(renderer.root, "role-match"), variant.label), variant.color);
    assert.equal(text.includes("需要留意"), variant.alert, variant.label + " 告警重复");
    if (variant.match === "mismatch") {
      assert.ok(text.includes("角色提示词与当前部署不一致。"), "错配短提示保留");
      assert.equal(text.split("角色提示词与当前部署不一致。").length - 1, 1, "错配提示只出现一次");
    }
    if (variant.match === "older") {
      assert.equal(text.includes("旧版本"), false, "旧版本只靠黄色徽标，不再重复解释");
    }
  }
});

test("Profile 不一致与角色异常仍明示，未知角色/失败显示暂未验证", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const mixed = {
    ...base,
    prompt: {
      ...base.prompt,
      roleMatch: "exact",
      profile: { ...base.prompt.profile, match: "mismatch" },
    },
  };
  let { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => mixed, 960);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let text = textOf(renderer.root);
  assert.ok(text.includes("角色配置与当前部署不一致。"));
  assert.equal(text.includes("需要留意"), false);

  const failed = {
    ...base,
    prompt: { ...base.prompt, ok: false, error: "config_read_failed", roleMatch: "unverified",
      profile: null, profilesError: "config_read_failed" },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => failed, 960));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(renderer.root);
  assert.ok(text.includes("暂未验证"));
  assert.equal(text.split("角色提示词暂未验证。").length - 1, 1, "失败短提示只出现一次");
  assert.equal(text.includes("角色配置暂未验证。"), false, "角色整体失败不重复配置告警");
});

test("异常置顶且不折叠；失败不显示确定零，成功空态才显示 0", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const failed = {
    ...base,
    agent: { ...base.agent, ok: false, error: "agent_read_failed", createdAt: null, contextUsage: null },
    prompt: { ...base.prompt, ok: false, error: "config_read_failed", roleMatch: "unverified", roleName: null, profile: null, profilesError: "config_read_failed" },
    skills: {
      declared: { ...base.skills.declared, ok: false, error: "skills_root_unreadable" },
      live: { ...base.skills.live, ok: false, error: "commands_read_failed", total: 0, skills: [] },
    },
    mcp: {
      declared: { ...base.mcp.declared, ok: false, error: "mcp_unavailable" },
      captured: { status: "unverified", servers: [], total: null, truncated: false, note: "未捕获说明" },
    },
    daemon: { ...base.daemon, ok: false, error: "config_read_failed" },
    provider: { ...base.provider, ok: false, error: "providers_read_failed", catalog: null },
    contributions: { ...base.contributions, status: "unverified", capturedAt: null, tools: [], totalTools: 0, mcpServers: [], totalMcpServers: 0, appendSystemPrompt: [], totalPrompt: 0, contextMatches: null },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => failed, 960);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let text = textOf(renderer.root);
  assert.ok(text.includes("需要留意"));
  assert.ok(text.indexOf("需要留意") < text.indexOf("角色"), "异常置顶");
  for (const expected of [
    "会话基础：无法读取当前会话", "基础配置：读取失败", "MCP 服务：配置暂未确认",
    "技能：当前会话命令读取失败", "提供方：信息读取失败",
  ]) assert.ok(text.includes(expected), "缺少异常：" + expected);
  assert.equal(text.split("MCP 服务：配置暂未确认").length - 1, 1, "MCP 失败只告警一次");
  assert.equal(text.includes("技能暂未读取"), false, "技能失败不重复告警");
  assert.equal(text.includes("0"), false, "失败不显示确定零");
  assert.equal(text.includes("未配置 MCP 服务"), false);
  for (const code of ["agent_read_failed", "config_read_failed", "commands_read_failed", "mcp_unavailable"]) {
    assert.equal(text.includes(code), false, "首屏不暴露诊断码：" + code);
  }
  const empty = {
    ...base,
    skills: {
      declared: { ...base.skills.declared, managed: [], imported: [], disabled: [] },
      live: { ...base.skills.live, total: 0, skills: [], commands: [] },
    },
    mcp: {
      declared: { ...base.mcp.declared, servers: [] },
      captured: { status: "captured", servers: [], total: 0, truncated: false, note: "本次未追加" },
    },
    daemon: { ...base.daemon, tools: { enabled: true, groups: {} } },
  };
  const mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => empty, 960);
  await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(mounted.renderer.root);
  assert.equal(textOf(byTestID(mounted.renderer.root, "card-skills-count")), "0", "成功空态显示 0");
  assert.ok(text.includes("暂无技能。"));
  assert.ok(text.includes("未配置 MCP 服务。"));
  assert.ok(text.includes("未声明工具分类。"));
  assert.equal(mounted.renderer.root.findAll((node) => node.props.testID === "card-mcp-badge").length, 0, "空 MCP 不显示统计");
  assert.equal(mounted.renderer.root.findAll((node) => node.props.testID === "card-tools-badge").length, 0, "空工具分类不显示统计");
});

test("MCP 不串 provider、停用项可见、未知 provider 不猜名、长列表换行且配置失败有短提示", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const codex = {
    ...base,
    mcp: {
      ...base.mcp,
      declared: {
        ...base.mcp.declared,
        servers: [
          { id: "onlyboxes", name: "mcp_env_onlyboxes", enabled: true, transport: "http", hasAuth: false, providers: ["codex-cchp"], url: null },
          { id: "exa", name: "mcp_env_exa", enabled: false, transport: "http", hasAuth: false, providers: ["codex-cchp"], url: null },
          { id: "claude-only", name: "mcp_env_claude_only", enabled: true, transport: "http", hasAuth: false, providers: ["claude-cchp"], url: null },
        ],
      },
    },
  };
  let { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => codex, 960);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let text = textOf(renderer.root);
  assert.ok(text.includes("OnlyBoxes"));
  assert.ok(text.includes("Exa"));
  assert.equal(text.includes("claude-only"), false, "不得串入其它 provider 专属服务");
  assert.equal(text.includes("部分停用"), false, "正常停用项不重复徽标或告警");
  const mcpCard = cardOf(renderer.root, "card-mcp");
  assert.equal(rowStatus(rowOf(mcpCard, "mcp-row-", 0)), "已启用");
  assert.equal(rowStatus(rowOf(mcpCard, "mcp-row-", 1)), "已停用");

  const claude = {
    ...codex,
    agent: { ...codex.agent, provider: "claude-cchp" },
    mcp: { ...codex.mcp, captured: { status: "captured", servers: [{ id: "claude-only", name: "mcp_env_claude_only", provider: "claude-cchp", providers: ["claude-cchp"] }], total: 1, truncated: false, note: "" } },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => claude, 960));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(renderer.root);
  assert.ok(text.includes("claude-only"));
  assert.equal(text.includes("OnlyBoxes"), false, "切换 provider 后不得串入旧服务");
  assert.equal(text.includes("Exa"), false);

  const unknown = { ...codex, agent: { ...codex.agent, provider: null } };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => unknown, 960));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(renderer.root);
  assert.ok(text.includes("提供方未确认，暂不列出服务名。"));
  assert.equal(text.includes("OnlyBoxes"), false, "未知提供方不猜服务名");
  assert.equal(renderer.root.findAll((node) => node.props.testID === "card-mcp-badge").length, 0, "未知提供方不显示 MCP 统计");
  assert.ok(textOf(cardOf(renderer.root, "card-mcp")).includes("配置"), "未知提供方保留配置语义");

  const failed = {
    ...codex,
    mcp: {
      declared: { ...codex.mcp.declared, ok: false, error: "settings_read_failed", servers: [] },
      captured: { status: "unverified", servers: [], total: null, truncated: false, note: "" },
    },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => failed, 960));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(renderer.root);
  assert.ok(text.includes("MCP 服务：配置暂未确认"));
  assert.equal(text.split("MCP 服务：配置暂未确认").length - 1, 1, "配置失败只提示一次");
  assert.equal(text.includes("配置暂未确认。"), false, "卡片不重复失败提示");
  assert.equal(text.includes("未配置 MCP 服务"), false);
  assert.equal(text.includes("settings_read_failed"), false);
});

test("MCP 截断与未捕获以短提示可见，不误称已加载", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const truncated = {
    ...base,
    mcp: {
      ...base.mcp,
      captured: { status: "captured", servers: base.mcp.captured.servers, total: 33, truncated: true, note: "" },
    },
  };
  let { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => truncated, 960);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.ok(textOf(renderer.root).includes("本次会话注入清单已截断。"));
  assert.equal(renderer.root.findAll((node) => node.props.testID === "card-mcp-badge").length, 0, "截断时不显示确定统计");
  const uncaptured = {
    ...base,
    mcp: { ...base.mcp, captured: { status: "unverified", servers: [], total: null, truncated: false, note: "" } },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => uncaptured, 960));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.ok(textOf(renderer.root).includes("本次会话注入尚未确认。"));
  assert.equal(renderer.root.findAll((node) => node.props.testID === "card-mcp-badge").length, 0, "未捕获时不显示确定统计");
});

test("原生工具日常分类：等宽状态框；总开关/策略/打开限制时灰显并说明", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const mount = async (daemon) => {
    const info = { ...base, daemon: { ...base.daemon, ...daemon } };
    const mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => info, 960);
    await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    return mounted.renderer.root;
  };
  const statusColor = (root, index, label) => rowStatusColor(rowOf(cardOf(root, "card-tools"), "tool-row-", index), label);

  const normal = await mount({
    tools: { enabled: true, groups: { orchestration: true, schedules: false, changeRequests: true, browser: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: false, enabled: null, disabledTools: null, note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, tools: true, disabledTools: [] },
  });
  let text = textOf(normal);
  assert.ok(text.includes("原生工具"));
  for (const [index, label] of [[0, "会话派发"], [1, "定时任务与心跳"], [2, "PR 跟踪"], [3, "浏览器"]]) {
    const row = rowOf(cardOf(normal, "card-tools"), "tool-row-", index);
    assert.ok(rowTexts(row).includes(label), "缺少工具分类：" + label);
  }
  assert.equal(rowStatus(rowOf(cardOf(normal, "card-tools"), "tool-row-", 0)), "已启用");
  assert.equal(rowStatus(rowOf(cardOf(normal, "card-tools"), "tool-row-", 1)), "已停用");
  assert.equal(textOf(byTestID(normal, "card-tools-badge")), "3/4 已启用", "正常状态统计与逐行一致");
  assert.equal(statusColor(normal, 0, "已启用"), DARK.colors.statusSuccess);
  assert.equal(statusColor(normal, 1, "已停用"), DARK.colors.foregroundMuted);
  assert.equal(text.includes("配置总开关"), false);
  assert.equal(text.includes("以上为配置启停"), false);
  for (const row of cardOf(normal, "card-tools").findAll((node) => node.type === "View" && node.props.testID?.startsWith("tool-row-"))) {
    assert.equal(row.findAll((node) => node.type === "Text" && node.props.children === "已启用").length <= 1, true);
  }

  const globalOff = await mount({
    tools: { enabled: false, groups: { orchestration: true, schedules: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: false, enabled: null, disabledTools: null, note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, tools: true, disabledTools: [] },
  });
  text = textOf(globalOff);
  assert.ok(text.includes("受配置总开关限制，以下分类未启用。"));
  assert.equal(globalOff.findAll((node) => node.props.testID === "card-tools-badge").length, 0, "总开关关闭不虚报统计");
  assert.equal(rowStatus(rowOf(cardOf(globalOff, "card-tools"), "tool-row-", 0)), "已停用");
  assert.equal(rowStatus(rowOf(cardOf(globalOff, "card-tools"), "tool-row-", 1)), "已停用");
  assert.equal(statusColor(globalOff, 0, "已停用"), DARK.colors.foregroundMuted);

  const policyOff = await mount({
    tools: { enabled: true, groups: { orchestration: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: true, enabled: false, disabledTools: ["shell"], note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, tools: true, disabledTools: [] },
  });
  text = textOf(policyOff);
  assert.ok(text.includes("受提供方策略限制，以下分类未启用。"));
  assert.equal(policyOff.findAll((node) => node.props.testID === "card-tools-badge").length, 0, "提供方策略关闭不虚报统计");
  assert.equal(rowStatus(rowOf(cardOf(policyOff, "card-tools"), "tool-row-", 0)), "已停用");
  assert.equal(statusColor(policyOff, 0, "已停用"), DARK.colors.foregroundMuted);

  const bothOff = await mount({
    tools: { enabled: false, groups: { orchestration: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: true, enabled: false, disabledTools: ["shell"], note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, tools: true, disabledTools: [] },
  });
  assert.ok(textOf(bothOff).includes("受总开关和提供方策略限制，以下分类未启用。"));
  assert.equal(bothOff.findAll((node) => node.props.testID === "card-tools-badge").length, 0, "双重限制不虚报统计");

  const openingOff = await mount({
    tools: { enabled: true, groups: { orchestration: true, browser: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: true, enabled: true, disabledTools: [], note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, tools: false, disabledTools: [] },
  });
  const openingCard = cardOf(openingOff, "card-tools");
  text = textOf(openingCard);
  assert.ok(text.includes("当前打开不支持工具，以下分类未生效。"));
  assert.equal(rowStatus(rowOf(openingCard, "tool-row-", 0)), "已停用");
  assert.equal(rowStatus(rowOf(openingCard, "tool-row-", 1)), "已停用");
  assert.equal(text.includes("已启用"), false, "打开明确不支持时不得称启用");
  assert.equal(openingOff.findAll((node) => node.props.testID === "card-tools-badge").length, 0, "打开不支持不虚报统计");
  assert.equal(statusColor(openingOff, 1, "已停用"), DARK.colors.foregroundMuted);

  const partial = await mount({
    tools: { enabled: true, groups: { orchestration: true, browser: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: true, enabled: true, disabledTools: ["shell"], note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, tools: true, disabledTools: ["tool_x"] },
  });
  assert.ok(textOf(partial).includes("已停用工具：shell、tool_x。"));
  assert.equal(partial.findAll((node) => node.props.testID === "card-tools-badge").length, 0, "部分停用时统计隐藏，保留配置语义");
  assert.ok(textOf(cardOf(partial, "card-tools")).includes("配置"), "部分停用保留配置语义");

  const unknownTools = await mount({
    tools: { enabled: null, groups: { orchestration: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: false, enabled: null, disabledTools: null, note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, status: "unverified", tools: null, disabledTools: null },
  });
  const unknownCard = cardOf(unknownTools, "card-tools");
  text = textOf(unknownCard);
  assert.ok(text.includes("当前会话的工具能力尚未确认。"));
  assert.equal(unknownTools.findAll((node) => node.props.testID === "card-tools-badge").length, 0, "未知工具能力不虚报统计");
  assert.equal(rowStatus(rowOf(unknownCard, "tool-row-", 0)), "未确认");
  assert.equal(rowStatusColor(rowOf(unknownCard, "tool-row-", 0), "未确认"), DARK.colors.foregroundMuted);
});

test("技能标题带数量、只列实时技能；双列方底序号与 390 单列不裁切", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const many = {
    ...base,
    skills: {
      declared: {
        ...base.skills.declared, ok: true, configured: true, enabled: true,
        managed: [{ name: "declared-skill", description: "", enabled: true }],
        imported: [{ name: "imported-skill", description: "", enabled: false }],
      },
      live: {
        ...base.skills.live,
        total: 3,
        skills: [{ name: "luca-core", description: "" }, { name: "paseo-plugin", description: "" }, { name: "very-long-skill-name-for-wrap-check", description: "" }],
      },
    },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => many, 960);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const text = textOf(renderer.root);
  for (const name of ["luca-core", "paseo-plugin", "very-long-skill-name-for-wrap-check"]) {
    assert.ok(text.includes(name), "默认应展示技能名：" + name);
  }
  const skillsCard = cardOf(renderer.root, "card-skills");
  assert.ok(textOf(skillsCard).includes("3"), "标题带数量");
  assert.equal(text.includes("已发现"), false);
  assert.equal(text.includes("目录声明"), false);
  assert.equal(text.includes("declared-skill"), false, "只列实时技能");
  const columns = skillsCard.findAll((node) => node.type === "View" && node.props.testID?.startsWith("skills-column-"));
  assert.equal(columns.length, 2, "宽屏双列");
  const firstRow = rowOf(skillsCard, "skill-row-", 1);
  assert.deepEqual(rowTexts(firstRow), ["01", "luca-core"], "方底序号 01 与技能名");
  const numberBox = firstRow.findAll((node) => node.type === "View" && node.props.style?.width === 26)[0];
  assert.ok(numberBox, "方底序号框");
  assert.equal(numberBox.props.style.width, 26);
  assert.equal(numberBox.props.style.height, 26);
  assert.equal(numberBox.props.style.borderRadius, 6);
  assert.equal(rowOf(skillsCard, "skill-row-", 3).findAll((node) => node.type === "Text")[0].props.children, "03");

  const { renderer: narrow, act: actNarrow } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => many, 390);
  await actNarrow(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const narrowCard = cardOf(narrow.root, "card-skills");
  assert.equal(narrowCard.findAll((node) => node.type === "View" && node.props.testID?.startsWith("skills-column-")).length, 1, "390 宽单列");
  for (const row of narrowCard.findAll((node) => node.type === "View" && node.props.testID?.startsWith("skill-row-"))) {
    assert.equal(row.props.style.minHeight, 36, "技能最小行高 36");
    assert.equal(row.props.style.minWidth, 0);
  }
});

test("创建时间按设备本地年月日时分显示，跨时区稳定", async (t) => {
  const previous = process.env.TZ;
  const readCreated = async (tz) => {
    process.env.TZ = tz;
    const { module } = await loadModule(t, "client/session-info.tsx");
    const mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => sampleInfo(), 960);
    await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    const text = textOf(mounted.renderer.root);
    const lines = text.split("\n");
    const index = lines.findIndex((value) => value === localStamp("2026-12-27T10:30:00.000Z"));
    assert.ok(index >= 0, "缺少本地时间：" + localStamp("2026-12-27T10:30:00.000Z") + "\n" + text);
    return lines[index];
  };
  try {
    assert.equal(await readCreated("Asia/Shanghai"), "2026-12-27 18:30");
    assert.equal(await readCreated("UTC"), "2026-12-27 10:30");
    assert.equal(await readCreated("America/New_York"), "2026-12-27 05:30");
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test("17 个技能长列表：宽屏双列 9/8 且卡片可缩、窄屏单列，长行不裁切", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const names = Array.from({ length: 17 }, (_, index) => "skill-" + String(index + 1) + (index === 0 ? "-very-long-name-for-narrow-width-check" : ""));
  const many = {
    ...base,
    skills: {
      ...base.skills,
      live: { ...base.skills.live, total: 17, skills: names.map((name) => ({ name, description: "" })) },
    },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => many, 960);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const text = textOf(renderer.root);
  for (const name of names) assert.ok(text.includes(name), "缺少技能：" + name);
  const skillsCard = cardOf(renderer.root, "card-skills");
  assert.equal(rowOf(skillsCard, "skill-row-", 9).findAll((node) => node.type === "Text")[1].props.children, names[8]);
  assert.equal(rowOf(skillsCard, "skill-row-", 10).findAll((node) => node.type === "Text")[1].props.children, names[9]);
  const skillsBox = skillsCard.props.style;
  assert.equal(skillsBox.flexGrow, 3);
  assert.equal(skillsBox.flexShrink, 1);
  assert.equal(skillsBox.minWidth, 0);

  const { renderer: narrow, act: actNarrow } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => many, 390);
  await actNarrow(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const narrowCard = cardOf(narrow.root, "card-skills");
  assert.equal(narrowCard.findAll((node) => node.type === "View" && node.props.testID?.startsWith("skills-column-")).length, 1);
  assert.equal(rowOf(narrowCard, "skill-row-", 17).findAll((node) => node.type === "Text")[0].props.children, "17");
});

test("并发刷新旧 RPC 晚到不得覆盖新结果或错误；RPC 失败短提示并可重试", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const pending = [];
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, (input) => new Promise((resolve, reject) => {
    pending.push({ input, resolve, reject });
  }));
  const refresh = renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "刷新会话信息")[0];
  await act(async () => { await refresh.props.onPress(); });
  await act(async () => { await refresh.props.onPress(); });
  assert.equal(pending.length, 3);
  const newer = { ...sampleInfo(), agent: { ...sampleInfo().agent, cwd: "/tmp/newest" } };
  await act(async () => { pending[2].resolve(newer); });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.ok(textOf(renderer.root).includes("/tmp/newest"));
  await act(async () => { pending[1].resolve({ ...sampleInfo(), agent: { ...sampleInfo().agent, cwd: "/tmp/older" } }); });
  await act(async () => { pending[0].reject(new Error("stale failure")); });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const text = textOf(renderer.root);
  assert.ok(text.includes("/tmp/newest"));
  assert.equal(text.includes("/tmp/older"), false);
  assert.equal(text.includes("暂时无法读取当前会话信息"), false);

  let calls = 0;
  const retryMount = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => {
    calls += 1;
    if (calls === 1) throw new Error("daemon offline");
    return sampleInfo();
  });
  await retryMount.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let errText = textOf(retryMount.renderer.root);
  assert.ok(errText.includes("暂时无法读取当前会话信息，可稍后重试。"));
  assert.equal(errText.includes("session_info_rpc_failed"), false);
  const retry = retryMount.renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "重试读取会话信息");
  assert.equal(retry.length, 1);
  await retryMount.act(async () => { await retry[0].props.onPress(); });
  await retryMount.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(calls, 2);
  errText = textOf(retryMount.renderer.root);
  assert.equal(errText.includes("概览"), false, "错误恢复后也不新增概览标题行");
  assert.ok(errText.includes("任务执行"));
});

test("加载态与桌面错误态可操作：刷新/重试可见，不新增概览标题行", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  let resolveFirst;
  const loadingMount = await mountPanel(module.SessionInfoNativePanel, {
    ...DEFAULT_PROPS, params: { agentId: "agent_1" },
  }, () => new Promise((resolve) => { resolveFirst = resolve; }), 960);
  const loadingText = textOf(loadingMount.renderer.root);
  assert.ok(loadingText.includes("正在读取当前会话信息…"));
  assert.equal(loadingText.includes("概览"), false, "加载态不新增概览标题行");
  assert.equal(loadingMount.renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "刷新会话信息").length, 1, "加载态仍可找到刷新按钮");
  await loadingMount.act(async () => { resolveFirst(sampleInfo()); });
  await loadingMount.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.ok(textOf(loadingMount.renderer.root).includes("任务执行"));

  const errorMount = await mountPanel(module.SessionInfoNativePanel, {
    ...DEFAULT_PROPS, params: { agentId: "agent_1" },
  }, async () => { throw new Error("offline"); }, 960);
  await errorMount.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const errorText = textOf(errorMount.renderer.root);
  assert.ok(errorText.includes("暂时无法读取当前会话信息，可稍后重试。"));
  assert.equal(errorText.includes("概览"), false, "桌面错误态不新增概览标题行");
  assert.equal(errorMount.renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "重试读取会话信息").length, 1, "桌面错误态保留重试");
  assert.equal(errorMount.renderer.root.findAll((node) => node.type === "View"
    && node.props.testID === "session-header").length, 0, "桌面错误态不重复页内标题");
});

test("紧凑窄屏 12DP 内边距与暗色主题保持；未捕获提示可见", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const uncaptured = {
    ...base,
    mcp: { ...base.mcp, captured: { status: "unverified", servers: [], total: null, truncated: false, note: "" } },
  };
  const { renderer } = await mountPanel(module.SessionInfoPanel, {
    ...DEFAULT_PROPS, theme: DARK, layout: { compact: true, platform: "ios" },
  }, async () => uncaptured);
  const scroll = renderer.root.findAll((node) => node.type === "ScrollView")[0];
  assert.equal(scroll.props.contentContainerStyle.padding, 12);
  assert.equal(scroll.props.style.backgroundColor, DARK.colors.surface0);
  assert.ok(textOf(renderer.root).includes("本次会话注入尚未确认。"));
});

test("真实链路：官方快照 → 采集器 → schema → 四区 UI；切换 provider 不串 MCP，概览字段来自快照", async (t) => {
  const { collectSessionInfo, createContributionTracker, snapshotRequestForCapture, snapshotResultForCapture } =
    await import("../server/session-info.ts");
  const { applySetupDetailed } = await import("../server/context.ts");
  const { serverName } = await import("../server/config.ts");
  const { sessionInfoSchema } = await import("../shared/session-info.ts");
  const { module } = await loadModule(t, "client/session-info.tsx");

  const checkout = await mkdtemp(join(tmpdir(), "paseo-ui-checkout-"));
  t.after(() => rm(checkout, { recursive: true, force: true }));
  await mkdir(join(checkout, "subagents"), { recursive: true });
  const promptBody = "你是任务执行，负责代码。\n正文\n";
  await writeFile(join(checkout, "subagents", "IMPLEMENT.md"), promptBody);
  const wrapped = `受管会话角色：任务执行。\n\n${promptBody}`;
  const specs = [
    { id: "foo-bar", enabled: true, providers: ["codex-cchp"], transport: "http", args: [],
      tokenHeader: "Authorization", tokenPrefix: "", url: "https://example.invalid/codex" },
    { id: "foo_bar", enabled: false, providers: ["claude-cchp"], transport: "http", args: [],
      tokenHeader: "Authorization", tokenPrefix: "", url: "https://example.invalid/claude" },
    { id: "shared", enabled: true, providers: ["codex-cchp", "claude-cchp"], transport: "http", args: [],
      tokenHeader: "Authorization", tokenPrefix: "", url: "https://example.invalid/shared" },
  ];
  const config = {
    version: 1, providers: ["codex-cchp", "claude-cchp"],
    shared: { legacySharedEnabled: false, checkout: "", skillsRoot: "", includeSkillIndex: false,
      includeBackground: false, importedSkillsRoot: "", disabledSkills: [] },
    mcp: { enabled: true, bridgeEntry: "", servers: specs },
  };
  const paseoFor = (provider) => ({
    agents: { ref: () => ({
      refresh: async () => ({ agent: {
        id: "agent_1", title: "测试会话", provider, model: "deepseek-flash",
        currentModeId: "full-access", effectiveThinkingOptionId: "high", status: "running",
        cwd: "/tmp/work", createdAt: "2026-12-27T10:30:00.000Z",
        lastUsage: { inputTokens: 900, outputTokens: 300, contextWindowUsedTokens: 6400, contextWindowMaxTokens: 128000 },
        workspaceId: "wks_1", background: false, labels: {}, archivedAt: null,
        capabilities: { supportsMcpServers: true, supportsToolInvocations: true },
        persistence: { provider, sessionId: "s1", metadata: { systemPrompt: `${wrapped}\n` } },
        runtimeInfo: { model: "deepseek-flash", modeId: "full-access", thinkingOptionId: "high" },
      } }),
      commands: async () => ({
        agentId: "agent_1", error: null,
        commands: [
          { name: "luca-core", description: "核心", argumentHint: "", kind: "skill" },
          { name: "paseo-plugin", description: "插件", argumentHint: "", kind: "skill" },
        ],
      }),
    }) },
    config: { get: async () => ({ requestId: "r", config: { daemon: {
      appendSystemPrompt: "私人追加正文 NOT-IN-UI",
      agentProfiles: [{ id: "cchp-implement", name: "任务执行", provider,
        model: "deepseek-flash", modeId: "full-access", systemPrompt: wrapped }],
      tools: { enabled: true, groups: { orchestration: true, schedules: false } },
      providers: {},
    } } }) },
    providers: { snapshot: async () => ({ entries: [{
      provider, status: "ready", enabled: true, source: "custom", label: "CCHP",
      models: [{ id: "deepseek-flash" }], modes: [{ id: "full-access" }],
      defaultModeId: "full-access", launchWrap: true,
    }] }) },
  });
  const declaredMcp = specs.map((spec) => ({
    id: spec.id, name: serverName(spec.id), enabled: spec.enabled, transport: spec.transport,
    hasAuth: false, providers: [...spec.providers], url: spec.url,
  }));
  const requestFor = (provider) => ({
    agentId: "agent_1", workspaceId: "wks_1", provider, cwd: "/tmp/work",
    reason: "create", purpose: "interactive", title: null, background: false, labels: {}, metadata: {},
    capabilities: { tools: true, disabledTools: [], appendSystemPrompt: true, mcpServers: true },
    appendSystemPrompt: [], tools: [], env: {}, mcpServers: {},
  });
  const tracker = createContributionTracker();
  const collect = async (provider) => {
    const request = requestFor(provider);
    const before = snapshotRequestForCapture(request);
    const applied = await applySetupDetailed(config, request, async () => undefined);
    tracker.capture(request, before, snapshotResultForCapture(applied.request, applied.mcp), true);
    const info = await collectSessionInfo(paseoFor(provider), "agent_1", {
      checkout, skills: null, mcpServers: declaredMcp, tracker,
      settings: { configured: true, available: true, error: null },
    });
    assert.equal(sessionInfoSchema.safeParse(info).success, true);
    return { info, applied };
  };

  const codex = await collect("codex-cchp");
  assert.equal(codex.applied.mcp.length, 2);
  assert.equal(codex.applied.mcp.some((item) => item.id === "foo_bar"), false);
  let mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => codex.info, 960);
  await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let text = textOf(mounted.renderer.root);
  assert.ok(!text.includes("已匹配"));
  assert.ok(text.includes(localStamp("2026-12-27T10:30:00.000Z")));
  assert.ok(text.includes("6,400 / 128,000 Token"));
  assert.ok(text.includes("5%"));
  assert.ok(text.includes("luca-core"));
  assert.ok(text.includes("paseo-plugin"));
  const codexMcp = cardOf(mounted.renderer.root, "card-mcp");
  assert.equal(rowStatus(rowOf(codexMcp, "mcp-row-", 0)), "已启用", "codex 首屏显示 foo-bar");
  assert.equal(rowStatus(rowOf(codexMcp, "mcp-row-", 1)), "已启用", "codex 首屏显示 shared");
  assert.deepEqual(rowTexts(rowOf(codexMcp, "mcp-row-", 0))[0], "foo-bar");
  assert.deepEqual(rowTexts(rowOf(codexMcp, "mcp-row-", 1))[0], "shared");
  assert.equal(text.includes("foo_bar"), false, "codex 首屏不得出现 claude 专属服务");
  const codexTools = cardOf(mounted.renderer.root, "card-tools");
  assert.equal(rowStatus(rowOf(codexTools, "tool-row-", 0)), "已启用", "会话派发已启用");
  assert.equal(rowStatus(rowOf(codexTools, "tool-row-", 1)), "已停用", "定时任务与心跳已停用");
  assert.equal(textOf(byTestID(mounted.renderer.root, "card-mcp-badge")), "2/2 已启用", "codex MCP 统计分母不含 claude 专属服务");
  assert.equal(textOf(byTestID(mounted.renderer.root, "card-tools-badge")), "1/2 已启用", "工具分子与逐行实际启停一致");
  for (const hidden of ["NOT-IN-UI", "sha256", "cchp-implement", "deepseek-flash", "high"]) {
    assert.equal(text.includes(hidden), false, "首屏不应出现：" + hidden);
  }

  const claude = await collect("claude-cchp");
  assert.equal(claude.applied.mcp.length, 1, "claude 只追加启用中的 shared，停用的 foo_bar 不注入");
  mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => claude.info, 960);
  await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(mounted.renderer.root);
  const claudeMcp = cardOf(mounted.renderer.root, "card-mcp");
  assert.equal(rowStatus(rowOf(claudeMcp, "mcp-row-", 0)), "已停用", "停用服务仍显示配置启停");
  assert.equal(rowTexts(rowOf(claudeMcp, "mcp-row-", 0))[0], "foo_bar");
  assert.equal(rowStatus(rowOf(claudeMcp, "mcp-row-", 1)), "已启用");
  assert.equal(rowTexts(rowOf(claudeMcp, "mcp-row-", 1))[0], "shared");
  assert.equal(text.includes("foo-bar"), false, "切换 provider 后不得串入 codex 专属服务");
  assert.equal(textOf(byTestID(mounted.renderer.root, "card-mcp-badge")), "1/2 已启用", "切换 provider 后统计随适用项重算");
  assert.equal(textOf(byTestID(mounted.renderer.root, "card-tools-badge")), "1/2 已启用", "工具统计与逐行状态一致");
});

test("徽标与统计：技能数字徽标区分零值/失败，MCP/工具按适用项统计且异常不虚报", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const info = {
    ...base,
    mcp: {
      ...base.mcp,
      declared: {
        ...base.mcp.declared,
        servers: [
          { id: "onlyboxes", name: "mcp_env_onlyboxes", enabled: true, transport: "http", hasAuth: false, providers: ["codex-cchp"], url: null },
          { id: "exa", name: "mcp_env_exa", enabled: false, transport: "http", hasAuth: false, providers: ["codex-cchp"], url: null },
          { id: "other", name: "mcp_env_other", enabled: true, transport: "http", hasAuth: false, providers: ["claude-cchp"], url: null },
        ],
      },
    },
    daemon: {
      ...base.daemon,
      tools: { enabled: true, groups: { orchestration: true, schedules: false, browser: true } },
      providerToolPolicy: { ...base.daemon.providerToolPolicy, disabledTools: [] },
      openingCapabilities: { ...base.daemon.openingCapabilities, disabledTools: [] },
    },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => info, 960);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const skillsCard = cardOf(renderer.root, "card-skills");
  const countBadge = byTestID(renderer.root, "card-skills-count");
  assert.equal(textOf(countBadge), "1", "技能真实数量展示");
  assert.ok(countBadge.props.style.borderRadius >= 12, "技能数量为圆角徽标");
  assert.ok(String(countBadge.props.style.backgroundColor).startsWith("rgba("), "技能数量为淡蓝底");
  assert.equal(textOf(byTestID(renderer.root, "card-mcp-badge")), "1/2 已启用", "MCP 分母仅当前适用项");
  assert.equal(textOf(byTestID(renderer.root, "card-tools-badge")), "2/3 已启用", "工具分子与逐行一致");
  assert.equal(textOf(skillsCard).includes("配置"), false, "MCP/工具统计不错误标注技能");

  {
    const popover = await mountPanel(module.SessionInfoPanel, { ...DEFAULT_PROPS, close: () => {} }, async () => info, 960);
    await popover.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    const header = byTestID(popover.renderer.root, "session-header");
    assert.ok(textOf(header).includes("当前会话信息"), "桌面 anchored popover 无宿主标题，保留页内标识");
    assert.equal(header.findAll((node) => node.type === "Pressable"
      && node.props.accessibilityLabel === "关闭会话信息").length, 1, "桌面 popover 保留关闭按钮");
    assert.equal(popover.renderer.root.findAll((node) => node.type === "Pressable"
      && node.props.accessibilityLabel === "刷新会话信息").length, 1, "刷新按钮不重复");
  }

  {
    let closed = 0;
    const mobile = await mountPanel(module.SessionInfoPanel, {
      ...DEFAULT_PROPS,
      layout: { compact: true, platform: "ios" },
      close: () => { closed += 1; },
    }, async () => info, 390);
    await mobile.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    const header = byTestID(mobile.renderer.root, "session-header");
    assert.equal(header.findAll((node) => node.type === "Text"
      && node.props.children === "当前会话信息").length, 0, "原紧凑宿主弹层已显示标题，正文不再重复");
    assert.equal(textOf(mobile.renderer.root).split("当前会话信息").length - 1, 0, "整份正文不重复宿主标题");
    assert.equal(header.props.style.justifyContent, "flex-end", "无正文标题时控制区靠右且无空白占位");
    assert.equal(header.props.style.minHeight, undefined, "无正文标题时去掉标题行最小高度占位");
    const refresh = mobile.renderer.root.findAll((node) => node.type === "Pressable"
      && node.props.accessibilityLabel === "刷新会话信息");
    assert.equal(refresh.length, 1, "原紧凑宿主弹层保留唯一刷新按钮");
    const close = header.findAll((node) => node.type === "Pressable"
      && node.props.accessibilityLabel === "关闭会话信息");
    assert.equal(close.length, 1, "原紧凑宿主弹层保留关闭按钮");
    await mobile.act(async () => { close[0].props.onPress(); });
    assert.equal(closed, 1, "关闭按钮回调仍生效");
  }

  const failed = {
    ...info,
    skills: {
      declared: { ...base.skills.declared, ok: false, error: "skills_root_unreadable" },
      live: { ...base.skills.live, ok: false, error: "commands_read_failed", total: 0, skills: [] },
    },
  };
  const failedMount = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => failed, 960);
  await failedMount.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(failedMount.renderer.root.findAll((node) => node.props.testID === "card-skills-count").length, 0, "读取失败不显示技能数量徽标");
  assert.equal(textOf(cardOf(failedMount.renderer.root, "card-skills")).includes("0"), false, "失败不显示伪零");

  const zero = {
    ...info,
    skills: {
      declared: base.skills.declared,
      live: { ...base.skills.live, ok: true, total: 0, skills: [], commands: [] },
    },
  };
  const zeroMount = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => zero, 960);
  await zeroMount.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(textOf(byTestID(zeroMount.renderer.root, "card-skills-count")), "0", "成功空态显示 0 徽标");

  const unknownProvider = { ...info, agent: { ...info.agent, provider: null } };
  const unknownMount = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => unknownProvider, 960);
  await unknownMount.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(unknownMount.renderer.root.findAll((node) => node.props.testID === "card-mcp-badge").length, 0, "未知提供方不虚报 MCP 分母");
  assert.ok(textOf(cardOf(unknownMount.renderer.root, "card-mcp")).includes("配置"), "统计缺失时保留配置语义");

  const truncated = {
    ...info,
    mcp: { ...info.mcp, captured: { ...info.mcp.captured, truncated: true } },
  };
  const truncatedMount = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => truncated, 960);
  await truncatedMount.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(truncatedMount.renderer.root.findAll((node) => node.props.testID === "card-mcp-badge").length, 0, "截断时不虚报 MCP 统计");

  const restrictedTools = {
    ...info,
    daemon: { ...info.daemon, tools: { enabled: false, groups: { orchestration: true, schedules: true } } },
  };
  const restrictedMount = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => restrictedTools, 960);
  await restrictedMount.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(restrictedMount.renderer.root.findAll((node) => node.props.testID === "card-tools-badge").length, 0, "受限时不虚报工具统计");
  assert.ok(textOf(cardOf(restrictedMount.renderer.root, "card-tools")).includes("配置"), "工具统计缺失时保留配置语义");
});

test("入口同时注册设置页、会话信息胶囊与原生标签页，清理函数全部调用", async (t) => {
  const { module } = await loadModule(t, "index.client.tsx", ["index.client.tsx", "client/session-info.tsx", "client/role-guard.tsx", "shared/session-info.ts", "client/settings.tsx", "client/save.ts", "shared/metadata.ts", "shared/settings.ts", "client/web.ts"]);
  const removed = [];
  const client = {
    addSettingsScreen: (item) => { removed.push("settings:" + item.id); return () => removed.push("stop-settings"); },
    addComposerItem: (item) => { removed.push("marker:" + item.id); return () => removed.push("stop-marker"); },
    addComposerPillItem: (item) => { removed.push("pill:" + item.id); return () => removed.push("stop-pill"); },
    addAgentPanel: (item) => {
      removed.push("panel:" + item.id + ":" + item.title + ":" + item.icon + ":" + item.minWidth + ":" + (item.Component?.name === "SessionInfoNativePanel"));
      return () => removed.push("stop-panel");
    },
  };
  const cleanup = module.default(client);
  assert.deepEqual(removed, [
    "settings:paseo-agent-setup", "marker:role-guard-marker", "pill:current-session-info",
    "panel:current-session-info:当前会话信息:Info:320:true",
  ]);
  cleanup();
  assert.deepEqual(removed.slice(4).sort(), ["stop-marker", "stop-panel", "stop-pill", "stop-settings"]);
  });

test("组件实际渲染应用插件私有字体栈，原生平台不注入字体覆盖", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const props = {
    ...DEFAULT_PROPS, params: { agentId: "agent_1" }, revision: 1,
    tab: { id: "tab_1", state: undefined, setState() {}, setModified() {}, setTitle() {} },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoNativePanel, props, async () => sampleInfo());
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const webTexts = renderer.root.findAll((node) => node.type === "Text");
  assert.ok(webTexts.length > 0, "会话信息渲染出真实文本节点");
  for (const node of webTexts) {
    assert.match(String(node.props.style.fontFamily), /^"PaseoAgentSetupLatin",/, "Web 使用插件私有字体栈");
    assert.deepEqual(node.props.style.fontVariant, ["tabular-nums"], "Web 默认等宽数字");
  }
  globalThis.__SESSION_INFO_UI__.platformOS = "ios";
  await act(async () => {
    const React = await import("react");
    renderer.update(React.createElement(module.SessionInfoNativePanel, props));
  });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const nativeTexts = renderer.root.findAll((node) => node.type === "Text");
  assert.ok(nativeTexts.length > 0);
  for (const node of nativeTexts) {
    assert.equal(node.props.style.fontFamily, undefined, "原生回退不覆盖系统字体");
    assert.equal(node.props.style.fontVariant, undefined, "原生不注入默认 fontVariant");
  }
  globalThis.__SESSION_INFO_UI__.platformOS = "web";
});

test("SI-A04 面板区分配置声明与本次打开明确不支持 MCP，未知能力不当 false", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const mount = async (opening, capturedStatus = "captured") => {
    const info = {
      ...base,
      mcp: {
        ...base.mcp,
        captured: { ...base.mcp.captured, status: capturedStatus, servers: [], total: 0, truncated: false },
      },
      daemon: { ...base.daemon, openingCapabilities: { ...base.daemon.openingCapabilities, ...opening } },
    };
    const mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => info, 960);
    await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    return mounted.renderer.root;
  };

  const off = await mount({ status: "captured", mcpServers: false });
  const offCard = cardOf(off, "card-mcp");
  const offText = textOf(offCard);
  assert.ok(offText.includes("OnlyBoxes"), "仍列出配置声明的适用服务");
  assert.equal(rowStatus(rowOf(offCard, "mcp-row-", 0)), "已启用", "逐行保留配置启停语义");
  assert.equal(off.findAll((node) => node.props.testID === "card-mcp-badge").length, 0, "本次不支持时不显示确定启用统计");
  assert.ok(offText.includes("配置"), "保留配置语义");
  assert.ok(offText.includes("当前打开不支持 MCP，本插件未注入服务。"), "给出本次不支持提示");

  const unknown = await mount({ status: "captured", mcpServers: null });
  assert.equal(textOf(byTestID(unknown, "card-mcp-badge")), "1/1 已启用", "已捕获但 mcpServers 为空不当 false");
  const unverified = await mount({ status: "unverified", mcpServers: null }, "unverified");
  assert.equal(unverified.findAll((node) => node.props.testID === "card-mcp-badge").length, 0, "未捕获不显示确定统计");
});

test("SI-A05 已捕获但 opening.tools 为空时不展示确定统计，保留配置语义与一处提示", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const mount = async (daemon) => {
    const info = { ...base, daemon: { ...base.daemon, ...daemon } };
    const mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => info, 960);
    await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    return mounted.renderer.root;
  };

  // 全局开 + opening.tools 空：保留逐行配置语义，但不展示确定启用统计。
  const globalOn = await mount({
    tools: { enabled: true, groups: { orchestration: true, browser: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: false, enabled: null, disabledTools: null, note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, status: "captured", tools: null, disabledTools: [] },
  });
  {
    const card = cardOf(globalOn, "card-tools");
    const text = textOf(card);
    assert.equal(globalOn.findAll((node) => node.props.testID === "card-tools-badge").length, 0, "opening.tools 为空不显示确定统计");
    assert.ok(text.includes("配置"), "保留配置语义");
    assert.ok(text.includes("已捕获本次打开，但工具支持状态未确认；以下按配置声明展示。"), "给出一次短提示");
    assert.equal(text.split("已捕获本次打开，但工具支持状态未确认；以下按配置声明展示。").length - 1, 1);
    assert.equal(rowStatus(rowOf(card, "tool-row-", 0)), "已启用", "保留配置语义");
  }

  // 提供方策略开 + opening.tools 空：同样不显示确定统计。
  const policyOn = await mount({
    tools: { enabled: null, groups: { orchestration: true, browser: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: true, enabled: true, disabledTools: [], note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, status: "captured", tools: null, disabledTools: [] },
  });
  {
    const card = cardOf(policyOn, "card-tools");
    assert.equal(policyOn.findAll((node) => node.props.testID === "card-tools-badge").length, 0, "策略开但 opening.tools 为空不显示统计");
    assert.equal(rowStatus(rowOf(card, "tool-row-", 0)), "已启用", "保留策略配置语义");
    assert.ok(textOf(card).includes("已捕获本次打开，但工具支持状态未确认；以下按配置声明展示。"));
  }

  const allGroupsOff = await mount({
    tools: { enabled: true, groups: { orchestration: false, browser: false } },
    providerToolPolicy: { provider: "codex-cchp", declared: true, enabled: true, disabledTools: [], note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, status: "captured", tools: null, disabledTools: [] },
  });
  assert.equal(allGroupsOff.findAll((node) => node.props.testID === "card-tools-badge").length, 0, "分组全关也不显示确定统计");
  assert.ok(textOf(cardOf(allGroupsOff, "card-tools")).includes("配置"));

  const explicitOn = await mount({
    tools: { enabled: true, groups: { orchestration: true, browser: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: true, enabled: true, disabledTools: [], note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, status: "captured", tools: true, disabledTools: [] },
  });
  assert.equal(textOf(byTestID(explicitOn, "card-tools-badge")), "2/2 已启用", "明确支持时显示统计");

  const explicitOff = await mount({
    tools: { enabled: true, groups: { orchestration: true, browser: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: true, enabled: true, disabledTools: [], note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, status: "captured", tools: false, disabledTools: [] },
  });
  assert.equal(explicitOff.findAll((node) => node.props.testID === "card-tools-badge").length, 0, "明确关闭时不显示统计");
  assert.ok(textOf(cardOf(explicitOff, "card-tools")).includes("当前打开不支持工具"));
});

test("SI-A06 Profile 正文缺失显示缺少完整提示词，区别于未找到配置", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const missing = {
    ...base,
    prompt: {
      ...base.prompt,
      profile: { ...base.prompt.profile, match: "missing", systemPromptLength: null },
    },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => missing, 960);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const text = textOf(renderer.root);
  assert.ok(text.includes("角色配置缺少完整提示词。"));
  assert.equal(text.includes("未找到对应的角色配置。"), false, "与未找到配置区分");
  assert.equal(text.split("角色配置缺少完整提示词。").length - 1, 1);

  const notFound = { ...base, prompt: { ...base.prompt, profile: null } };
  const nf = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => notFound, 960);
  await nf.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.ok(textOf(nf.renderer.root).includes("未找到对应的角色配置。"));
});


test("角色草稿标记：每草稿独立且稳定，已有标记不重写，运行会话不写，写入失败不阻断", async (t) => {
  const { module } = await loadModule(t, "client/role-guard.tsx", ["client/role-guard.tsx", "shared/settings.ts"]);
  const React = await import("react");
  const { create, act } = await import("react-test-renderer");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const settle = () => act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const markerOf = (metadata) => metadata.paseoAgentSetupDraft;
  const composer = (context, metadata = {}, behavior = "ok") => {
    const calls = [];
    return {
      calls,
      metadata,
      value: {
        context,
        agent: { metadata },
        setMetadata: async (patch) => {
          calls.push({ ...patch });
          if (behavior === "throw") throw new Error("write failed");
          Object.assign(metadata, patch);
        },
      },
    };
  };
  const mount = async (value) => {
    globalThis.__SESSION_INFO_UI__ = { rpcs: {}, width: 960, composer: value };
    let renderer;
    await act(async () => {
      renderer = create(React.createElement(module.RoleGuardComposerMarker, {}));
      await new Promise((resolve) => setImmediate(resolve));
    });
    return renderer;
  };
  const rerender = async (renderer, value) => {
    globalThis.__SESSION_INFO_UI__.composer = value;
    await settle();
    await act(async () => { renderer.update(React.createElement(module.RoleGuardComposerMarker, {})); });
    await settle();
  };

  // 两个并发草稿（含 new-workspace）：各自生成独立前缀标记，不共用固定键。
  const draftA = composer("draft");
  const draftB = composer("new-workspace");
  const renderA = await mount(draftA.value);
  const renderB = await mount(draftB.value);
  assert.equal(draftA.calls.length, 1);
  assert.equal(draftB.calls.length, 1);
  assert.match(markerOf(draftA.metadata), /^draft:[a-z0-9-]{8,64}$/);
  assert.match(markerOf(draftB.metadata), /^new-workspace:[a-z0-9-]{8,64}$/);
  assert.notEqual(markerOf(draftA.metadata), markerOf(draftB.metadata));

  // 重渲染：已有标记时不再重复 setMetadata。
  await rerender(renderA, draftA.value);
  await rerender(renderB, draftB.value);
  assert.equal(draftA.calls.length, 1, "草稿 A 重渲染不重复写");
  assert.equal(draftB.calls.length, 1, "新工作区草稿重渲染不重复写");

  const next = composer("draft");
  await rerender(renderA, next.value);
  assert.equal(next.calls.length, 1);
  assert.notEqual(markerOf(next.metadata), markerOf(draftA.metadata));

  // 已有合法标记不重写；运行会话不写。
  const premarked = composer("draft", { paseoAgentSetupDraft: "draft:existing-12345678" });
  await mount(premarked.value);
  assert.equal(premarked.calls.length, 0, "已有标记不重写");
  const running = composer("agent", {});
  await mount(running.value);
  assert.equal(running.calls.length, 0, "运行会话不写标记");

  // 写入失败被捕获，不产生未处理拒绝，也不阻断后续重渲染。
  const failing = composer("draft", {}, "throw");
  const renderFailing = await mount(failing.value);
  assert.equal(failing.calls.length, 1);
  await rerender(renderFailing, failing.value);
  assert.equal(failing.calls.length, 1, "失败后不因重渲染无限重试");

  await act(async () => { renderA.unmount(); renderB.unmount(); renderFailing.unmount(); });
});

test("会话信息区分未捕获和持久化不匹配", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const props = {
    ...DEFAULT_PROPS, params: { agentId: "agent_1" }, revision: 1,
    tab: { id: "tab_1", state: undefined, setState() {}, setModified() {}, setTitle() {} },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoNativePanel, props,
    async () => sampleInfo({ roleCheck: { source: "new-workspace", creation: "matched", persisted: "mismatch" } }));
  const text = textOf(renderer.root);
  assert.match(text, /新工作区.*工作区提交未捕获.*会话创建匹配.*持久化不一致/);
  await act(async () => renderer.unmount());
});

test("切换后首条消息前显示待核验而非缺失，真实缺失仍提示未识别", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const props = {
    ...DEFAULT_PROPS, params: { agentId: "agent_1" }, revision: 1,
    tab: { id: "tab_1", state: undefined, setState() {}, setModified() {}, setTitle() {} },
  };
  const base = sampleInfo();
  const pendingInfo = {
    ...base,
    agent: { ...base.agent, persistedSystemPrompt: { present: false, length: 0, sha256: null, roleName: null } },
    prompt: {
      ...base.prompt, declaredRole: null, roleKey: null, roleName: null,
      roleMatch: "pending", sourceForm: "unknown", roleMatchSource: "none",
      profile: null, note: "当前会话尚未写入持久化记录，待首条消息后核验角色提示词。",
    },
    roleCheck: { source: "switch", creation: "matched", persisted: "pending" },
  };
  let { renderer, act } = await mountPanel(module.SessionInfoNativePanel, props, async () => pendingInfo);
  let text = textOf(renderer.root);
  assert.ok(text.includes("待首条消息验证"), "正文不误报未识别到受管角色\n" + text);
  assert.ok(text.includes("待核验"), "概览徽标显示待核验");
  assert.match(text, /跨网关切换 · 切换前匹配 · 持久化待核验/);
  assert.equal(text.includes("未识别到受管角色"), false);
  assert.equal(text.includes("缺少正文"), false);
  await act(async () => renderer.unmount());

  const missingInfo = {
    ...base,
    agent: { ...base.agent, persistedSystemPrompt: { present: false, length: 0, sha256: null, roleName: null } },
    prompt: {
      ...base.prompt, declaredRole: null, roleKey: null, roleName: null,
      roleMatch: "missing", sourceForm: "unknown", roleMatchSource: "none",
      profile: null, note: "当前会话未保存角色提示词。",
    },
    roleCheck: { source: "switch", creation: "matched", persisted: "missing" },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoNativePanel, props, async () => missingInfo));
  text = textOf(renderer.root);
  assert.ok(text.includes("未识别到受管角色"));
  assert.ok(text.includes("未找到") || text.includes("缺少正文"));
  assert.match(text, /持久化缺少正文/);
  await act(async () => renderer.unmount());
});

test("跨网关切换原角色无法核实时区分当前正文匹配", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const props = {
    ...DEFAULT_PROPS, params: { agentId: "agent_1" }, revision: 1,
    tab: { id: "tab_1", state: undefined, setState() {}, setModified() {}, setTitle() {} },
  };
  const info = {
    ...sampleInfo(),
    roleCheck: { source: "switch", creation: "unavailable", persisted: "unavailable" },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoNativePanel, props, async () => info);
  const text = textOf(renderer.root);
  assert.match(text, /跨网关切换 · 原角色无法核对 · 当前正文已匹配/);
  assert.equal(text.includes("持久化未验证"), false, "当前正文已匹配时不得显示持久化未验证\n" + text);
  assert.equal(text.includes("未识别到受管角色"), false);
  await act(async () => renderer.unmount());
});

test("非切换与来源已知场景保留持久化未验证提示", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const props = {
    ...DEFAULT_PROPS, params: { agentId: "agent_1" }, revision: 1,
    tab: { id: "tab_1", state: undefined, setState() {}, setModified() {}, setTitle() {} },
  };
  const cases = [
    {
      name: "新工作区",
      roleCheck: { source: "new-workspace", workspace: "matched", creation: "unavailable", persisted: "unavailable" },
      expected: "新工作区 · 工作区提交匹配 · 会话创建未验证 · 持久化未验证",
    },
    {
      name: "草稿",
      roleCheck: { source: "draft", creation: "unavailable", persisted: "unavailable" },
      expected: "已有工作区草稿 · 会话创建未验证 · 持久化未验证",
    },
    {
      name: "来源已知",
      roleCheck: { source: "switch", creation: "matched", persisted: "unavailable" },
      expected: "跨网关切换 · 切换前匹配 · 持久化未验证",
    },
  ];
  for (const item of cases) {
    const info = { ...sampleInfo(), roleCheck: item.roleCheck };
    const { renderer, act } = await mountPanel(module.SessionInfoNativePanel, props, async () => info);
    const text = textOf(renderer.root);
    assert.ok(text.includes(item.expected), item.name + " 缺少：" + item.expected + "\n" + text);
    assert.equal(text.includes("原角色无法核对"), false, item.name + " 不应显示原角色无法核对\n" + text);
    assert.equal(text.includes("当前正文已匹配"), false, item.name + " 不应显示当前正文已匹配\n" + text);
    await act(async () => renderer.unmount());
  }
});
