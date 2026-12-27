// 组件级夹具：转译真实 client/session-info.tsx，用 React Native / Paseo UI 薄桩验证胶囊、
// 桌面 popover 与紧凑底部面板的默认首屏、折叠详情、异常置顶、失败/成功空/非空和暗色配色。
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
export const View = host("View");
export const Text = host("Text");
export const Pressable = host("Pressable");
export const ScrollView = host("ScrollView");
export function useWindowDimensions() { return { width: 390, height: 844 }; }
`;

const CLIENT_STUB = `
export function useRpc(contract) { return globalThis.__SESSION_INFO_UI__.rpcs[contract.name]; }
export function useWorkspaceLayout() { return globalThis.__SESSION_INFO_UI__.workspaceLayout; }
export function useSettings() { return { status: "loading" }; }
`;

const UI_STUB = `
import React from "react";
import { Pressable } from "react-native";
export const ComposerPill = (props) => React.createElement(Pressable, {
  accessibilityRole: "button", accessibilityLabel: props.title ?? props.label,
  icon: props.icon, label: props.label, onPress: props.onPress,
});
export const ScrollView = (props) => React.createElement("ScrollView", props, props.children);
export const SettingsSection = (props) => React.createElement("SettingsSection", props, props.children);
export const SettingsCard = (props) => React.createElement("SettingsCard", props, props.children);
export const SettingsRow = (props) => React.createElement("SettingsRow", props, props.children);
export const SettingsSwitch = (props) => React.createElement("SettingsSwitch", props, props.children);
export const SettingsInput = (props) => React.createElement("SettingsInput", props, props.children);
export const SettingsAction = (props) => React.createElement("SettingsAction", props, props.children);
export const Modal = Object.assign((props) => props.open ? React.createElement("Modal", props, props.children) : null, { Content: (props) => React.createElement("ModalContent", props, props.children) });
export function useToast() { return { show() {}, error() {} }; }
`;

const FILES = [
  "client/session-info.tsx",
  "shared/session-info.ts",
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
      status: "running", cwd: "/tmp/work", workspaceId: "wks_1", background: false,
      parentAgentId: "parent_1", archived: false,
      capabilities: { supportsMcpServers: true, supportsStreaming: true },
      persistedSystemPrompt: { present: true, length: 50, sha256: "abc", roleName: "编码实施" },
      runtimeInfo: { model: "deepseek-flash", modeId: "full-access", thinkingOptionId: "high" },
    },
    prompt: {
      ok: true, error: null, declaredRole: "编码实施", roleKey: "implement", roleName: "编码实施",
      roleMatch: "exact", sourceForm: "wrapped", roleMatchSource: "wrapped",
      sourceFile: "/managed/subagents/IMPLEMENT.md", sourceLength: 30,
      profile: { id: "cchp-implement", name: "编码实施", provider: "codex-cchp", model: "deepseek-flash",
        modeId: "full-access", match: "exact", systemPromptLength: 50 },
      profilesError: null, note: "保存的角色提示词与当前部署逐字节一致。",
    },
    daemon: {
      ok: true, error: null,
      appendSystemPrompt: { present: true, length: 12, sha256: "def" },
      mcp: { enabled: true, injectIntoAgents: true, note: "旧 mcp.enabled 仅作兼容配置；不据此证明第三方 MCP 已加载。" },
      tools: { enabled: true, groups: { orchestration: true, browser: true } },
      providerToolPolicy: { provider: "codex-cchp", declared: true, enabled: true, disabledTools: ["shell"], note: "来自 provider 配置的 paseoTools 策略。" },
      openingCapabilities: { status: "captured", capturedAt: "2026-12-27T11:59:00.000Z", provider: "codex-cchp", workspaceId: "wks_1",
        tools: true, disabledTools: ["tool_x"], appendSystemPrompt: true, mcpServers: true, note: "打开时能力说明。" },
      pluginsEnabled: true,
      plugins: [{ id: "paseo-agent-setup", enabled: true, required: false, source: "directory", path: "/x" }],
      skillsSelection: { mode: "custom", skills: ["luno-core"] },
      envOverrideKeys: ["SECRET_TOKEN"],
      agentProfiles: [{ id: "cchp-implement", name: "编码实施", provider: "codex-cchp",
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
        skills: [{ name: "luno-core", description: "核心" }],
        commands: [{ name: "luno-core", description: "核心", kind: "skill" }],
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

async function mountPanel(Component, props, rpcImpl) {
  const React = await import("react");
  const { create, act } = await import("react-test-renderer");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.__SESSION_INFO_UI__ = { rpcs: { "session-info": rpcImpl } };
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

async function expandDetails(root, act) {
  const button = root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "展开高级详情")[0];
  assert.ok(button, "缺少「展开高级详情」按钮");
  await act(async () => { await button.props.onPress(); });
}

function hasRow(text, label, value) {
  return text.includes(label + "\n" + value);
}

const DEFAULT_PROPS = {
  workspaceId: "wks_1", agentId: "agent_1", theme: DARK,
  layout: { compact: false, platform: "web" }, host: { id: "local", label: "本机" },
  navigation: {}, close: () => {}, openScreen: () => {},
};

test("胶囊：桌面宽屏打开/复用原生独立标签页；紧凑窄屏保留宿主底部面板", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const React = await import("react");
  const { create, act } = await import("react-test-renderer");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const calls = [];
  globalThis.__SESSION_INFO_UI__ = {
    rpcs: {},
    workspaceLayout: { open: (target, options) => { calls.push({ target, options }); } },
  };
  let opened = null;
  const render = async (layout) => {
    let renderer;
    await act(async () => {
      renderer = create(React.createElement(module.SessionInfoPill, {
        workspaceId: "wks_1", agentId: "agent_1", theme: DARK, layout,
        host: { id: "local", label: "本机" }, navigation: {}, openScreen: () => {},
        openPopover: (Content) => { opened = Content; },
      }));
    });
    const pills = renderer.root.findAll((node) => node.type === "Pressable");
    assert.equal(pills.length, 1);
    assert.equal(pills[0].props.label, "会话信息");
    assert.equal(pills[0].props.icon, "Info");
    await act(async () => { await pills[0].props.onPress(); });
  };
  await render({ compact: false, platform: "web" });
  assert.equal(opened, null, "桌面宽屏不打开 popover");
  assert.deepEqual(calls, [{ target: { panelId: "current-session-info", params: { agentId: "agent_1" } }, options: { intent: "reveal" } }]);
  // 重复点击仍用 reveal 复用并聚焦同一标签，不创建新标签或 AI 会话。
  await render({ compact: false, platform: "web" });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.intent, "reveal");
  await render({ compact: true, platform: "ios" });
  assert.equal(opened, module.SessionInfoPanel, "紧凑窄屏保持宿主底部弹层");
  assert.equal(calls.length, 2);
  // 宽屏 ios/android 与窄 web 也使用 popover（宿主底部面板）。
  opened = null;
  await render({ compact: false, platform: "ios" });
  assert.equal(opened, module.SessionInfoPanel, "宽屏 iOS 也走 popover");
  await render({ compact: false, platform: "android" });
  assert.equal(opened, module.SessionInfoPanel, "宽屏 Android 也走 popover");
  await render({ compact: true, platform: "web" });
  assert.equal(opened, module.SessionInfoPanel, "窄 Web 走 popover");
  assert.equal(calls.length, 2, "popover 分支不得打开原生标签");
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
  assert.ok(text.includes("角色提示词"));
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

test("默认首屏按优先级展示卡片，不堆底层字段与专业术语（暗色主题，桌面 16DP）", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async (input) => {
    assert.deepEqual(input, { agentId: "agent_1" });
    return sampleInfo();
  });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const text = textOf(renderer.root);

  // 首屏只保留角色状态、模型与思考档、技能数量、适用 MCP 名、工具状态与会话摘要。
  for (const expected of [
    "当前会话信息", "角色提示词", "已匹配", "编码实施",
    "技能", "技能数量", "1 个", "展开技能列表",
    "MCP 服务", "配置启用", "onlyboxes", "已请求追加",
    "工具", "部分受限",
    "会话摘要", "模型", "deepseek-flash", "思考档", "high", "状态", "运行中",
    "展开高级详情",
  ]) {
    assert.ok(text.includes(expected), "缺少：" + expected + "\n" + text);
  }
  assert.equal(text.includes("诊断与细节"), false, "高级详情不再重复 Card 标题");
  assert.equal(text.includes("角色配置"), false, "正常角色配置不重复展示");
  assert.equal(text.includes("配置开关"), false, "工具配置开关收进详情");
  assert.equal(text.includes("running"), false, "常见状态使用自然中文");

  // 默认首屏不应暴露技术说明、停用服务、路径/哈希/时间戳/键名/插件列表/专业术语。
  for (const hidden of [
    "sha256", "abc", "ghi", "def", "/managed", "/tmp", "2026-12-27", "SECRET_TOKEN",
    "envOverrideKeys", "paseo-agent-setup", "provider catalog", "capabilities",
    "exact", "trimmed", "mismatch", "unverified", "hook", "Profile", "cchp-implement",
    "preview", "firstLine", "daemon", "原生能力", "prompt",
    "技能命令", "技能目录", "未配置（由提供方原生发现）", "已配置服务",
    "提供方策略", "本插件贡献", "工作区", "模式", "full-access",
    "服务状态 onlyboxes", "更多信息与技术细节",
    "已读取", "角色、模型、技能、MCP、工具与会话摘要", "读取当前会话装配与配置声明",
  ]) {
    assert.equal(text.includes(hidden), false, "默认首屏不应出现：" + hidden + "\n" + text);
  }

  // 卡片按优先级顺序出现（按卡片节点而非正文同名子串）。
  const cardOrder = renderer.root
    .findAll((node) => node.type === "View" && typeof node.props.testID === "string" && node.props.testID.startsWith("card-"))
    .map((node) => node.props.testID);
  assert.deepEqual(cardOrder, [
    "card-prompt", "card-skills", "card-mcp", "card-tools", "card-basics",
  ], "卡片顺序错误：" + cardOrder.join(","));

  await expandDetails(renderer.root, act);
  assert.ok(textOf(renderer.root).includes("运行中（running）"), "详情保留原始状态值");
  const scroll = renderer.root.findAll((node) => node.type === "ScrollView");
  assert.equal(scroll.length, 1);
  assert.equal(scroll[0].props.style.backgroundColor, DARK.colors.surface0);
  assert.equal(scroll[0].props.contentContainerStyle.padding, 16);
  for (const node of renderer.root.findAll((item) => item.type === "Text")) {
    assert.ok(node.props.style?.color, "Text 缺少颜色");
  }
  });

test("仅首尾空白差异的正常 trimmed 匹配按成功色『已匹配』展示，无告警与冗余首屏说明，技术差分保留在详情", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  for (const variant of [
    { label: "wrapped", roleMatch: "trimmed", sourceForm: "wrapped", roleMatchSource: "wrapped",
      profileMatch: "exact", note: "保存的角色提示词与当前部署匹配（仅首尾空白不同，内部字节未改变）。" },
    { label: "纯角色正文（无声明）", roleMatch: "trimmed", sourceForm: "bare", roleMatchSource: "bare",
      profileMatch: "exact", note: "保存的角色提示词与当前部署匹配（仅首尾空白不同，纯角色正文，内部字节未改变）。" },
    { label: "Profile 单独 trimmed（会话 exact）", roleMatch: "exact", sourceForm: "wrapped", roleMatchSource: "wrapped",
      profileMatch: "trimmed", note: "保存的角色提示词与当前部署逐字节一致。" },
  ]) {
    const info = {
      ...base,
      prompt: {
        ...base.prompt,
        roleMatch: variant.roleMatch,
        sourceForm: variant.sourceForm,
        roleMatchSource: variant.roleMatchSource,
        profile: { ...base.prompt.profile, match: variant.profileMatch },
        note: variant.note,
      },
    };
    const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => info);
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    let text = textOf(renderer.root);
    assert.equal(text.includes("需要留意"), false, variant.label + " 正常 trimmed 不应告警");
    assert.equal(text.includes("基本匹配"), false, variant.label + " 首屏不显示旧文案");
    assert.equal(text.includes("基本一致"), false, variant.label + " 首屏不显示冗余说明");
    assert.equal(text.includes("内部字节未改变"), false, variant.label + " 差分说明只在详情");
    assert.ok(text.includes("已匹配"), variant.label + " 应显示已匹配");

    const promptCard = renderer.root.findAll((node) => node.type === "View" && node.props.testID === "card-prompt")[0];
    const successBadge = promptCard.findAll((node) => node.type === "Text" && node.props.children === "已匹配")
      .some((node) => node.props.style?.color === DARK.colors.statusSuccess);
    assert.equal(successBadge, true, variant.label + " 匹配徽标应为成功色");
    const warningBadge = promptCard.findAll((node) => node.type === "Text" && node.props.children === "已匹配")
      .some((node) => node.props.style?.color === DARK.colors.statusWarning);
    assert.equal(warningBadge, false, variant.label + " 匹配徽标不应为橙色");

    const openDetails = renderer.root.findAll((node) => node.type === "Pressable"
      && node.props.accessibilityLabel === "展开高级详情");
    await act(async () => { await openDetails[0].props.onPress(); });
    text = textOf(renderer.root);
    const detailPromptMatch = variant.roleMatch === "exact" ? "exact（已匹配）" : "trimmed（已匹配）";
    assert.ok(text.includes(detailPromptMatch), variant.label + " 详情保留原始角色匹配状态");
    assert.ok(text.includes(" · " + variant.profileMatch + " · "),
      variant.label + " 详情显示实际 profile.match=" + variant.profileMatch);
    if (variant.roleMatch === "trimmed") {
      assert.ok(text.includes("内部字节未改变"), variant.label + " 详情保留技术差分说明");
    }
    assert.ok(text.includes("角色配置"), variant.label + " 详情保留角色配置匹配状态");

    // 窄屏/移动端 12DP 同样按成功色展示，不溢出到异常分组。
    const compact = await mountPanel(module.SessionInfoPanel, {
      ...DEFAULT_PROPS,
      layout: { compact: true, platform: "ios" },
    }, async () => info);
    await compact.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    const compactScroll = compact.renderer.root.findAll((node) => node.type === "ScrollView")[0];
    assert.equal(compactScroll.props.contentContainerStyle.padding, 12);
    assert.equal(textOf(compact.renderer.root).includes("需要留意"), false);
    assert.ok(textOf(compact.renderer.root).includes("已匹配"));
  }
});

test("明确历史部署证据命中时黄标『会话版本较旧』；真错配/非部署反例红标『不一致』", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const older = {
    ...base,
    prompt: { ...base.prompt, roleMatch: "older", roleMatchSource: "history",
      note: "保存的角色提示词与已确认部署的历史版本一致，当前部署已更新。",
      profile: { ...base.prompt.profile, match: "exact" } },
  };
  const mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => older);
  await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const text = textOf(mounted.renderer.root);
  assert.ok(text.includes("会话版本较旧"));
  assert.equal(text.includes("需要留意"), false, "旧版本短徽标不应同时重复告警");
  assert.equal(text.includes("角色提示词：会话版本较旧"), false, "告警区不重复角色提示词状态");
  assert.equal(text.includes("保存的角色提示词与已确认部署的历史版本一致"), false, "旧版正文说明不重复首屏");
  const promptCard = mounted.renderer.root.findAll((node) => node.type === "View" && node.props.testID === "card-prompt")[0];
  assert.equal(promptCard.findAll((node) => node.type === "Text" && node.props.children === "会话版本较旧")
    .some((node) => node.props.style?.color === DARK.colors.statusWarning), true, "较旧应为警告黄色");
  assert.equal(promptCard.findAll((node) => node.type === "Text" && node.props.children === "会话版本较旧")
    .some((node) => node.props.style?.color === DARK.colors.statusDanger), false);
  const openDetails = mounted.renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "展开高级详情");
  await mounted.act(async () => { await openDetails[0].props.onPress(); });
  assert.ok(textOf(mounted.renderer.root).includes("保存的角色提示词与已确认部署的历史版本一致"), "详情保留旧版本说明");

  const mismatch = {
    ...base,
    prompt: { ...base.prompt, roleMatch: "mismatch", roleMatchSource: "none",
      note: "保存的角色提示词与当前部署不一致。", profile: { ...base.prompt.profile, match: "mismatch" } },
  };
  const bad = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => mismatch);
  await bad.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const badText = textOf(bad.renderer.root);
  assert.ok(badText.includes("不一致"));
  assert.equal(badText.includes("角色提示词：与当前部署不一致"), false, "角色卡片自身状态不重复生成告警");
  assert.ok(badText.includes("保存的角色提示词与当前部署不一致。"), "错配说明仍在角色卡片正文呈现");
  assert.equal(badText.includes("会话版本较旧"), false);
  const badCard = bad.renderer.root.findAll((node) => node.type === "View" && node.props.testID === "card-prompt")[0];
  assert.ok(textOf(badCard).includes("角色配置"), "异常时角色配置徽标仍在首屏明示");
  assert.equal(badCard.findAll((node) => node.type === "Text" && node.props.children === "不一致")
    .some((node) => node.props.style?.color === DARK.colors.statusDanger), true, "真错配应为红色");
  });

test("trimmed 之外的异常仍告警：正文不一致、Profile 不一致、声明错配、缺失/不可读/歧义", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const mismatch = {
    ...base,
    prompt: {
      ...base.prompt,
      roleMatch: "mismatch",
      note: "保存的角色提示词与当前部署不一致。",
      profile: { ...base.prompt.profile, match: "mismatch" },
    },
  };
  let { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => mismatch);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let text = textOf(renderer.root);
  assert.ok(text.includes("不一致"));
  // 角色状态由 PromptCard 徽标承担；重复告警已去重。
  assert.equal(text.includes("需要留意"), false);
  assert.equal(text.includes("角色提示词：与当前部署不一致"), false);
  assert.equal(text.includes("角色配置：与当前部署不一致"), false);

  const missing = {
    ...base,
    prompt: { ...base.prompt, ok: false, error: "role_sources_unavailable", roleMatch: "unverified",
      roleName: null, profile: null, profilesError: null, note: "部署角色源不可读，无法确认是否使用受管角色。" },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => missing));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(renderer.root);
  assert.ok(text.includes("暂未验证"));
  assert.equal(text.includes("角色提示词：无法确认"), false);
  assert.equal(text.includes("基本匹配"), false);

  const ambiguous = {
    ...base,
    prompt: { ...base.prompt, ok: true, roleMatch: "unverified", roleMatchSource: "ambiguous",
      roleName: null, profile: null, profilesError: null, note: "多个角色正文相同或角色源不完整，无法唯一识别角色。" },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => ambiguous));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(renderer.root);
  assert.equal(text.includes("需要留意"), false);
  assert.equal(text.includes("角色提示词：无法确认"), false);
  assert.ok(text.includes("多个角色正文相同或角色源不完整"), "角色说明仍在卡片正文保留");

  // 反向混合态：会话提示词仅首尾空白（trimmed），但 Profile 正文不一致，不能消警。
  const mixed = {
    ...base,
    prompt: {
      ...base.prompt,
      roleMatch: "trimmed",
      profile: { ...base.prompt.profile, match: "mismatch" },
      note: "保存的角色提示词与当前部署匹配（仅首尾空白不同，内部字节未改变）。",
    },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => mixed));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(renderer.root);
  assert.equal(text.includes("需要留意"), false);
  assert.equal(text.includes("角色配置：与当前部署不一致"), false);
  assert.equal(text.includes("角色提示词：与当前部署不一致"), false);
  const mixedPromptCard = renderer.root.findAll((node) => node.type === "View" && node.props.testID === "card-prompt")[0];
  assert.equal(
    mixedPromptCard.findAll((node) => node.type === "Text" && node.props.children === "不一致")
      .some((node) => node.props.style?.color === DARK.colors.statusDanger),
    true,
    "Profile mismatch 徽标应为危险色",
  );
});

test("展开技能列表与高级详情后才显示哈希、路径、时间戳、环境变量键名与数据源说明", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => sampleInfo());
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });

  const openSkills = renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "展开技能列表");
  assert.equal(openSkills.length, 1);
  await act(async () => { await openSkills[0].props.onPress(); });
  let text = textOf(renderer.root);
  assert.ok(text.includes("luno-core"));
  assert.ok(text.includes("收起技能列表"));

  const openDetails = renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "展开高级详情");
  assert.equal(openDetails.length, 1);
  await act(async () => { await openDetails[0].props.onPress(); });
  text = textOf(renderer.root);
  for (const expected of [
    "采集时间", "2026-12-27T12:00:00.000Z", "sha256", "/managed/subagents/IMPLEMENT.md",
    "SECRET_TOKEN", "paseo-agent-setup", "提供方能力", "agent_snapshot", "exact", "hook",
    "配置声明", "本插件贡献", "最终可核对", "不证明正文加载",
  ]) {
    assert.ok(text.includes(expected), "展开后缺少：" + expected);
  }
  });

test("重要异常置顶，失败状态不显示确定性零/无", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const failed = {
    ...base,
    agent: { ...base.agent, ok: false, error: "agent_read_failed", model: null, modeId: null, workspaceId: null },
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
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => failed);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const text = textOf(renderer.root);
  assert.ok(text.includes("需要留意"), "异常分组应置顶");
  assert.ok(text.indexOf("需要留意") < text.indexOf("角色提示词"), "异常应排在其它卡片前");
  assert.equal(text.includes("角色提示词：无法确认"), false, "PromptCard 自己显示无法确认");
  assert.ok(text.includes("会话基础：无法读取当前会话"));
  assert.ok(text.includes("技能：当前会话命令读取失败"));
  // 失败时不应出现确定性的“0 个技能命令”“0 个”等空结论。
  assert.equal(text.includes("0 个技能命令"), false);
  assert.ok(text.includes("暂未验证"), "失败段显示未验证");
  assert.ok(text.includes("当前会话返回 0 个技能命令") === false, "命令读取失败不能显示 0 个");
  // SI-10：默认首屏不暴露内部诊断码，展开更多信息后才可见。
  // 提供方命令返回错误时的固定码同样不在默认首屏暴露。
  const providerErr = {
    ...failed,
    skills: { ...failed.skills, live: { ...failed.skills.live, ok: false, error: "provider_commands_error", total: 0, skills: [] } },
  };
  let providerErrText;
  {
    const mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => providerErr);
    await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    providerErrText = textOf(mounted.renderer.root);
  }
  for (const code of ["provider_commands_error", "commands_read_failed", "agent_read_failed", "config_read_failed", "providers_read_failed"]) {
    assert.equal(text.includes(code), false, "默认首屏不应暴露诊断码：" + code);
    assert.equal(providerErrText.includes(code), false, "provider_commands_error 首屏不应暴露：" + code);
  }
  const openDetails = renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "展开高级详情");
  assert.equal(openDetails.length, 1);
  await act(async () => { await openDetails[0].props.onPress(); });
  const expanded = textOf(renderer.root);
  assert.ok(expanded.includes("commands_read_failed"));
  assert.ok(expanded.includes("agent_read_failed"));
  assert.ok(expanded.includes("config_read_failed"));
  assert.ok(expanded.includes("providers_read_failed"));
  // SI-06：展开失败段显示未验证，不能渲染确定零/空数组结论。
  assert.equal(expanded.includes("总数 0"), false);
  assert.ok(expanded.includes("暂未验证"));
  });

test("成功且为空时明确显示 0/无；正常非空显示列表与计数", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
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
    daemon: { ...base.daemon, tools: { enabled: true, groups: {} },
      providerToolPolicy: { ...base.daemon.providerToolPolicy, disabledTools: [] },
      openingCapabilities: { ...base.daemon.openingCapabilities, disabledTools: [] } },
    contributions: { ...base.contributions, tools: [], totalTools: 0, mcpServers: [], totalMcpServers: 0 },
  };
  let { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => empty);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let text = textOf(renderer.root);
  assert.ok(text.includes("0 个"), "成功空技能显示 0 个");
  assert.ok(text.includes("未声明 MCP 服务"));
  assert.ok(text.includes("本次未追加"), "MCP 成功空态显示本次未追加");
  await expandDetails(renderer.root, act);
  text = textOf(renderer.root);
  assert.ok(hasRow(text, "本插件贡献", "本次未追加"), "工具贡献为 0 时显示本次未追加");
  assert.ok(hasRow(text, "打开时支持", "支持工具 · 无禁用项"), "成功空策略/打开能力显示无禁用项");

  // 正常非空：技能列表折叠可展开，工具与 MCP 列表展示。
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => sampleInfo()));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(renderer.root);
  assert.ok(text.includes("onlyboxes"));
  assert.ok(text.includes("1 个"), "正常技能计数");
  assert.ok(text.includes("展开技能列表"));
  await expandDetails(renderer.root, act);
  text = textOf(renderer.root);
  assert.ok(text.includes("dispatch_role"), "本插件贡献展示工具名");
  });

test("紧凑窄屏/移动端 12DP 内边距、未捕获状态无确定性否定，宿主底部弹层承接", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const uncaptured = {
    ...base,
    contributions: { ...base.contributions, status: "unverified", capturedAt: null, matched: null, contextMatches: null,
      appendSystemPrompt: [], totalPrompt: 0, mcpServers: [], totalMcpServers: 0, tools: [], totalTools: 0 },
    mcp: { ...base.mcp, captured: { status: "unverified", servers: [], total: null, truncated: false, note: "未捕获说明；不代表为空或未加载" } },
    daemon: { ...base.daemon, openingCapabilities: { ...base.daemon.openingCapabilities, status: "unverified", tools: null, disabledTools: null } },
  };
  const { renderer } = await mountPanel(module.SessionInfoPanel, {
    ...DEFAULT_PROPS,
    theme: DARK,
    layout: { compact: true, platform: "ios" },
  }, async () => uncaptured);
  const scroll = renderer.root.findAll((node) => node.type === "ScrollView")[0];
  assert.equal(scroll.props.contentContainerStyle.padding, 12);
  const text = textOf(renderer.root);
  assert.ok(text.includes("尚未捕获"));
  assert.ok(text.includes("不代表为空或未加载"));
  assert.ok(text.includes("注入未确认"));
  });

test("并发刷新旧 RPC 晚到不得覆盖新结果或错误", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const pending = [];
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, (input) => new Promise((resolve, reject) => {
    pending.push({ input, resolve, reject });
  }));
  // 初始请求 p0 挂起，再加一轮刷新 p1、p2；逆序返回。
  const refresh = renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "刷新会话信息")[0];
  await act(async () => { await refresh.props.onPress(); });
  await act(async () => { await refresh.props.onPress(); });
  assert.equal(pending.length, 3);
  const newer = { ...sampleInfo(), agent: { ...sampleInfo().agent, model: "newest" } };
  await act(async () => { pending[2].resolve(newer); });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.ok(textOf(renderer.root).includes("newest"));
  // 更旧请求晚到成功、晚到失败都不能覆盖最新结果。
  await act(async () => { pending[1].resolve({ ...sampleInfo(), agent: { ...sampleInfo().agent, model: "older" } }); });
  await act(async () => { pending[0].reject(new Error("stale failure")); });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const text = textOf(renderer.root);
  assert.ok(text.includes("newest"));
  assert.equal(text.includes("older"), false);
  assert.equal(text.includes("暂时无法读取当前会话信息"), false);
  });

test("错误状态以安全诊断与重试呈现；重试成功恢复内容", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  let calls = 0;
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => {
    calls += 1;
    if (calls === 1) throw new Error("daemon offline");
    return sampleInfo();
  });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let text = textOf(renderer.root);
  assert.ok(text.includes("暂时无法读取当前会话信息"));
  assert.equal(text.includes("session_info_rpc_failed"), false, "默认隐藏内部诊断码");
  const openDiag = renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "查看诊断信息");
  assert.equal(openDiag.length, 1);
  await act(async () => { await openDiag[0].props.onPress(); });
  text = textOf(renderer.root);
  assert.ok(text.includes("session_info_rpc_failed"));
  assert.equal(text.includes("daemon offline"), false, "调用层异常不向界面透传原文");
  const retry = renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "重试读取会话信息");
  assert.equal(retry.length, 1);
  await act(async () => { await retry[0].props.onPress(); });
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(calls, 2);
  text = textOf(renderer.root);
  assert.ok(text.includes("角色提示词"));
  assert.ok(text.includes("会话摘要"));
  });

test("PR-CFG-01 MCP 配置未确认：首屏不暴露内部诊断码，显示未验证与自然中文提示，展开可见诊断", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const pending = {
    ...base,
    mcp: {
      declared: { ...base.mcp.declared, ok: false, error: "settings_read_failed", servers: [] },
      captured: { status: "unverified", servers: [], total: null, truncated: false, note: "尚未捕获" },
    },
  };
  let { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => pending);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let text = textOf(renderer.root);
  assert.ok(text.includes("MCP 服务：配置暂未确认"), "异常置顶提示自然中文");
  assert.ok(text.includes("暂未验证"));
  assert.ok(hasRow(text, "配置启用", "暂未验证"));
  assert.equal(text.includes("settings_read_failed"), false, "默认首屏不暴露诊断码");
  assert.equal(text.includes("未声明 MCP 服务"), false, "失败态不显示确定性空结论");
  const openDetails = renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "展开高级详情");
  await act(async () => { await openDetails[0].props.onPress(); });
  const expanded = textOf(renderer.root);
  assert.ok(expanded.includes("settings_read_failed"), "展开后显示诊断码");

  // 已有有效快照后更新失败：保留列表并显示沿用说明与诊断。
  const stale = {
    ...base,
    mcp: {
      declared: { ...base.mcp.declared, ok: true, error: "settings_rejected" },
      captured: base.mcp.captured,
    },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => stale));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(renderer.root);
  assert.ok(text.includes("onlyboxes"));
  assert.ok(text.includes("MCP 服务：设置更新未生效，沿用上一有效设置"));
  assert.equal(text.includes("settings_rejected"), false, "默认首屏不暴露诊断码");
  const openDetails2 = renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "展开高级详情");
  await act(async () => { await openDetails2[0].props.onPress(); });
  const expanded2 = textOf(renderer.root);
  assert.ok(expanded2.includes("沿用上一有效设置（诊断：settings_rejected）"));
});

test("SI-11 展开技能列表：默认仅当前会话返回；可选目录声明分受管/导入两组（标明声明非注入）", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const grouped = {
    ...base,
    skills: {
      ...base.skills,
      declared: {
        ...base.skills.declared,
        configured: true, enabled: true, managedRoot: "/managed/skills", importedRoot: "/imported",
        managed: [{ name: "luno-core", description: "核心", enabled: true }],
        imported: [{ name: "imported-skill", description: "导入", enabled: true }],
      },
    },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => grouped);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const openSkills = renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "展开技能列表");
  await act(async () => { await openSkills[0].props.onPress(); });
  const text = textOf(renderer.root);
  for (const heading of ["当前会话返回", "受管索引（声明，非注入）", "手动导入（声明，非注入）"]) {
    assert.ok(text.includes(heading), "缺少分组标题：" + heading);
  }
});

test("SI-07 33 项 MCP：实际总数、截断提示与列表外目标标未确认", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const names = Array.from({ length: 33 }, (_, i) => `mcp_env_s${i}`);
  const truncated = {
    ...base,
    mcp: {
      declared: {
        ...base.mcp.declared,
        servers: names.map((name, i) => ({ id: `s${i}`, name, enabled: true, transport: "http",
          hasAuth: false, providers: ["codex-cchp"], url: null })),
      },
      captured: {
        status: "captured",
        servers: names.slice(0, 32).map((name, i) => ({
          id: `s${i}`, name, provider: "codex-cchp", providers: ["codex-cchp"],
        })),
        total: 33, truncated: true, note: "捕获说明",
      },
    },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => truncated);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let text = textOf(renderer.root);
  assert.ok(text.includes("已请求追加"));
  assert.ok(text.includes("s0、s1、s2 等共 33 个"), "首屏长名单限前几项并标总数");
  assert.ok(text.includes("MCP 目标已截断"));
  assert.equal(text.includes("s32"), false, "首屏不再铺开完整长名单");
  assert.equal(text.includes("本次未追加"), false, "截断后列表外目标不能误标为本次未追加");
  await expandDetails(renderer.root, act);
  text = textOf(renderer.root);
  assert.ok(text.includes("实际追加：33 个（列表仅保留 32 个）"));
  // s0 在截断前保留列表内；s32 在列表外只能标未确认，不能标本次未追加。
  assert.ok(hasRow(text, "服务状态 s0", "已启用 · 已请求追加"));
  assert.ok(hasRow(text, "服务状态 s32", "已启用 · 未确认（列表已截断）"));
  assert.equal(text.includes("本次未追加"), false, "截断后列表外目标不能误标为本次未追加");
});

test("SI-12 UI：同规范化名不同提供方不串归属；不适用明确标注，截断后剩余标未确认", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const info = {
    ...base,
    agent: { ...base.agent, provider: "codex-cchp" },
    mcp: {
      declared: {
        ...base.mcp.declared,
        servers: [
          { id: "foo-bar", name: "mcp_env_foo_bar", enabled: true, transport: "http",
            hasAuth: false, providers: ["codex-cchp"], url: null },
          { id: "foo_bar", name: "mcp_env_foo_bar", enabled: true, transport: "http",
            hasAuth: false, providers: ["claude-cchp"], url: null },
        ],
      },
      captured: {
        status: "captured",
        servers: [{ id: "foo-bar", name: "mcp_env_foo_bar", provider: "codex-cchp", providers: ["codex-cchp"] }],
        total: 1, truncated: false, note: "捕获说明",
      },
    },
  };
  let { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => info);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let text = textOf(renderer.root);
  // 首屏只显示当前提供方适用的启用 MCP 名，不串入其它提供方专属服务。
  assert.ok(text.includes("foo-bar"));
  assert.equal(text.includes("foo_bar"), false, "不适用当前提供方的服务名不出现在首屏摘要");
  await expandDetails(renderer.root, act);
  text = textOf(renderer.root);
  // foo-bar 属于 codex-cchp 且命中捕获；foo_bar 仅属于 claude-cchp，必须标“不适用于当前提供方”。
  assert.ok(hasRow(text, "服务状态 foo-bar", "已启用 · 已请求追加"));
  assert.ok(hasRow(text, "服务状态 foo_bar", "已启用 · 不适用于当前提供方"));
  assert.equal(text.includes("本次未追加"), false, "未捕获的同名服务不能被说成本次未追加");

  // 切到 claude-cchp 后，声明范围交换：只有 foo_bar 适用并命中，foo-bar 不再标已请求追加。
  const claudeInfo = {
    ...info,
    agent: { ...info.agent, provider: "claude-cchp" },
    mcp: {
      ...info.mcp,
      captured: {
        status: "captured",
        servers: [{ id: "foo_bar", name: "mcp_env_foo_bar", provider: "claude-cchp", providers: ["claude-cchp"] }],
        total: 1, truncated: false, note: "捕获说明",
      },
    },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => claudeInfo));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const claudeFirst = textOf(renderer.root);
  assert.ok(claudeFirst.includes("foo_bar"));
  assert.equal(claudeFirst.includes("foo-bar"), false, "切换提供方后首屏不得串入旧提供方服务名");
  await expandDetails(renderer.root, act);
  text = textOf(renderer.root);
  // 两条都在：一条已请求追加、一条不适用。
  assert.ok(hasRow(text, "服务状态 foo_bar", "已启用 · 已请求追加"));
  assert.ok(hasRow(text, "服务状态 foo-bar", "已启用 · 不适用于当前提供方"));

  // 捕获缺少服务 ID/提供方归属（旧记录或异常元数据）时，即便目标名相同也只能显示未确认。
  const legacyCapture = {
    ...info,
    mcp: {
      ...info.mcp,
      captured: {
        status: "captured",
        servers: [{ id: null, name: "mcp_env_foo_bar", provider: null, providers: [] }],
        total: 1, truncated: false, note: "捕获说明",
      },
    },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => legacyCapture));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  await expandDetails(renderer.root, act);
  text = textOf(renderer.root);
  assert.ok(hasRow(text, "服务状态 foo-bar", "已启用 · 未确认"));
});

test("SI-12b 未捕获 + 不适用：已知提供方不在声明范围时优先显示不适用，不显示注入未确认", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const info = {
    ...base,
    agent: { ...base.agent, provider: "codex-cchp" },
    mcp: {
      declared: {
        ...base.mcp.declared,
        servers: [
          { id: "onlyboxes", name: "mcp_env_onlyboxes", enabled: true, transport: "http",
            hasAuth: false, providers: ["codex-cchp"], url: null },
          { id: "claude-only", name: "mcp_env_claude_only", enabled: true, transport: "http",
            hasAuth: false, providers: ["claude-cchp"], url: null },
        ],
      },
      captured: { status: "unverified", servers: [], total: null, truncated: false, note: "尚未捕获" },
    },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => info);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  await expandDetails(renderer.root, act);
  const text = textOf(renderer.root);
  assert.ok(hasRow(text, "服务状态 claude-only", "已启用 · 不适用于当前提供方"));
  assert.ok(hasRow(text, "服务状态 onlyboxes", "已启用 · 注入未确认"));
});

test("MCP 未知提供方不猜服务名，只标配置维度与数量；详情保留完整服务状态", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const unknown = {
    ...base,
    agent: { ...base.agent, provider: null },
    mcp: {
      ...base.mcp,
      declared: {
        ...base.mcp.declared,
        servers: [
          { id: "alpha", name: "mcp_env_alpha", enabled: true, transport: "http",
            hasAuth: false, providers: ["codex-cchp"], url: null },
          { id: "beta", name: "mcp_env_beta", enabled: true, transport: "http",
            hasAuth: false, providers: ["claude-cchp"], url: null },
        ],
      },
    },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => unknown);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const text = textOf(renderer.root);
  assert.ok(text.includes("提供方未确认 · 配置已启用 2 个"));
  assert.equal(text.includes("alpha"), false, "未知提供方不猜服务名");
  assert.equal(text.includes("beta"), false, "未知提供方不猜服务名");
  await expandDetails(renderer.root, act);
  const expanded = textOf(renderer.root);
  assert.ok(hasRow(expanded, "服务状态 alpha", "已启用 · 未确认"));
  assert.ok(hasRow(expanded, "服务状态 beta", "已启用 · 未确认"));
});

test("SI-05 工具四层口径：仅声明、全局开但提供方关、无打开记录、打开能力关闭", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  // 1) Strategy object exists but empty: only "已声明"; no zero disabled list; no opening record.
  const declaredOnly = {
    ...base,
    daemon: {
      ...base.daemon,
      tools: { enabled: true, groups: {} },
      providerToolPolicy: { provider: "codex-cchp", declared: true, enabled: null, disabledTools: null, note: "仅声明策略。" },
      openingCapabilities: { ...base.daemon.openingCapabilities, status: "unverified", tools: null, disabledTools: null },
    },
  };
  let { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => declaredOnly);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let text = textOf(renderer.root);
  assert.ok(text.includes("已启用"));
  assert.equal(text.includes("配置开关"), false, "工具开关行收进详情避免与提供方状态冲突");
  await expandDetails(renderer.root, act);
  text = textOf(renderer.root);
  assert.ok(hasRow(text, "配置开关", "已启用"));
  assert.ok(hasRow(text, "提供方策略", "已声明"));
  assert.ok(hasRow(text, "打开时支持", "尚未捕获"));
  assert.equal(text.includes("无禁用项"), false, "策略禁用项未列出时不显示无禁用项");

  // 2) Global enabled but provider disabled; opening capabilities disabled.
  const providerOff = {
    ...base,
    daemon: {
      ...base.daemon,
      tools: { enabled: true, groups: {} },
      providerToolPolicy: { provider: "codex-cchp", declared: true, enabled: false, disabledTools: [], note: "提供方关闭。" },
      openingCapabilities: { ...base.daemon.openingCapabilities, status: "captured", tools: false, disabledTools: [], appendSystemPrompt: false, mcpServers: false },
    },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => providerOff));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(renderer.root);
  assert.ok(text.includes("已关闭"), "提供方禁用时总状态为已关闭");
  assert.equal(text.includes("配置开关"), false);
  await expandDetails(renderer.root, act);
  text = textOf(renderer.root);
  assert.ok(hasRow(text, "配置开关", "已启用"));
  assert.ok(hasRow(text, "提供方策略", "已声明关闭"));
  assert.ok(hasRow(text, "打开时支持", "不支持工具 · 无禁用项"));
});

test("SI-06 展开详情失败态不渲染默认零/空；成功空态才显示 0/无", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const failed = {
    ...base,
    agent: { ...base.agent, ok: false, error: "agent_read_failed", model: null, modeId: null, workspaceId: null },
    prompt: { ...base.prompt, ok: false, error: "config_read_failed", roleMatch: "unverified", roleName: null, profile: null, profilesError: "config_read_failed" },
    skills: {
      declared: { ...base.skills.declared, ok: false, error: "skills_root_unreadable", managed: [], imported: [] },
      live: { ...base.skills.live, ok: false, error: "commands_read_failed", total: 0, skills: [], commands: [] },
    },
    mcp: {
      declared: { ...base.mcp.declared, ok: false, error: "mcp_unavailable", servers: [] },
      captured: { status: "unverified", servers: [], total: null, truncated: false, note: "未捕获说明" },
    },
    daemon: { ...base.daemon, ok: false, error: "config_read_failed" },
    provider: { ...base.provider, ok: false, error: "providers_read_failed", catalog: null, capabilities: null },
    contributions: { ...base.contributions, status: "unverified", capturedAt: null, matched: null, contextMatches: null,
      appendSystemPrompt: [], totalPrompt: 0, mcpServers: [], totalMcpServers: 0, tools: [], totalTools: 0, truncated: false },
  };
  let { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => failed);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let openDetails = renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "展开高级详情");
  await act(async () => { await openDetails[0].props.onPress(); });
  let text = textOf(renderer.root);
  assert.ok(text.includes("暂未验证"));
  for (const zero of ["总数 0", "技能命令 0 条", "命令 0 条", "成功 · 技能命令"]) {
    assert.equal(text.includes(zero), false, "失败详情不应渲染确定零：" + zero);
  }

  // Successful empty case may show 0 / 无.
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
    contributions: { ...base.contributions, tools: [], totalTools: 0, mcpServers: [], totalMcpServers: 0 },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => empty));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  openDetails = renderer.root.findAll((node) => node.type === "Pressable"
    && node.props.accessibilityLabel === "展开高级详情");
  await act(async () => { await openDetails[0].props.onPress(); });
  text = textOf(renderer.root);
  assert.ok(text.includes("成功 · 技能命令 0 条 / 命令 0 条"));
  assert.ok(text.includes("总数 0"));
  assert.ok(text.includes("本次未追加"));
});

test("真实链路：官方 API 输入 → 采集器 → schema → UI（两种 provider 切换、同名不串归属、配置变动、超过 32 项）", async (t) => {
  const { collectSessionInfo, createContributionTracker, snapshotRequestForCapture, snapshotResultForCapture } =
    await import("../server/session-info.ts");
  const { applySetupDetailed } = await import("../server/context.ts");
  const { serverName } = await import("../server/config.ts");
  const { sessionInfoSchema } = await import("../shared/session-info.ts");
  const { module } = await loadModule(t, "client/session-info.tsx");

  const checkout = await mkdtemp(join(tmpdir(), "paseo-ui-checkout-"));
  t.after(() => rm(checkout, { recursive: true, force: true }));
  await mkdir(join(checkout, "subagents"), { recursive: true });
  const promptBody = "你是编码实施，负责代码。\n正文\n";
  await writeFile(join(checkout, "subagents", "IMPLEMENT.md"), promptBody);
  const wrapped = `受管会话角色：编码实施。\n\n${promptBody}`;

  const specs = [
    { id: "foo-bar", enabled: true, providers: ["codex-cchp"], transport: "http", args: [],
      tokenHeader: "Authorization", tokenPrefix: "", url: "https://example.invalid/codex" },
    { id: "foo_bar", enabled: true, providers: ["claude-cchp"], transport: "http", args: [],
      tokenHeader: "Authorization", tokenPrefix: "", url: "https://example.invalid/claude" },
    ...Array.from({ length: 32 }, (_, i) => ({
      id: `s${i}`, enabled: true, providers: ["codex-cchp", "claude-cchp"], transport: "http", args: [],
      tokenHeader: "Authorization", tokenPrefix: "", url: `https://example.invalid/s${i}`,
    })),
  ];
  const makeConfig = (servers = specs) => ({
    version: 1,
    providers: ["codex-cchp", "claude-cchp"],
    shared: {
      legacySharedEnabled: false, checkout: "", skillsRoot: "", includeSkillIndex: false,
      includeBackground: false, importedSkillsRoot: "", disabledSkills: [],
    },
    mcp: { enabled: true, bridgeEntry: "", servers },
  });
  const nameOf = (provider) => provider === "codex-cchp" ? "CCHP Codex" : "CCHP Claude";
  const paseoFor = (provider) => ({
    agents: { ref: () => ({
      refresh: async () => ({ agent: {
        id: "agent_1", title: "测试会话", provider, model: "deepseek-flash",
        currentModeId: "full-access", effectiveThinkingOptionId: "high", status: "running",
        cwd: "/tmp/work", workspaceId: "wks_1", background: false, labels: {}, archivedAt: null,
        capabilities: { supportsMcpServers: true, supportsToolInvocations: true },
        persistence: { provider, sessionId: "s1", metadata: { systemPrompt: `${wrapped}\n` } },
        runtimeInfo: { model: "deepseek-flash", modeId: "full-access", thinkingOptionId: "high" },
      } }),
      commands: async () => ({
        agentId: "agent_1", error: null,
        commands: [{ name: "luno-core", description: "核心", argumentHint: "", kind: "skill" }],
      }),
    }) },
    config: { get: async () => ({ requestId: "r", config: {
      daemon: {
        appendSystemPrompt: "私人追加正文 NOT-IN-UI",
        agentProfiles: [{
          id: "cchp-implement", name: "编码实施", provider,
          model: "deepseek-flash", modeId: "full-access", systemPrompt: wrapped,
        }],
        mcp: { enabled: true, injectIntoAgents: true },
        tools: { enabled: true, groups: { orchestration: true } },
        providers: {},
      },
    } }) },
    providers: { snapshot: async () => ({ entries: [{
      provider, status: "ready", enabled: true, source: "custom", label: nameOf(provider),
      models: [{ id: "deepseek-flash" }], modes: [{ id: "full-access" }],
      defaultModeId: "full-access", launchWrap: true,
    }] }) },
  });
  const declaredMcp = (servers) => servers.map((spec) => ({
    id: spec.id, name: serverName(spec.id), enabled: spec.enabled, transport: spec.transport,
    hasAuth: false, providers: [...spec.providers], url: spec.url,
  }));
  const requestFor = (provider, overrides = {}) => ({
    agentId: "agent_1", workspaceId: "wks_1", provider, cwd: "/tmp/work",
    reason: "create", purpose: "interactive", title: null, background: false, labels: {}, metadata: {},
    capabilities: { tools: true, disabledTools: [], appendSystemPrompt: true, mcpServers: true },
    appendSystemPrompt: [], tools: [], env: {}, mcpServers: {},
    ...overrides,
  });
  const tracker = createContributionTracker();
  const openAndCollect = async (provider, servers = specs, overrides = {}) => {
    const config = makeConfig(servers);
    const request = requestFor(provider, overrides);
    const before = snapshotRequestForCapture(request);
    const applied = await applySetupDetailed(config, request, async () => undefined);
    const after = snapshotResultForCapture(applied.request, applied.mcp);
    tracker.capture(request, before, after, true);
    const info = await collectSessionInfo(paseoFor(provider), "agent_1", {
      checkout, skills: null, mcpServers: declaredMcp(servers), tracker,
      settings: { configured: true, available: true, error: null },
    });
    const parsed = sessionInfoSchema.safeParse(info);
    assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues ?? []));
    return { info, applied };
  };
  // 1) codex-cchp：34 条声明中适用 33 条，捕获列表截断到 32；同名 foo_bar 不适用。
  const codex = await openAndCollect("codex-cchp");
  assert.equal(codex.applied.mcp.length, 33);
  assert.equal(codex.applied.mcp[0].id, "foo-bar");
  assert.equal(codex.info.mcp.captured.total, 33);
  assert.equal(codex.info.mcp.captured.servers.length, 32);
  assert.equal(codex.info.mcp.captured.truncated, true);
  assert.equal(codex.info.mcp.captured.servers[0].id, "foo-bar");
  let mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => codex.info);
  await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let text = textOf(mounted.renderer.root);
  assert.ok(text.includes("已请求追加"));
  assert.ok(text.includes("已匹配"));
  assert.equal(text.includes("基本匹配"), false);
  // 首屏只列当前 provider 适用服务的前几项并标总数；foo_bar 属 claude-cchp，不得串入。
  assert.ok(text.includes("foo-bar、s0、s1 等共 33 个"));
  assert.equal(text.includes("foo_bar"), false, "codex 首屏不得出现 claude 专属服务");
  assert.equal(text.includes("s31"), false, "首屏长名单截断，不铺开完整服务名");
  assert.ok(text.includes("MCP 目标已截断"));
  for (const hidden of ["NOT-IN-UI", "sha256", "2026-", "cchp-implement", "provider catalog"]) {
    assert.equal(text.includes(hidden), false, "首屏不应出现：" + hidden);
  }
  await expandDetails(mounted.renderer.root, mounted.act);
  text = textOf(mounted.renderer.root);
  assert.ok(text.includes("实际追加：33 个（列表仅保留 32 个）"));
  assert.ok(hasRow(text, "服务状态 foo-bar", "已启用 · 已请求追加"));
  assert.ok(hasRow(text, "服务状态 foo_bar", "已启用 · 不适用于当前提供方"));
  assert.ok(hasRow(text, "服务状态 s31", "已启用 · 未确认（列表已截断）"));

  // 2) provider 切换为 claude-cchp：同一规范化名归属换成 foo_bar，旧 foo-bar 不适用。
  assert.equal(tracker.read("agent_1", { provider: "claude-cchp", workspaceId: "wks_1" }).contextMatches, false);
  const claude = await openAndCollect("claude-cchp");
  assert.equal(claude.applied.mcp.length, 33);
  assert.equal(claude.info.mcp.captured.total, 33);
  assert.equal(claude.info.mcp.captured.servers[0].id, "foo_bar");
  mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => claude.info);
  await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(mounted.renderer.root);
  assert.ok(text.includes("foo_bar、s0、s1 等共 33 个"));
  assert.equal(text.includes("foo-bar"), false, "claude 首屏不得出现 codex 专属服务");
  await expandDetails(mounted.renderer.root, mounted.act);
  text = textOf(mounted.renderer.root);
  assert.ok(hasRow(text, "服务状态 foo_bar", "已启用 · 已请求追加"));
  assert.ok(hasRow(text, "服务状态 foo-bar", "已启用 · 不适用于当前提供方"));
  assert.ok(hasRow(text, "服务状态 s31", "已启用 · 未确认（列表已截断）"));

  // 3) 配置变动：关闭 foo_bar 后 claude 只剩 32 项、不再截断，foo_bar 显示已停用。
  const changed = specs.map((spec) => spec.id === "foo_bar" ? { ...spec, enabled: false } : spec);
  const claudeChanged = await openAndCollect("claude-cchp", changed);
  assert.equal(claudeChanged.applied.mcp.length, 32);
  assert.equal(claudeChanged.info.mcp.captured.total, 32);
  assert.equal(claudeChanged.info.mcp.captured.truncated, false);
  mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => claudeChanged.info);
  await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(mounted.renderer.root);
  assert.ok(text.includes("s0、s1、s2 等共 32 个"));
  assert.equal(text.includes("foo_bar"), false, "停用服务不进启用名摘要");
  await expandDetails(mounted.renderer.root, mounted.act);
  text = textOf(mounted.renderer.root);
  assert.ok(hasRow(text, "服务状态 foo_bar", "已停用"));
  assert.ok(hasRow(text, "服务状态 s31", "已启用 · 已请求追加"));
  assert.equal(text.includes("未确认（列表已截断）"), false);

  // 4) SI-12a 请求已有同名目标被覆盖：覆盖后的服务计入贡献，原有无关目标不计入。
  const withExisting = await openAndCollect("codex-cchp", specs, {
    mcpServers: {
      mcp_env_foo_bar: { type: "http", url: "https://existing.invalid/foo" },
      mcp_env_keep: { type: "http", url: "https://existing.invalid/keep" },
    },
  });
  assert.equal(withExisting.applied.mcp.length, 33);
  assert.equal(withExisting.info.mcp.captured.total, 33);
  assert.equal(withExisting.info.contributions.totalMcpServers, 33);
  assert.equal(withExisting.info.mcp.captured.servers[0].id, "foo-bar");
  assert.equal(withExisting.info.mcp.captured.servers.some((item) => item.name === "mcp_env_keep"), false,
    "未被插件写入的原请求目标不得算作本插件贡献");
  mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => withExisting.info);
  await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  await expandDetails(mounted.renderer.root, mounted.act);
  text = textOf(mounted.renderer.root);
  assert.ok(text.includes("实际追加：33 个（列表仅保留 32 个）"));
  assert.ok(hasRow(text, "服务状态 foo-bar", "已启用 · 已请求追加"));
  assert.ok(hasRow(text, "服务状态 s31", "已启用 · 未确认（列表已截断）"));
  assert.equal(text.includes("服务状态 s32"), false, "未声明的 s32 不应出现状态行");
});

test("入口同时注册设置页、会话信息胶囊与原生标签页，清理函数全部调用", async (t) => {
  const { module } = await loadModule(t, "index.client.tsx", ["index.client.tsx", "client/session-info.tsx", "shared/session-info.ts", "client/settings.tsx", "client/save.ts", "shared/metadata.ts", "shared/settings.ts"]);
  const removed = [];
  const client = {
    addSettingsScreen: (item) => { removed.push("settings:" + item.id); return () => removed.push("stop-settings"); },
    addComposerPillItem: (item) => { removed.push("pill:" + item.id); return () => removed.push("stop-pill"); },
    addAgentPanel: (item) => {
      removed.push("panel:" + item.id + ":" + item.title + ":" + item.icon + ":" + item.minWidth + ":" + (item.Component?.name === "SessionInfoNativePanel"));
      return () => removed.push("stop-panel");
    },
  };
  const cleanup = module.default(client);
  assert.deepEqual(removed, [
    "settings:paseo-agent-setup", "pill:current-session-info",
    "panel:current-session-info:当前会话信息:Info:320:true",
  ]);
  cleanup();
  assert.deepEqual(removed.slice(3).sort(), ["stop-panel", "stop-pill", "stop-settings"]);
  });
