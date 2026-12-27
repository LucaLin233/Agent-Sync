// 组件级夹具：转译真实 client/session-info.tsx，用 React Native / Paseo UI 薄桩验证胶囊、
// 桌面 popover 与紧凑底部面板的四区首屏、异常置顶、失败/成功空/非空和暗色配色。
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
      status: "running", cwd: "/tmp/work", createdAt: "2026-12-27T10:30:00.000Z",
      contextUsage: { usedTokens: 12000, maxTokens: 128000 },
      workspaceId: "wks_1", background: false,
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

function hasRow(text, label, value) {
  return text.includes(label + "\n" + value);
}

function localStamp(iso) {
  const date = new Date(Date.parse(iso));
  const pad = (value) => String(value).padStart(2, "0");
  return String(date.getFullYear()) + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate())
    + " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

function chipsOf(root, testID) {
  const card = root.findAll((node) => node.type === "View" && node.props.testID === testID)[0];
  assert.ok(card, "缺少卡片：" + testID);
  return card.findAll((node) => node.type === "Text").map((node) => {
    const flat = (value) => typeof value === "string" ? value : Array.isArray(value) ? value.map(flat).join("") : "";
    return flat(node.props.children);
  });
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
  await render({ compact: false, platform: "web" });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.intent, "reveal");
  await render({ compact: true, platform: "ios" });
  assert.equal(opened, module.SessionInfoPanel, "紧凑窄屏保持宿主底部弹层");
  assert.equal(calls.length, 2);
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
  assert.ok(text.includes("会话概览"));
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

test("四区首屏：概览、技能名、MCP 停用项、原生工具分组；无详情入口与模型/思考档", async (t) => {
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
    },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => info);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const text = textOf(renderer.root);
  for (const expected of [
    "当前会话信息", "会话概览", "当前角色", "编码实施", "已匹配",
    "会话状态", "运行中", "工作目录", "/tmp/work", "创建时间", localStamp("2026-12-27T10:30:00.000Z"),
    "上下文占用", "已用 12,000 / 128,000 Token（9%）",
    "技能 · 1 个", "luno-core",
    "MCP 服务 · 配置", "onlyboxes · 已启用", "exa · 已停用",
    "原生工具 · 配置", "会话派发 · 已启用", "定时任务与心跳 · 已停用", "浏览器 · 已启用",
  ]) {
    assert.ok(text.includes(expected), "缺少：" + expected + "\n" + text);
  }
  for (const hidden of [
    "展开高级详情", "收起高级详情", "诊断与细节", "模型", "思考档", "deepseek-flash", "high",
    "服务商", "提供方", "内部", "sha256", "cchp-implement", "claude-only", "claude-cchp",
    "角色提示词", "会话摘要", "展开技能列表", "技能数量", "部分停用", "仅表示配置启停",
    "以上为配置启停", "目录声明", "已发现", "编排", "变更请求",
  ]) {
    assert.equal(text.includes(hidden), false, "首屏不应出现：" + hidden + "\n" + text);
  }
  const cardOrder = renderer.root
    .findAll((node) => node.type === "View" && typeof node.props.testID === "string" && node.props.testID.startsWith("card-"))
    .map((node) => node.props.testID);
  assert.deepEqual(cardOrder, ["card-overview", "card-grid", "card-skills", "card-mcp", "card-tools"]);
  const scroll = renderer.root.findAll((node) => node.type === "ScrollView");
  assert.equal(scroll.length, 1);
  assert.equal(scroll[0].props.style.backgroundColor, DARK.colors.surface0);
  assert.equal(scroll[0].props.contentContainerStyle.padding, 16);
  for (const node of renderer.root.findAll((item) => item.type === "Text")) {
    assert.ok(node.props.style?.color, "Text 缺少颜色");
  }
  const grid = renderer.root.findAll((node) => node.type === "View" && node.props.testID === "card-grid")[0];
  assert.equal(grid.props.style.flexWrap, "wrap");
  assert.equal(grid.props.style.flexDirection, "row");
  assert.equal(grid.props.style.alignItems, "flex-start", "卡片顶部对齐，17 个技能不撑高其它卡片");
  for (const testID of ["card-skills", "card-mcp", "card-tools"]) {
    const card = renderer.root.findAll((node) => node.type === "View" && node.props.testID === testID)[0];
    assert.equal(card.props.style.flexBasis, 300, "宽屏等分横向空间：" + testID);
    assert.equal(card.props.style.flexShrink, 1, "窄于 300 时可缩：" + testID);
    assert.equal(card.props.style.flexGrow, 1);
    assert.equal(card.props.style.maxWidth, "100%");
    assert.equal(card.props.style.minWidth, 0);
  }
});

test("上下文占用缺失时省略行；创建时间缺失时显示未提供；不展示模型与思考档", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const info = {
    ...base,
    agent: { ...base.agent, createdAt: null, contextUsage: null, model: null, thinkingOptionId: null, provider: null },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => info);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const text = textOf(renderer.root);
  assert.ok(text.includes("创建时间\n未提供"));
  assert.equal(text.includes("上下文占用"), false, "无可靠占用时省略而非显示 0");
  assert.equal(text.includes("模型"), false);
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
    const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => info);
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    const text = textOf(renderer.root);
    const overview = renderer.root.findAll((node) => node.type === "View" && node.props.testID === "card-overview")[0];
    assert.equal(overview.findAll((node) => node.type === "Text" && node.props.children === variant.label)
      .some((node) => node.props.style?.color === variant.color), true, variant.label + " 颜色不匹配");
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
  let { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => mixed);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let text = textOf(renderer.root);
  assert.ok(text.includes("角色配置与当前部署不一致。"));
  assert.equal(text.includes("需要留意"), false);

  const failed = {
    ...base,
    prompt: { ...base.prompt, ok: false, error: "config_read_failed", roleMatch: "unverified",
      profile: null, profilesError: "config_read_failed" },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => failed));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(renderer.root);
  assert.ok(text.includes("暂未验证"));
  assert.equal(text.split("角色提示词暂未验证。").length - 1, 1, "失败短提示只出现一次");
  assert.equal(text.includes("角色配置暂未验证。"), false, "角色整体失败不重复配置告警");
});

test("异常置顶且不折叠；失败不显示确定零，成功空态才显示 0 个/无", async (t) => {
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
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => failed);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let text = textOf(renderer.root);
  assert.ok(text.includes("需要留意"));
  assert.ok(text.indexOf("需要留意") < text.indexOf("会话概览"), "异常应排在其它卡片前");
  for (const expected of [
    "会话基础：无法读取当前会话", "基础配置：读取失败", "MCP 服务：配置暂未确认",
    "技能：当前会话命令读取失败", "提供方：信息读取失败",
  ]) assert.ok(text.includes(expected), "缺少异常：" + expected);
  assert.equal(text.split("MCP 服务：配置暂未确认").length - 1, 1, "MCP 失败只告警一次");
  assert.equal(text.includes("配置暂未确认。"), false, "卡片不重复失败提示");
  assert.equal(text.includes("技能暂未读取"), false, "技能失败不重复告警");
  assert.equal(text.includes("0 个"), false, "失败不显示确定零");
  assert.equal(text.includes("未配置 MCP 服务"), false);
  assert.equal(text.includes("未声明 MCP 服务"), false);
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
  const mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => empty);
  await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(mounted.renderer.root);
  assert.ok(text.includes("技能 · 0 个"));
  assert.ok(text.includes("暂无技能。"));
  assert.ok(text.includes("未配置 MCP 服务。"));
  assert.ok(text.includes("未声明工具分类。"));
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
  let { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => codex);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let text = textOf(renderer.root);
  assert.ok(text.includes("MCP 服务 · 配置"));
  assert.ok(text.includes("onlyboxes · 已启用"));
  assert.ok(text.includes("exa · 已停用"));
  assert.equal(text.includes("claude-only"), false, "不得串入其它 provider 专属服务");
  assert.equal(text.includes("以下仅列当前会话适用的服务"), false, "正常不重复说明");
  assert.equal(text.includes("仅表示配置启停"), false, "正常不重复技术说明");
  assert.equal(text.includes("部分停用"), false, "正常停用项不重复徽标或告警");
  const mcpCard = renderer.root.findAll((node) => node.type === "View" && node.props.testID === "card-mcp")[0];
  assert.ok(mcpCard.findAll((node) => node.props.style?.flexWrap === "wrap").length > 0, "MCP 标签应换行");

  const claude = {
    ...codex,
    agent: { ...codex.agent, provider: "claude-cchp" },
    mcp: { ...codex.mcp, captured: { status: "captured", servers: [{ id: "claude-only", name: "mcp_env_claude_only", provider: "claude-cchp", providers: ["claude-cchp"] }], total: 1, truncated: false, note: "" } },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => claude));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(renderer.root);
  assert.ok(text.includes("claude-only · 已启用"));
  assert.equal(text.includes("onlyboxes"), false, "切换 provider 后不得串入旧服务");
  assert.equal(text.includes("exa"), false);

  const unknown = {
    ...codex,
    agent: { ...codex.agent, provider: null },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => unknown));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(renderer.root);
  assert.ok(text.includes("MCP 服务 · 配置"));
  assert.ok(text.includes("提供方未确认，暂不列出服务名。"));
  assert.equal(text.includes("已启用 1 个"), false, "未知提供方不重复计数");
  assert.equal(text.includes("onlyboxes"), false, "未知提供方不猜服务名");

  const failed = {
    ...codex,
    mcp: {
      declared: { ...codex.mcp.declared, ok: false, error: "settings_read_failed", servers: [] },
      captured: { status: "unverified", servers: [], total: null, truncated: false, note: "" },
    },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => failed));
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
  let { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => truncated);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.ok(textOf(renderer.root).includes("本次会话注入清单已截断。"));
  const uncaptured = {
    ...base,
    mcp: { ...base.mcp, captured: { status: "unverified", servers: [], total: null, truncated: false, note: "" } },
  };
  ({ renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => uncaptured));
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.ok(textOf(renderer.root).includes("本次会话注入尚未确认。"));
});

test("原生工具日常分类：正常不重复徽标；总开关/策略/打开限制时分类灰显并说明", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const mount = async (daemon) => {
    const info = { ...base, daemon: { ...base.daemon, ...daemon } };
    const mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => info);
    await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    return mounted.renderer.root;
  };
  const chipColor = (root, label) => {
    const card = root.findAll((node) => node.type === "View" && node.props.testID === "card-tools")[0];
    const textNode = card.findAll((node) => node.type === "Text" && node.props.children === label)[0];
    assert.ok(textNode, "缺少工具标签：" + label);
    return textNode.props.style?.color;
  };

  const normal = await mount({
    tools: { enabled: true, groups: { orchestration: true, schedules: false, changeRequests: true, browser: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: false, enabled: null, disabledTools: null, note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, tools: true, disabledTools: [] },
  });
  let text = textOf(normal);
  assert.ok(text.includes("原生工具 · 配置"));
  for (const label of ["会话派发 · 已启用", "定时任务与心跳 · 已停用", "PR 跟踪 · 已启用", "浏览器 · 已启用"]) {
    assert.ok(text.includes(label), "缺少工具标签：" + label);
  }
  assert.equal(text.includes("配置总开关"), false, "正常不重复总开关行");
  assert.equal(text.includes("以上为配置启停"), false, "正常不重复技术说明");
  assert.equal(chipColor(normal, "会话派发 · 已启用"), DARK.colors.statusSuccess);
  assert.equal(chipColor(normal, "定时任务与心跳 · 已停用"), DARK.colors.foregroundMuted);
  assert.equal(normal.findAll((node) => node.type === "Text" && node.props.children === "已启用").length, 0,
    "正常不显示独立已启用徽标");

  const globalOff = await mount({
    tools: { enabled: false, groups: { orchestration: true, schedules: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: false, enabled: null, disabledTools: null, note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, tools: true, disabledTools: [] },
  });
  text = textOf(globalOff);
  assert.ok(text.includes("受配置总开关限制，以下分类未启用。"));
  assert.ok(text.includes("会话派发 · 已停用"));
  assert.ok(text.includes("定时任务与心跳 · 已停用"));
  assert.equal(text.includes("会话派发 · 已启用"), false);
  assert.equal(chipColor(globalOff, "会话派发 · 已停用"), DARK.colors.foregroundMuted);

  const policyOff = await mount({
    tools: { enabled: true, groups: { orchestration: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: true, enabled: false, disabledTools: ["shell"], note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, tools: true, disabledTools: [] },
  });
  text = textOf(policyOff);
  assert.ok(text.includes("受提供方策略限制，以下分类未启用。"));
  assert.ok(text.includes("会话派发 · 已停用"));
  assert.equal(text.includes("会话派发 · 已启用"), false);
  assert.equal(chipColor(policyOff, "会话派发 · 已停用"), DARK.colors.foregroundMuted);

  const bothOff = await mount({
    tools: { enabled: false, groups: { orchestration: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: true, enabled: false, disabledTools: ["shell"], note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, tools: true, disabledTools: [] },
  });
  text = textOf(bothOff);
  assert.ok(text.includes("受总开关和提供方策略限制，以下分类未启用。"));
  assert.ok(text.includes("会话派发 · 已停用"));

  const openingOff = await mount({
    tools: { enabled: true, groups: { orchestration: true, browser: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: true, enabled: true, disabledTools: [], note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, tools: false, disabledTools: [] },
  });
  const openingCard = openingOff.findAll((node) => node.type === "View" && node.props.testID === "card-tools")[0];
  text = textOf(openingCard);
  assert.ok(text.includes("当前打开不支持工具，以下分类未生效。"));
  assert.ok(text.includes("会话派发 · 已停用"));
  assert.ok(text.includes("浏览器 · 已停用"));
  assert.equal(text.includes("· 已启用"), false, "打开明确不支持时不得称启用");
  assert.equal(chipColor(openingOff, "浏览器 · 已停用"), DARK.colors.foregroundMuted);

  const partial = await mount({
    tools: { enabled: true, groups: { orchestration: true, browser: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: true, enabled: true, disabledTools: ["shell"], note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, tools: true, disabledTools: ["tool_x"] },
  });
  text = textOf(partial);
  assert.ok(text.includes("已停用工具：shell、tool_x。"));
  assert.equal(text.includes("配置总开关"), false);

  const unknownTools = await mount({
    tools: { enabled: null, groups: { orchestration: true } },
    providerToolPolicy: { provider: "codex-cchp", declared: false, enabled: null, disabledTools: null, note: "" },
    openingCapabilities: { ...base.daemon.openingCapabilities, status: "unverified", tools: null, disabledTools: null },
  });
  const unknownCard = unknownTools.findAll((node) => node.type === "View" && node.props.testID === "card-tools")[0];
  text = textOf(unknownCard);
  assert.ok(text.includes("当前会话的工具能力尚未确认。"));
  assert.equal(text.includes("· 已启用"), false, "未知不猜已启用");
  assert.ok(text.includes("会话派发 · 未确认"), "未知分组标未确认");
  assert.equal(chipColor(unknownTools, "会话派发 · 未确认"), DARK.colors.foregroundMuted);
});

test("技能标题带数量、只列实时技能并紧凑换行；目录声明与已发现徽标不再出现", async (t) => {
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
        skills: [{ name: "luno-core", description: "" }, { name: "paseo-plugin", description: "" }, { name: "very-long-skill-name-for-wrap-check", description: "" }],
      },
    },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => many);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const text = textOf(renderer.root);
  for (const name of ["luno-core", "paseo-plugin", "very-long-skill-name-for-wrap-check"]) {
    assert.ok(text.includes(name), "默认应展示技能名：" + name);
  }
  assert.ok(text.includes("技能 · 3 个"));
  assert.equal(text.includes("技能数量"), false, "数量只在标题出现一次");
  assert.equal(text.includes("已发现"), false, "正常不显示已发现徽标");
  assert.equal(text.includes("目录声明"), false, "正常不显示目录声明");
  assert.equal(text.includes("declared-skill"), false, "只列实时技能");
  assert.equal(text.includes("imported-skill"), false, "只列实时技能");
  const skillsCard = renderer.root.findAll((node) => node.type === "View" && node.props.testID === "card-skills")[0];
  assert.ok(skillsCard.findAll((node) => node.props.style?.flexWrap === "wrap").length > 0, "技能标签应换行");
});

test("创建时间按设备本地年月日时分显示，跨时区稳定", async (t) => {
  const previous = process.env.TZ;
  const readCreated = async (tz) => {
    process.env.TZ = tz;
    const { module } = await loadModule(t, "client/session-info.tsx");
    const mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => sampleInfo());
    await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    const text = textOf(mounted.renderer.root);
    const line = text.split("\n").findIndex((value) => value === "创建时间");
    assert.ok(line >= 0, "缺少创建时间行");
    return text.split("\n")[line + 1];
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

test("17 个技能长列表在宽窄屏均可用：卡片可缩、顶部对齐、标签换行不溢出", async (t) => {
  const { module } = await loadModule(t, "client/session-info.tsx");
  const base = sampleInfo();
  const names = Array.from({ length: 17 }, (_, index) => "skill-" + String(index + 1) + (index === 0 ? "-very-long-name-for-narrow-width-check" : ""));
  const many = {
    ...base,
    skills: {
      ...base.skills,
      live: {
        ...base.skills.live,
        total: 17,
        skills: names.map((name) => ({ name, description: "" })),
      },
    },
  };
  const { renderer, act } = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => many);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  const text = textOf(renderer.root);
  assert.ok(text.includes("技能 · 17 个"));
  for (const name of names) assert.ok(text.includes(name), "缺少技能：" + name);
  const grid = renderer.root.findAll((node) => node.type === "View" && node.props.testID === "card-grid")[0];
  assert.equal(grid.props.style.alignItems, "flex-start");
  for (const testID of ["card-skills", "card-mcp", "card-tools"]) {
    const card = renderer.root.findAll((node) => node.type === "View" && node.props.testID === testID)[0];
    assert.equal(card.props.style.flexShrink, 1);
    assert.equal(card.props.style.maxWidth, "100%");
  }
  const skillsCard = renderer.root.findAll((node) => node.type === "View" && node.props.testID === "card-skills")[0];
  assert.ok(skillsCard.findAll((node) => node.props.style?.flexWrap === "wrap").length > 0, "17 个技能标签应换行");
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
  assert.ok(errText.includes("会话概览"));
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
  const promptBody = "你是编码实施，负责代码。\n正文\n";
  await writeFile(join(checkout, "subagents", "IMPLEMENT.md"), promptBody);
  const wrapped = `受管会话角色：编码实施。\n\n${promptBody}`;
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
          { name: "luno-core", description: "核心", argumentHint: "", kind: "skill" },
          { name: "paseo-plugin", description: "插件", argumentHint: "", kind: "skill" },
        ],
      }),
    }) },
    config: { get: async () => ({ requestId: "r", config: { daemon: {
      appendSystemPrompt: "私人追加正文 NOT-IN-UI",
      agentProfiles: [{ id: "cchp-implement", name: "编码实施", provider,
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
  let mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => codex.info);
  await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  let text = textOf(mounted.renderer.root);
  assert.ok(text.includes("已匹配"));
  assert.ok(text.includes(localStamp("2026-12-27T10:30:00.000Z")));
  assert.ok(text.includes("已用 6,400 / 128,000 Token（5%）"));
  assert.ok(text.includes("luno-core"));
  assert.ok(text.includes("paseo-plugin"));
  assert.ok(text.includes("foo-bar · 已启用"));
  assert.ok(text.includes("shared · 已启用"));
  assert.equal(text.includes("foo_bar"), false, "codex 首屏不得出现 claude 专属服务");
  assert.ok(text.includes("会话派发 · 已启用"));
  assert.ok(text.includes("定时任务与心跳 · 已停用"));
  for (const hidden of ["NOT-IN-UI", "sha256", "cchp-implement", "deepseek-flash", "high"]) {
    assert.equal(text.includes(hidden), false, "首屏不应出现：" + hidden);
  }

  const claude = await collect("claude-cchp");
  assert.equal(claude.applied.mcp.length, 1, "claude 只追加启用中的 shared，停用的 foo_bar 不注入");
  mounted = await mountPanel(module.SessionInfoPanel, DEFAULT_PROPS, async () => claude.info);
  await mounted.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  text = textOf(mounted.renderer.root);
  assert.ok(text.includes("foo_bar · 已停用"), "停用服务仍显示配置启停");
  assert.ok(text.includes("shared · 已启用"));
  assert.equal(text.includes("foo-bar"), false, "切换 provider 后不得串入 codex 专属服务");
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
