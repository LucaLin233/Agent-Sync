// 组件级夹具：转译真实 client/dispatch-shortcut.tsx，核安全两步入口、唯一网关预选、多/无网关选择、
// 连点/重挂载/卸载完成重挂不重复创建、同操作复用幂等键、daemon 隔离、缺导航不新建与固定安全提示。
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
const flat = (style) => Array.isArray(style)
  ? style.reduce((merged, item) => ({ ...merged, ...flat(item) }), {})
  : (style ?? {});
export const View = host("View");
export const Text = (props) => React.createElement("Text", { ...props, style: flat(props.style) }, props.children);
export const Pressable = host("Pressable");
export const TextInput = host("TextInput");
export function useWindowDimensions() { return { width: globalThis.__DISPATCH_UI__?.width ?? 960, height: 844 }; }
export const Platform = { get OS() { return "web"; } };
`;

const CLIENT_STUB = `
const cache = new Map();
export function useRpc(contract) {
  if (!cache.has(contract.name)) {
    cache.set(contract.name, (input) => globalThis.__DISPATCH_UI__.rpc[contract.name](input));
  }
  return cache.get(contract.name);
}
export function useComposer() { return { context: "agent", setMetadata: async () => {} }; }
`;

const FILES = ["client/dispatch-shortcut.tsx", "shared/dispatch-shortcut.ts", "client/fonts/text.tsx", "client/fonts/index.ts", "client/fonts/jetbrains-mono-data.ts"];

async function loadModule(t) {
  const root = await mkdtemp(join(tmpdir(), "paseo-dispatch-ui-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await symlink(join(REPO, "node_modules"), join(root, "node_modules"), "dir");
  for (const file of FILES) {
    const source = await readFile(join(REPO, file), "utf8");
    const output = ts.transpileModule(source, {
      fileName: file,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    const target = join(root, file.replace(/\.tsx?$/, ".js"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, output);
  }
  await mkdir(join(root, "stubs"), { recursive: true });
  await writeFile(join(root, "stubs", "react-native.js"), RN_STUB);
  await writeFile(join(root, "stubs", "plugin-client.js"), CLIENT_STUB);
  const hook = `
export async function resolve(specifier, context, next) {
  if (specifier === "react-native") return next(${JSON.stringify(pathToFileURL(join(root, "stubs", "react-native.js")).href)}, context);
  if (specifier === "@getpaseo/plugin/client") return next(${JSON.stringify(pathToFileURL(join(root, "stubs", "plugin-client.js")).href)}, context);
  try { return await next(specifier, context); }
  catch (error) {
    if (specifier.startsWith(".") && !/\\.[cm]?[jt]sx?$/.test(specifier)) return next(specifier + ".js", context);
    throw error;
  }
}`;
  register(`data:text/javascript,${encodeURIComponent(hook)}`);
  const module = await import(pathToFileURL(join(root, "client/dispatch-shortcut.js")).href);
  return module;
}

const CANDIDATE = {
  gateway: "cchp", provider: "codex-cchp", profileId: "cchp-dispatch", profileName: "总控调度 · CCHP",
  config: { provider: "codex-cchp/gpt-6.3-astra", modeId: "full-access", systemPrompt: "受管正文" },
};
const SECOND = {
  gateway: "cch", provider: "codex-cch", profileId: "cch-dispatch", profileName: "总控调度 · CCH",
  config: { provider: "codex-cch/gpt-6.3-astra", modeId: "full-access", systemPrompt: "受管正文" },
};
const THEME = {
  colors: {
    surface0: "#111", surface1: "#222", surface2: "#333", border: "#444",
    foreground: "#fff", foregroundMuted: "#aaa", accent: "#88f", accentForeground: "#000",
    statusSuccess: "#4c8", statusWarning: "#fc4", statusDanger: "#f66",
  },
};
const LAYOUT = { compact: false, platform: "web" };

let workspaceSeq = 0;
function setup({ rpcResult, createImpl, navigation, hostId = "h" } = {}) {
  const creates = [];
  const opened = [];
  let closed = 0;
  const workspaces = new Map();
  workspaceSeq += 1;
  const workspaceId = `wks_${workspaceSeq}`;
  globalThis.__DISPATCH_UI__ = {
    rpc: { "dispatch-shortcut": async () => { if (rpcResult instanceof Error) throw rpcResult; return rpcResult; } },
  };
  const paseo = {
    workspaces: {
      ref: (workspaceId) => ({
        agents: {
          create: async (options) => {
            creates.push({ workspaceId, options });
            if (createImpl) return createImpl(options);
            return { id: "agent_new" };
          },
        },
      }),
    },
  };
  const navigationProp = navigation === undefined ? {
    openAgent: (input) => opened.push(input),
    openWorkspace() {},
  } : navigation;
  return {
    paseo, creates, opened, workspaces,
    get closed() { return closed; },
    workspaceId,
    props: {
      context: "workspace", workspaceId, theme: THEME, layout: LAYOUT,
      host: { id: hostId, label: "本机" }, navigation: navigationProp,
      close: () => { closed += 1; },
    },
  };
}

async function mount(t, module, env) {
  const React = await import("react");
  const { create, act } = await import("react-test-renderer");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const Content = module.createDispatchShortcutContent(env.paseo);
  let renderer;
  await act(async () => {
    renderer = create(React.createElement(Content, env.props));
    await new Promise((resolve) => setImmediate(resolve));
  });
  const unmount = async () => { await act(async () => { renderer.unmount(); }); };
  return { renderer, act, unmount };
}

function byTestID(root, id) {
  return root.find((node) => node.props.testID === id);
}
function pressableByLabel(root, label) {
  return root.find((node) => node.props.accessibilityLabel === label && typeof node.props.onPress === "function");
}
function textOf(node) {
  const value = node.props.children;
  return (Array.isArray(value) ? value : [value]).map((item) => typeof item === "string" ? item : "").join("");
}

test("唯一网关预选一个「新建总控」，点击入口后再点按钮两步创建并打开；不传 prompt/父会话/后台", async (t) => {
  const module = await loadModule(t);
  const env = setup({
    rpcResult: {
      activeGateways: ["cchp"], candidates: [CANDIDATE], autoCandidate: CANDIDATE,
      ambiguousGateways: [], missingGateways: [], reason: null, note: "",
    },
  });
  const { renderer, act, unmount } = await mount(t, module, env);
  assert.ok(byTestID(renderer.root, "dispatch-create"), "唯一网关预选单个按钮，仍由用户点击创建");
  assert.match(textOf(renderer.root.findByProps({ testID: "dispatch-gateway-used" })), /cchp/);
  assert.equal(renderer.root.findAll((node) => node.props.testID?.startsWith("dispatch-choice-")).length, 0);
  assert.match(textOf(renderer.root.findByProps({ testID: "dispatch-gateway-used" })), /cchp/);
  await act(async () => {
    await byTestID(renderer.root, "dispatch-create").parent.props.onPress();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(env.creates.length, 1);
  const { workspaceId, options } = env.creates[0];
  assert.equal(workspaceId, env.workspaceId, "同 daemon 同 workspace");
  assert.deepEqual(options.config, CANDIDATE.config, "有效 Profile 参数原样传入");
  assert.equal(Object.hasOwn(options, "prompt"), false, "不自动发送任务");
  assert.equal(Object.hasOwn(options, "parent"), false, "顶层会话");
  assert.equal(Object.hasOwn(options, "background"), false, "非后台");
  assert.match(options.idempotencyKey, new RegExp(`^paseo-agent-setup:dispatch:${env.workspaceId}:cchp-dispatch:`));
  assert.deepEqual(env.opened, [{ agentId: "agent_new", serverId: "h" }], "创建成功后打开新会话并带 serverId");
  assert.equal(env.closed, 1, "打开后关闭弹层");
  await unmount();
});

test("多网关和无活跃会话都显示明确选择，只有点击所选网关才创建", async (t) => {
  const module = await loadModule(t);
  const multi = setup({
    rpcResult: {
      activeGateways: ["cch", "cchp"], candidates: [SECOND, CANDIDATE], autoCandidate: null,
      ambiguousGateways: [], missingGateways: [], reason: "当前工作区存在多个活跃网关，请明确选择要使用的网关。", note: "",
    },
  });
  const a = await mount(t, module, multi);
  assert.equal(a.renderer.root.findAll((node) => node.props.testID === "dispatch-create").length, 0);
  assert.match(a.renderer.root.findByProps({ testID: "dispatch-reason" }).props.children, /多个活跃网关/);
  assert.match(textOf(a.renderer.root.findByProps({ testID: "dispatch-gateways" })), /cchp/);
  assert.ok(byTestID(a.renderer.root, "dispatch-choice-cchp"));
  assert.equal(multi.creates.length, 0, "选择前不创建");
  await a.act(async () => {
    await byTestID(a.renderer.root, "dispatch-choice-cch").parent.props.onPress();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(multi.creates.length, 1);
  assert.equal(multi.creates[0].options.config.provider, "codex-cch/gpt-6.3-astra");
  await a.unmount();

  const empty = setup({
    rpcResult: {
      activeGateways: [], candidates: [CANDIDATE], autoCandidate: null,
      ambiguousGateways: [], missingGateways: [], reason: "当前工作区没有活跃顶层会话，请明确选择要使用的网关。", note: "",
    },
  });
  const b = await mount(t, module, empty);
  assert.match(textOf(b.renderer.root.findByProps({ testID: "dispatch-gateways" })), /没有活跃顶层会话/);
  assert.match(b.renderer.root.findByProps({ testID: "dispatch-reason" }).props.children, /明确选择/);
  assert.ok(byTestID(b.renderer.root, "dispatch-choice-cchp"));
  assert.equal(empty.creates.length, 0, "无会话时选择前不自动创建");
  await b.unmount();

  const incomplete = setup({
    rpcResult: {
      activeGateways: ["cch"], candidates: [SECOND, CANDIDATE], autoCandidate: null,
      ambiguousGateways: [], missingGateways: [], reason: "当前工作区会话列表未完整读取，无法唯一确定网关，请明确选择。", note: "",
    },
  });
  const c = await mount(t, module, incomplete);
  assert.equal(c.renderer.root.findAll((node) => node.props.testID === "dispatch-create").length, 0);
  assert.ok(byTestID(c.renderer.root, "dispatch-choice-cchp"), "未读完时仍可显式选择全部候选");
  assert.ok(byTestID(c.renderer.root, "dispatch-choice-cch"));
  await c.unmount();
});

test("连点与弹层重挂载共享同一在途创建，只调用一次 agents.create", async (t) => {
  const module = await loadModule(t);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const env = setup({
    rpcResult: {
      activeGateways: ["cchp"], candidates: [CANDIDATE], autoCandidate: CANDIDATE,
      ambiguousGateways: [], missingGateways: [], reason: null, note: "",
    },
    createImpl: async () => { await gate; return { id: "agent_once" }; },
  });
  const first = await mount(t, module, env);
  const onPress = byTestID(first.renderer.root, "dispatch-create").parent.props.onPress;
  await first.act(async () => {
    onPress();
    onPress();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(env.creates.length, 1, "连点只创建一次");
  await first.unmount();
  const second = await mount(t, module, env);
  await second.act(async () => {
    byTestID(second.renderer.root, "dispatch-create").parent.props.onPress();
    release();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(env.creates.length, 1, "重挂载后仍复用同一在途创建");
  assert.equal(env.creates[0].options.idempotencyKey, env.creates.at(-1).options.idempotencyKey);
  assert.deepEqual(env.opened, [{ agentId: "agent_once", serverId: "h" }], "重挂载后打开已创建会话，不重建");
  await second.unmount();
});

test("创建中卸载、先完成后重挂：保留待打开 ID，不重复创建；无待打开时重挂也不自动创建", async (t) => {
  const module = await loadModule(t);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const env = setup({
    rpcResult: {
      activeGateways: ["cchp"], candidates: [CANDIDATE], autoCandidate: CANDIDATE,
      ambiguousGateways: [], missingGateways: [], reason: null, note: "",
    },
    createImpl: async () => { await gate; return { id: "agent_kept" }; },
  });
  const first = await mount(t, module, env);
  await first.act(async () => {
    byTestID(first.renderer.root, "dispatch-create").parent.props.onPress();
    await new Promise((resolve) => setImmediate(resolve));
  });
  await first.unmount();
  await first.act(async () => {
    release();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(env.creates.length, 1);
  assert.equal(env.opened.length, 0, "卸载期间不打开");
  const second = await mount(t, module, env);
  await second.act(async () => {
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(env.creates.length, 1, "重挂后不重复创建");
  assert.deepEqual(env.opened, [{ agentId: "agent_kept", serverId: "h" }], "重挂后打开保留的 agent");
  await second.unmount();

  // 无在途/待打开的新 env：仅挂载绝不会自动创建。
  const idle = setup({
    rpcResult: {
      activeGateways: ["cchp"], candidates: [CANDIDATE], autoCandidate: CANDIDATE,
      ambiguousGateways: [], missingGateways: [], reason: null, note: "",
    },
  });
  const third = await mount(t, module, idle);
  await third.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(idle.creates.length, 0, "挂载不自动创建");
  await third.unmount();
});

test("创建成功但打开失败时不重建，重试只再次打开同一 agent", async (t) => {
  const module = await loadModule(t);
  let openCalls = 0;
  let env;
  env = setup({
    rpcResult: {
      activeGateways: ["cchp"], candidates: [CANDIDATE], autoCandidate: CANDIDATE,
      ambiguousGateways: [], missingGateways: [], reason: null, note: "",
    },
    navigation: {
      openAgent(input) {
        openCalls += 1;
        if (openCalls === 1) throw new Error("open failed");
        env.opened.push(input);
      },
      openWorkspace() {},
    },
  });
  const first = await mount(t, module, env);
  await first.act(async () => {
    await byTestID(first.renderer.root, "dispatch-create").parent.props.onPress();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(env.creates.length, 1);
  assert.equal(
    byTestID(first.renderer.root, "dispatch-error").props.children,
    "总控已创建，但打开会话失败；请重试打开，不会重复创建。",
    "固定安全提示，不回显原始错误",
  );
  assert.equal(env.opened.length, 0, "本次打开失败");
  await first.act(async () => {
    await byTestID(first.renderer.root, "dispatch-create").parent.props.onPress();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(env.creates.length, 1, "打开重试绝不重建会话");
  assert.deepEqual(env.opened, [{ agentId: "agent_new", serverId: "h" }], "重试打开之前创建的 agent");
  await first.unmount();

  const second = await mount(t, module, env);
  await second.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(env.creates.length, 1);
  assert.equal(env.opened.length, 1, "已打开后重挂不再重复打开");
  await second.unmount();
});

test("创建失败提示错误并释放防重状态，可重试；宿主不支持打开时提示且不重建", async (t) => {
  const module = await loadModule(t);
  let attempts = 0;
  const env = setup({
    rpcResult: {
      activeGateways: ["cchp"], candidates: [CANDIDATE], autoCandidate: CANDIDATE,
      ambiguousGateways: [], missingGateways: [], reason: null, note: "",
    },
    createImpl: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("daemon busy");
      return { id: "agent_retry" };
    },
  });
  const first = await mount(t, module, env);
  await first.act(async () => {
    await byTestID(first.renderer.root, "dispatch-create").parent.props.onPress();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(
    byTestID(first.renderer.root, "dispatch-error").props.children,
    "创建总控会话失败，请稍后重试。",
    "固定安全提示，不回显原始错误",
  );
  await first.act(async () => {
    await byTestID(first.renderer.root, "dispatch-create").parent.props.onPress();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(env.creates.length, 2, "失败后允许重试");
  assert.equal(env.creates[0].options.idempotencyKey, env.creates[1].options.idempotencyKey, "同一次操作重试复用幂等键");
  assert.deepEqual(env.opened, [{ agentId: "agent_retry", serverId: "h" }]);
  await first.unmount();

  const noNav = setup({
    rpcResult: {
      activeGateways: ["cchp"], candidates: [CANDIDATE], autoCandidate: CANDIDATE,
      ambiguousGateways: [], missingGateways: [], reason: null, note: "",
    },
    navigation: undefined,
  });
  noNav.props.navigation = undefined;
  const second = await mount(t, module, noNav);
  await second.act(async () => {
    await byTestID(second.renderer.root, "dispatch-create").parent.props.onPress();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(noNav.creates.length, 0, "缺导航时禁止新建");
  assert.equal(
    byTestID(second.renderer.root, "dispatch-error").props.children,
    "当前宿主不支持打开会话，未创建总控会话。",
  );
  await second.unmount();
});

test("不同 daemon 的同一工作区/Profile 不共享在途或待打开状态", async (t) => {
  const module = await loadModule(t);
  const rpc = {
    activeGateways: ["cchp"], candidates: [CANDIDATE], autoCandidate: CANDIDATE,
    ambiguousGateways: [], missingGateways: [], reason: null, note: "",
  };
  const a = setup({ rpcResult: rpc, hostId: "daemon-a" });
  const b = setup({ rpcResult: rpc, hostId: "daemon-b" });
  // setup 每次生成不同 workspaceId；使用同一 workspaceId 以专门验证 host.id 隔离。
  const original = a.workspaceId;
  b.props.workspaceId = original;
  const mountA = await mount(t, module, a);
  await mountA.act(async () => {
    await byTestID(mountA.renderer.root, "dispatch-create").parent.props.onPress();
    await new Promise((resolve) => setImmediate(resolve));
  });
  await mountA.unmount();
  const mountB = await mount(t, module, b);
  await mountB.act(async () => {
    await byTestID(mountB.renderer.root, "dispatch-create").parent.props.onPress();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(a.creates.length, 1);
  assert.equal(b.creates.length, 1, "另一 daemon 不因待打开状态跳过创建");
  assert.deepEqual(a.opened, [{ agentId: "agent_new", serverId: "daemon-a" }]);
  assert.deepEqual(b.opened, [{ agentId: "agent_new", serverId: "daemon-b" }]);
  await mountB.unmount();
});

test("RPC 与打开错误只显示固定安全文案，日志不含原始错误", async (t) => {
  const module = await loadModule(t);
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  t.after(() => { console.warn = originalWarn; });
  const env = setup({
    rpcResult: new Error("secret-ish raw rpc failure"),
    hostId: "h",
  });
  const view = await mount(t, module, env);
  await view.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.equal(
    byTestID(view.renderer.root, "dispatch-error").props.children,
    "无法读取当前网关与总控 Profile，请稍后重试。",
  );
  assert.equal(warnings.length, 0, "不输出原始错误");
  assert.equal(JSON.stringify(warnings).includes("secret-ish"), false);
  await view.unmount();
});

test("按工作区订阅注册「新建总控」header 按钮，清理时移除且不建定时器", async (t) => {
  const module = await loadModule(t);
  let snapshotCb;
  let updateCb;
  let released = 0;
  let unsubscribed = 0;
  const registered = [];
  const removed = [];
  const workspaces = [{
    id: "wks_1", archivingAt: null,
  }];
  const client = {
    paseo: {
      workspaces: {
        list: async () => ({
          subscription: {
            subscribe(handlers) {
              snapshotCb = handlers.snapshot;
              updateCb = handlers.update;
              return () => { unsubscribed += 1; };
            },
            release: async () => { released += 1; },
          },
        }),
      },
    },
    addHeaderButton(contribution) {
      registered.push(contribution);
      return { update() {}, remove() { removed.push(contribution.workspaceId); } };
    },
  };
  const stop = module.addDispatchShortcutHeaderButtons(client);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(registered.length, 0, "快照前不注册");
  snapshotCb({ entries: workspaces });
  assert.equal(registered.length, 1);
  assert.equal(registered[0].id, "dispatch-shortcut");
  assert.equal(registered[0].workspaceId, "wks_1");
  assert.equal(registered[0].button.title, "新建总控");
  assert.equal(registered[0].button.icon, "Plus");
  assert.equal(registered[0].button.behavior.kind, "popover");
  assert.equal(typeof registered[0].button.behavior.Content, "function");
  updateCb({ type: "workspace_update", payload: { kind: "remove", id: "wks_1" } });
  assert.deepEqual(removed, ["wks_1"]);
  stop();
  assert.equal(unsubscribed, 1);
  assert.equal(released, 1);
});
