// 组件级保存入口：直接调用真实设置页的“保存”动作，按手机端 Pressable 的调用形状
// 传入事件对象，核对保存载荷与反馈。React Native / Paseo UI 用薄桩替换，
// 保存、重读和错误反馈走真实组件代码；见 test/support/settings-harness.mjs。
import test from "node:test";
import assert from "node:assert/strict";
import { loadSettings } from "./support/settings-harness.mjs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { missingSettingsStoreReason, resolveSettingsStore } from "./support/settings-store.mjs";
import "./support/ts-resolve.mjs";

const STORE = resolveSettingsStore();
const { agentSetupSettings } = await import("../shared/settings.ts");

const pressEvent = { nativeEvent: { pageX: 10, pageY: 20, timestamp: 1 }, persist() {} };

const meta = {
  providers: ["codex-cchp", "claude-cchp"],
  settings: {
    mcpEnabled: true,
    servers: [
      { id: "keenable", enabled: false, providers: ["codex-cchp", "claude-cchp"] },
      { id: "onlyboxes", enabled: true, providers: ["codex-cchp", "claude-cchp"] },
    ],
    publicServers: [],
  },
  ignored: [],
  mcp: {
    enabled: true, bridgeConfigured: true,
    servers: [
      { id: "keenable", name: "mcp_env_keenable", transport: "bridge-http", auth: null, url: null,
        command: null, allowedProviders: ["codex-cchp", "claude-cchp"], editable: {} },
      { id: "onlyboxes", name: "mcp_env_onlyboxes", transport: "bridge-http", auth: null, url: null,
        command: null, allowedProviders: ["codex-cchp", "claude-cchp"], editable: {} },
    ],
  },
};

function harnessState() {
  const saved = [];
  const toasts = [];
  const resets = [];
  let reloads = 0;
  let revision = "rev-1";
  const state = {
    settings: {
      status: "ready",
      values: {},
      // 模拟 Paseo 0.18.2 的 useSettings：revision 变化会触发一次渲染。
      get revision() { return revision; },
      set revision(next) {
        revision = next;
        state.rerender?.();
      },
      saving: false,
      saveError: null,
      async save(values, revision) {
        saved.push({ values: structuredClone(values), revision });
        return true;
      },
      async reload() {
        reloads += 1;
        // 真实 useSettings.reload 会拉到服务端新 revision。
        const match = /^rev-(\d+)$/.exec(state.settings.revision);
        state.settings.revision = "rev-" + (Number(match?.[1] ?? 1) + 1);
      },
      async reset() { resets.push(1); return true; },
    },
    rpcs: {
      "setup-metadata": async () => structuredClone(meta),
    },
    toast: { show(message, options) { toasts.push({ message, options }); }, error(message) { toasts.push({ message }); } },
  };
  return { state, saved, toasts, resets, reloads: () => reloads };
}

async function mount(setup) {
  const { AgentSetupSettings, close } = await loadSettings();
  const { create, act } = await import("react-test-renderer");
  const React = await import("react");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const h = harnessState();
  if (setup) setup(h);
  globalThis.__PASEO_SETTINGS_HARNESS__ = h.state;
  let renderer;
  const element = () => React.createElement(AgentSetupSettings, {
    theme: { colors: {} }, layout: { compact: true },
  });
  h.state.rerender = () => { renderer?.update(element()); };
  await act(async () => {
    renderer = create(element());
    await new Promise((resolve) => setImmediate(resolve));
  });
  return { renderer, h, close, act };
}

/** 桩组件最终渲染成宿主节点；按 label 找实际可点击的宿主元素。 */
function byLabel(root, label) {
  return root.findAll((node) => typeof node.type === "string"
    && node.props.accessibilityLabel === label && typeof node.props.onPress === "function");
}

/** onPress 在真实 Pressable 上不返回 Promise；等待保存/重读的后续定时回包。 */
async function settle(act, ms = 25) {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}

test("真实保存入口收到 Pressable 事件时仍保存并给出成功反馈", async () => {
  const { renderer, h, close, act } = await mount();
  try {
    const buttons = byLabel(renderer.root, "保存");
    assert.equal(buttons.length, 1);
    await act(async () => {
      await buttons[0].props.onPress(pressEvent);
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(h.saved.length, 1, "保存请求已发出");
    assert.equal(Object.hasOwn(h.saved[0].values, "sharedPrompt"), false);
    assert.equal(Object.hasOwn(h.saved[0].values, "disabledSkills"), false);
    assert.equal(Object.hasOwn(h.saved[0].values, "providers"), false);
    assert.equal(byLabel(renderer.root, "查看与编辑").length, 0);
    assert.equal(h.saved[0].revision, "rev-1");
    assert.equal(h.reloads(), 1, "保存后重读设置文档");
    assert.ok(h.toasts.some((toast) => /已保存/.test(toast.message)));
  } finally {
    await close();
  }
});

test("保存进行中按钮显示“保存中…”并禁用，完成后恢复", async () => {
  const { renderer, h, close, act } = await mount();
  try {
    let release;
    h.state.settings.save = () => new Promise((resolve) => { release = () => resolve(true); });
    let pending;
    await act(async () => {
      pending = byLabel(renderer.root, "保存")[0].props.onPress(pressEvent);
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(byLabel(renderer.root, "保存中…").length, 1, "进行中有明确反馈");
    assert.equal(byLabel(renderer.root, "保存中…")[0].props.disabled, true, "进行中不可重复提交");
    await act(async () => {
      release();
      await pending;
      await new Promise((resolve) => setImmediate(resolve));
    });
    await settle(act);
    assert.equal(byLabel(renderer.root, "保存").length, 1, "完成后恢复可保存");
    assert.equal(byLabel(renderer.root, "保存")[0].props.disabled, false);
  } finally {
    await close();
  }
});

test("MCP 逐项 on→off 与 off→on 都进入保存载荷", async () => {
  const { renderer, h, close, act } = await mount();
  try {
    const switches = () => renderer.root.findAll((node) => node.type === "SettingsSwitch");
    const find = (label) => switches().find((node) => node.props.label === label);
    assert.equal(find("keenable").props.value, false);
    assert.equal(find("onlyboxes").props.value, true);
    // on → off
    await act(async () => { find("onlyboxes").props.onValueChange(false); });
    // off → on
    await act(async () => { find("keenable").props.onValueChange(true); });
    await act(async () => {
      await byLabel(renderer.root, "保存")[0].props.onPress(pressEvent);
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.deepEqual(h.saved.at(-1).values.servers, [
      { id: "keenable", enabled: true },
      { id: "onlyboxes", enabled: false },
    ]);
  } finally {
    await close();
  }
});

test("保存抛异常时显示失败并恢复可再次保存", async () => {
  const { renderer, h, close, act } = await mount();
  try {
    h.state.settings.save = async () => { throw new Error("daemon offline"); };
    await act(async () => {
      await byLabel(renderer.root, "保存")[0].props.onPress(pressEvent);
      await new Promise((resolve) => setImmediate(resolve));
    });
    const errors = renderer.root.findAll((node) => node.type === "SettingsRow" && node.props.label === "保存失败");
    assert.ok(errors.some((node) => /daemon offline/.test(node.props.hint)));
    const button = byLabel(renderer.root, "保存")[0];
    assert.equal(button.props.disabled, false, "失败后按钮恢复可用");
  } finally {
    await close();
  }
});

function element(AgentSetupSettings, React) {
  return React.createElement(AgentSetupSettings, {
    theme: { colors: {} }, layout: { compact: true },
  });
}

test("干净表单遇到外部 revision 会重新请求并原子采用新快照", async () => {
  let requested = 0;
  const { renderer, h, close, act } = await mount((harness) => {
    harness.state.rpcs["setup-metadata"] = async () => {
      requested += 1;
      const next = structuredClone(meta);
      if (harness.state.settings.revision === "rev-2") {
        next.settings.servers = next.settings.servers.map((entry) => (
          entry.id === "onlyboxes" ? { ...entry, enabled: false } : entry
        ));
      }
      return next;
    };
  });
  try {
    const find = (label) => renderer.root.findAll((node) => node.type === "SettingsSwitch"
      && node.props.label === label)[0];
    assert.equal(find("onlyboxes").props.value, true);
    const before = requested;

    // 另一个页面保存后只推送新 revision；本页没有本地编辑，SDK stub 会触发一次渲染。
    await act(async () => {
      h.state.settings.revision = "rev-2";
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(requested, before + 1, "revision 变化触发重新读取");
    assert.equal(find("onlyboxes").props.value, false, "显示新快照而不是旧值");

    await act(async () => {
      await byLabel(renderer.root, "保存")[0].props.onPress(pressEvent);
    });
    await settle(act);
    assert.equal(h.saved.at(-1).revision, "rev-2", "采用新快照后保存带新 revision");
    assert.deepEqual(h.saved.at(-1).values.servers, [
      { id: "keenable", enabled: false },
      { id: "onlyboxes", enabled: false },
    ]);
  } finally {
    await close();
  }
});

test("脏草稿遇到外部 revision 保留旧快照并如实冲突", async () => {
  let requested = 0;
  const { renderer, h, close, act } = await mount((harness) => {
    harness.state.rpcs["setup-metadata"] = async () => { requested += 1; return structuredClone(meta); };
    harness.state.settings.save = async (values, revision) => {
      harness.saved.push({ values: structuredClone(values), revision });
      harness.state.settings.saveError = "revision_mismatch";
      return false;
    };
  });
  try {
    const find = (label) => renderer.root.findAll((node) => node.type === "SettingsSwitch"
      && node.props.label === label)[0];
    await act(async () => { find("onlyboxes").props.onValueChange(false); });
    const before = requested;

    await act(async () => {
      h.state.settings.revision = "rev-2";
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(requested, before, "脏草稿不回填外部快照");
    assert.equal(find("onlyboxes").props.value, false, "保留本地草稿");

    await act(async () => {
      await byLabel(renderer.root, "保存")[0].props.onPress(pressEvent);
    });
    await settle(act);
    assert.equal(h.saved.at(-1).revision, "rev-1", "保存仍用草稿起始 revision");
    assert.ok(renderer.root.findAll((node) => node.type === "SettingsRow"
      && node.props.label === "保存失败" && /revision_mismatch/.test(node.props.hint)).length > 0);
  } finally {
    await close();
  }
});

test("慢回包不覆盖刷新期间开始编辑的草稿", async () => {
  let requested = 0;
  let release;
  const { renderer, h, close, act } = await mount((harness) => {
    harness.state.rpcs["setup-metadata"] = async () => {
      requested += 1;
      const next = structuredClone(meta);
      if (requested === 2) {
        await new Promise((resolve) => { release = resolve; });
        next.settings.servers = next.settings.servers.map((entry) => (
          entry.id === "onlyboxes" ? { ...entry, enabled: false } : entry
        ));
      }
      return next;
    };
  });
  try {
    const find = (label) => renderer.root.findAll((node) => node.type === "SettingsSwitch"
      && node.props.label === label)[0];
    await act(async () => {
      h.state.settings.revision = "rev-2";
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(requested, 2, "外部 revision 已发起刷新");
    // 回包前用户开始编辑：保留旧草稿与旧 revision。
    await act(async () => { find("keenable").props.onValueChange(true); });
    await act(async () => {
      release();
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(find("keenable").props.value, true, "慢回包不覆盖编辑中的草稿");
    assert.equal(find("onlyboxes").props.value, true, "其余字段仍是旧草稿");
    await act(async () => {
      await byLabel(renderer.root, "保存")[0].props.onPress(pressEvent);
    });
    await settle(act);
    assert.equal(h.saved.at(-1).revision, "rev-1", "编辑中的草稿仍用旧 revision");
  } finally {
    await close();
  }
});

test("保存回读期间 MCP 开关都禁用，结束后恢复", async () => {
  let releaseMeta;
  let calls = 0;
  const { renderer, h, close, act } = await mount((harness) => {
    const load = harness.state.rpcs["setup-metadata"];
    harness.state.rpcs["setup-metadata"] = async () => {
      calls += 1;
      if (calls > 1) await new Promise((resolve) => { releaseMeta = resolve; });
      return load();
    };
    harness.state.settings.reload = async () => { harness.state.settings.revision = "rev-2"; };
  });
  try {
    let pending;
    await act(async () => {
      pending = byLabel(renderer.root, "保存")[0].props.onPress(pressEvent);
      await new Promise((resolve) => setImmediate(resolve));
    });
    const find = (label) => renderer.root.findAll((node) => node.type === "SettingsSwitch"
      && node.props.label === label)[0];
    await settle(act, 5);
    assert.equal(typeof releaseMeta, "function", "保存后已发起回读");
    assert.equal(find("onlyboxes").props.disabled, true, "回读未完成时 MCP 开关禁用");
    assert.equal(find("keenable").props.disabled, true);
    assert.equal(renderer.root.findAll((node) => node.type === "SettingsSwitch"
      && ["技能索引", "luca-work"].includes(node.props.label)).length, 0, "页面不再有技能开关");
    await act(async () => {
      releaseMeta();
      await pending;
      await new Promise((resolve) => setImmediate(resolve));
    });
    await settle(act);
    assert.equal(find("onlyboxes").props.disabled, false, "回读完成后恢复");
  } finally {
    await close();
  }
});

test("保存后重读并连续保存使用最新 revision", async () => {
  const { renderer, h, close, act } = await mount();
  try {
    h.state.settings.reload = async () => {
      h.state.settings.revision = h.state.settings.revision === "rev-1" ? "rev-2" : "rev-3";
    };
    await act(async () => {
      await byLabel(renderer.root, "保存")[0].props.onPress(pressEvent);
    });
    await settle(act);
    const find = (label) => renderer.root.findAll((node) => node.type === "SettingsSwitch"
      && node.props.label === label)[0];
    await act(async () => { find("onlyboxes").props.onValueChange(false); });
    await act(async () => {
      await byLabel(renderer.root, "保存")[0].props.onPress(pressEvent);
    });
    await settle(act);
    assert.equal(h.saved.length, 2, "连续保存都发出");
    assert.equal(h.saved[1].revision, "rev-2", "第二次保存带重读后的 revision");
    assert.deepEqual(h.saved[1].values.servers, [
      { id: "keenable", enabled: false },
      { id: "onlyboxes", enabled: false },
    ]);
  } finally {
    await close();
  }
});

test("脏草稿遇到外部元数据变化时保留草稿，保存仍用旧 revision", async () => {
  let requested = 0;
  const { renderer, h, close, act } = await mount((harness) => {
    harness.state.rpcs["setup-metadata"] = async () => {
      requested += 1;
      return structuredClone(meta);
    };
  });
  try {
    const switches = () => renderer.root.findAll((node) => node.type === "SettingsSwitch");
    // 先改 MCP 开关，制造未保存的脏草稿。
    await act(async () => {
      switches().find((node) => node.props.label === "onlyboxes").props.onValueChange(false);
    });
    const before = requested;
    await act(async () => {
      h.state.settings.revision = "rev-2";
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(requested, before, "脏草稿不回填外部快照");
    assert.equal(switches().find((node) => node.props.label === "onlyboxes").props.value, false);
    await act(async () => {
      await byLabel(renderer.root, "保存")[0].props.onPress(pressEvent);
    });
    await settle(act);
    assert.equal(h.saved.at(-1).revision, "rev-1");
    assert.deepEqual(h.saved.at(-1).values.servers, [
      { id: "keenable", enabled: false },
      { id: "onlyboxes", enabled: false },
    ]);
  } finally {
    await close();
  }
});

test("首次设置被拒后只能显式重置，重置生效后可正常保存", async () => {
  const { renderer, h, close, act } = await mount((harness) => {
    const load = harness.state.rpcs["setup-metadata"];
    let restored = false;
    harness.state.settings.reset = async () => {
      restored = true;
      harness.state.settings.revision = "rev-2";
      return true;
    };
    harness.state.rpcs["setup-metadata"] = async () => ({
      ...(await load()),
      settingsError: restored ? null : "settings_rejected",
      settingsAvailable: restored,
      settingsRevision: restored ? harness.state.settings.revision : null,
    });
  });
  try {
    const rows = renderer.root.findAll((node) => node.type === "SettingsRow" && node.props.label === "设置状态");
    assert.ok(rows.some((node) => /尚无有效设置快照/.test(node.props.hint)));
    assert.equal(byLabel(renderer.root, "保存")[0].props.disabled, true, "无快照时禁用保存");
    await act(async () => { byLabel(renderer.root, "重置")[0].props.onPress(pressEvent); });
    await settle(act);
    assert.equal(byLabel(renderer.root, "保存")[0].props.disabled, false);
    assert.equal(h.saved.length, 0, "重置走设置存储的显式重置入口");
  } finally {
    await close();
  }
});

test("保存的 revision 被拒绝时不报生效，修正后按新 revision 保存", async () => {
  const { renderer: r2, h: h2, close: c2, act: a2 } = await mount((harness) => {
    const server = structuredClone(meta);
    harness.state.settings.save = async (values, revision) => {
      harness.saved.push({ values: structuredClone(values), revision });
      server.settings.servers = values.servers.map((entry) => ({
        id: entry.id,
        enabled: entry.enabled,
        providers: entry.providers ?? server.settings.servers.find((item) => item.id === entry.id).providers,
      }));
      return true;
    };
    harness.state.rpcs["setup-metadata"] = async () => {
      const revision = harness.state.settings.revision;
      return {
        ...structuredClone(server),
        settingsError: revision === "rev-2" ? "settings_rejected" : null,
        settingsAvailable: true,
        settingsRevision: revision === "rev-2" ? "rev-1" : revision,
      };
    };
  });
  try {
    const save = () => byLabel(r2.root, "保存")[0];
    await a2(async () => { save().props.onPress(pressEvent); });
    await settle(a2);
    assert.equal(h2.toasts.length, 0);
    assert.ok(r2.root.findAll((node) => node.type === "SettingsRow" && node.props.label === "保存失败")
      .some((node) => node.props.hint.includes("生效未确认")));
    assert.equal(byLabel(r2.root, "保存")[0].props.disabled, false, "有旧快照时允许修正后提交");
    await a2(async () => {
      r2.root.findAll((node) => node.type === "SettingsSwitch" && node.props.label === "onlyboxes")[0]
        .props.onValueChange(false);
    });
    await a2(async () => { save().props.onPress(pressEvent); });
    await settle(a2);
    assert.equal(h2.saved[1].revision, "rev-2");
    assert.deepEqual(h2.toasts.map((toast) => toast.message), ["设置已保存，将在下次交互式打开时装配"]);
  } finally {
    await c2();
  }
});

test("无受信配置时禁用新增、保存、重置，重读不保存且不提示成功", async () => {
  let requested = 0;
  const { renderer, h, close, act } = await mount((harness) => {
    harness.state.rpcs["setup-metadata"] = async () => {
      requested += 1;
      return {
        configured: false,
        providers: [],
        settings: { mcpEnabled: false, servers: [], publicServers: [] },
        ignored: [],
        settingsAvailable: false,
        settingsRevision: null,
        mcp: { enabled: false, bridgeConfigured: false, servers: [] },
      };
    };
    harness.state.settings.values = {
      servers: [{ id: "existing", enabled: true }],
      publicServers: [],
    };
  });
  try {
    assert.ok(renderer.root.findAll((node) => node.type === "SettingsRow"
      && node.props.label === "设置不可写"
      && /尚未配置受信 agent-setup\.json/.test(node.props.hint)).length > 0);
    const save = byLabel(renderer.root, "保存")[0];
    assert.equal(save.props.disabled, true, "无受信配置时禁用保存");
    const reset = byLabel(renderer.root, "重置")[0];
    assert.equal(reset.props.disabled, true, "无受信配置时禁用重置");
    // 尝试展开公开服务并添加：入口禁用，强行调用也不会写入。
    const publicSwitch = renderer.root.findAll((node) => node.type === "SettingsSwitch"
      && node.props.label === "添加或修改无认证 HTTPS 服务")[0];
    await act(async () => { publicSwitch.props.onValueChange(true); });
    const inputs = renderer.root.findAll((node) => node.type === "SettingsInput");
    assert.equal(inputs[0].props.disabled, true);
    await act(async () => { inputs[0].props.onChangeText("pub"); });
    await act(async () => { inputs[1].props.onChangeText("https://pub.example.invalid/mcp"); });
    const add = byLabel(renderer.root, "加入")[0];
    assert.equal(add.props.disabled, true);
    await act(async () => { add.props.onPress(pressEvent); });
    await act(async () => { save.props.onPress(pressEvent); });
    await act(async () => { reset.props.onPress(pressEvent); });
    await settle(act);
    assert.equal(h.saved.length, 0, "无保存调用");
    assert.equal(h.resets.length, 0, "无重置调用");
    assert.deepEqual(h.state.settings.values, {
      servers: [{ id: "existing", enabled: true }],
      publicServers: [],
    }, "不覆盖已有设置");
    assert.equal(h.toasts.length, 0, "不提示成功");
    const before = requested;
    await act(async () => { byLabel(renderer.root, "重载")[0].props.onPress(pressEvent); });
    await settle(act);
    assert.ok(requested > before, "重读仍可用");
    assert.equal(h.saved.length, 0);
    assert.equal(h.toasts.length, 0);
  } finally {
    await close();
  }
});

test("空绑定或与许可无交集时禁用开启并解释，已有收窄范围保留", async () => {
  const narrowedMeta = structuredClone(meta);
  narrowedMeta.providers = ["codex-cchp", "claude-cchp"];
  narrowedMeta.settings.servers = [
    { id: "keenable", enabled: false, providers: [] },
    { id: "onlyboxes", enabled: true, providers: ["claude-cchp"] },
  ];
  narrowedMeta.mcp.servers[0].allowedProviders = ["codex-cchp", "claude-cchp"];
  narrowedMeta.mcp.servers[1].allowedProviders = ["codex-cchp", "claude-cchp"];
  narrowedMeta.mcp.servers.push({
    id: "outside", name: "mcp_env_outside", transport: "http", auth: null,
    url: "https://outside.example.invalid/mcp", command: null,
    allowedProviders: ["codex-cchp"], editable: {},
  });
  narrowedMeta.settings.servers.push({ id: "outside", enabled: false, providers: ["claude-cchp"] });
  const server = structuredClone(narrowedMeta);
  const { renderer, h, close, act } = await mount((harness) => {
    harness.state.rpcs["setup-metadata"] = async () => structuredClone(server);
    harness.state.settings.save = async (values, revision) => {
      harness.saved.push({ values: structuredClone(values), revision });
      server.settings.servers = values.servers.map((entry) => {
        const allowed = server.mcp.servers.find((item) => item.id === entry.id).allowedProviders;
        const binding = entry.providers === undefined ? allowed : entry.providers;
        const providers = [...new Set(binding)]
          .filter((id) => allowed.includes(id) && server.providers.includes(id));
        return { id: entry.id, enabled: entry.enabled && providers.length > 0, providers };
      });
      return true;
    };
  });
  try {
    const switches = () => renderer.root.findAll((node) => node.type === "SettingsSwitch");
    const keep = switches().find((node) => node.props.label === "keenable");
    assert.equal(keep.props.disabled, true, "空绑定不能开启");
    assert.ok(/绑定为空或与许可范围无交集/.test(keep.props.hint));
    const outside = switches().find((node) => node.props.label === "outside");
    assert.equal(outside.props.disabled, true, "与许可无交集的绑定不能开启");
    assert.ok(/绑定为空或与许可范围无交集/.test(outside.props.hint));
    const boxes = switches().find((node) => node.props.label === "onlyboxes");
    assert.equal(boxes.props.disabled, false, "已开启项仍可关闭");
    await act(async () => { boxes.props.onValueChange(false); });
    await act(async () => { byLabel(renderer.root, "保存")[0].props.onPress(pressEvent); });
    await settle(act);
    assert.deepEqual(h.saved.at(-1).values.servers, [
      { id: "keenable", enabled: false, providers: [] },
      { id: "onlyboxes", enabled: false, providers: ["claude-cchp"] },
      { id: "outside", enabled: false, providers: ["claude-cchp"] },
    ], "空绑定与收窄绑定都保留原值");
    assert.equal(h.toasts.at(-1).message, "设置已保存，将在下次交互式打开时装配");
  } finally {
    await close();
  }
});

test("公开服务无接收方或被忽略时保存后指明未采用项且不报成功", async () => {
  const savedMeta = structuredClone(meta);
  savedMeta.providers = ["codex-cchp", "claude-cchp"];
  savedMeta.settings.publicServers = [];
  savedMeta.ignored = [{ id: "pub", reason: "no_provider_selected" }];
  const { renderer, h, close, act } = await mount((harness) => {
    harness.state.rpcs["setup-metadata"] = async () => structuredClone(savedMeta);
  });
  try {
    const publicSwitch = renderer.root.findAll((node) => node.type === "SettingsSwitch"
      && node.props.label === "添加或修改无认证 HTTPS 服务")[0];
    await act(async () => { publicSwitch.props.onValueChange(true); });
    const inputs = renderer.root.findAll((node) => node.type === "SettingsInput");
    await act(async () => { inputs[0].props.onChangeText("pub"); });
    await act(async () => { inputs[1].props.onChangeText("https://pub.example.invalid/mcp"); });
    await act(async () => { byLabel(renderer.root, "加入")[0].props.onPress(pressEvent); });
    await act(async () => { byLabel(renderer.root, "保存")[0].props.onPress(pressEvent); });
    await settle(act);
    const rows = renderer.root.findAll((node) => node.type === "SettingsRow"
      && node.props.label === "未采用的服务");
    assert.equal(rows.length, 1);
    assert.ok(rows[0].props.hint.includes("pub：没有可接收的 provider，未采用"));
    assert.equal(h.toasts.at(-1).message, "设置已保存，但有未采用项");
    assert.equal(h.toasts.some((toast) => /下次交互式打开时装配/.test(toast.message)), false);
    assert.equal(byLabel(renderer.root, "设置已保存，将在下次交互式打开时装配").length, 0);
  } finally {
    await close();
  }
});

test("保存后服务端有效集合或启停与保存值不一致时按服务 ID 指出", async () => {
  const savedMeta = structuredClone(meta);
  savedMeta.settings.servers = [
    { id: "keenable", enabled: false, providers: ["codex-cchp"] },
    { id: "onlyboxes", enabled: true, providers: ["codex-cchp"] },
  ];
  const { renderer, h, close, act } = await mount((harness) => {
    harness.state.rpcs["setup-metadata"] = async () => structuredClone(savedMeta);
  });
  try {
    await act(async () => {
      renderer.root.findAll((node) => node.type === "SettingsSwitch"
        && node.props.label === "keenable")[0].props.onValueChange(true);
    });
    await act(async () => { byLabel(renderer.root, "保存")[0].props.onPress(pressEvent); });
    await settle(act);
    const rows = renderer.root.findAll((node) => node.type === "SettingsRow"
      && node.props.label === "未采用的服务");
    assert.equal(rows.length, 1);
    assert.ok(rows[0].props.hint.includes("keenable"));
    assert.ok(/启停状态与保存值不一致|有效 provider 集合与保存值不一致/.test(rows[0].props.hint));
    assert.equal(h.toasts.some((toast) => /下次交互式打开时装配/.test(toast.message)), false);
  } finally {
    await close();
  }
});


test("invalid 设置页：未配置或读取失败时禁用重置并解释，零次 reset", async () => {
  for (const mode of ["unconfigured", "read-failed"]) {
    const { renderer, h, close, act } = await mount((harness) => {
      harness.state.settings.status = "invalid";
      harness.state.settings.error = "settings document invalid";
      harness.state.rpcs["setup-metadata"] = async () => {
        if (mode === "read-failed") throw new Error("metadata offline");
        return {
          configured: false,
          providers: [],
          settings: { mcpEnabled: false, servers: [], publicServers: [] },
          ignored: [],
          settingsAvailable: false,
          settingsRevision: null,
          mcp: { enabled: false, bridgeConfigured: false, servers: [] },
        };
      };
    });
    try {
      await settle(act);
      const reset = byLabel(renderer.root, "重置")[0];
      assert.equal(reset.props.disabled, true, mode + " 时禁用重置");
      const rows = renderer.root.findAll((node) => node.type === "SettingsRow"
        && node.props.label === "重置不可用");
      assert.ok(rows.length > 0, mode + " 时解释原因");
      await act(async () => { reset.props.onPress(pressEvent); });
      await settle(act);
      assert.equal(h.resets.length, 0, mode + " 时零次 reset");
    } finally {
      await close();
    }
  }
});

test("invalid 设置页：受信配置明确存在时允许重置并调用一次", async () => {
  const { renderer, h, close, act } = await mount((harness) => {
    harness.state.settings.status = "invalid";
    harness.state.settings.error = "settings document invalid";
    harness.state.rpcs["setup-metadata"] = async () => ({
      configured: true,
      providers: [],
      settings: { mcpEnabled: false, servers: [], publicServers: [] },
      ignored: [],
      settingsAvailable: false,
      settingsRevision: null,
      mcp: { enabled: false, bridgeConfigured: false, servers: [] },
    });
  });
  try {
    await settle(act);
    const reset = byLabel(renderer.root, "重置")[0];
    assert.equal(reset.props.disabled, false, "有受信配置时允许恢复");
    await act(async () => { reset.props.onPress(pressEvent); });
    await settle(act);
    assert.equal(h.resets.length, 1, "重置入口被调用一次");
  } finally {
    await close();
  }
});

test("合法空配置 providers:[] 新增公开服务默认关闭，强开被拒并解释，保存给出未采用警告", async () => {
  const emptyMeta = {
    configured: true,
    providers: [],
    settings: { mcpEnabled: false, servers: [], publicServers: [] },
    ignored: [],
    settingsAvailable: true,
    settingsRevision: "rev-1",
    mcp: { enabled: false, bridgeConfigured: false, servers: [] },
  };
  const server = structuredClone(emptyMeta);
  const { renderer, h, close, act } = await mount((harness) => {
    harness.state.rpcs["setup-metadata"] = async () => ({
      ...structuredClone(server),
      settingsRevision: harness.state.settings.revision,
    });
    harness.state.settings.save = async (values, revision) => {
      harness.saved.push({ values: structuredClone(values), revision });
      server.settings.publicServers = [];
      server.ignored = [{ id: "pub", reason: "no_provider_selected" }];
      return true;
    };
  });
  try {
    const publicSwitch = renderer.root.findAll((node) => node.type === "SettingsSwitch"
      && node.props.label === "添加或修改无认证 HTTPS 服务")[0];
    await act(async () => { publicSwitch.props.onValueChange(true); });
    const inputs = renderer.root.findAll((node) => node.type === "SettingsInput");
    await act(async () => { inputs[0].props.onChangeText("pub"); });
    await act(async () => { inputs[1].props.onChangeText("https://pub.example.invalid/mcp"); });
    await act(async () => { byLabel(renderer.root, "加入")[0].props.onPress(pressEvent); });
    const rows = () => renderer.root.findAll((node) => node.type === "SettingsSwitch");
    const row = () => rows().find((node) => node.props.label === "pub");
    assert.equal(row().props.value, false, "无 provider 时新增项默认关闭");
    assert.equal(row().props.disabled, true, "无 provider 时开关禁用");
    assert.ok(/没有可接收的 provider/.test(row().props.hint), "开关解释原因");
    // 强行调用 onValueChange(true) 也不能把开关打开。
    await act(async () => { row().props.onValueChange(true); });
    assert.equal(row().props.value, false, "强开不生效");
    const errors = renderer.root.findAll((node) => node.type === "SettingsRow" && node.props.label === "保存失败");
    assert.ok(errors.some((node) => /没有可接收的 provider/.test(node.props.hint)));
    await act(async () => { byLabel(renderer.root, "保存")[0].props.onPress(pressEvent); });
    await settle(act);
    assert.deepEqual(h.saved.at(-1).values.publicServers,
      [{ id: "pub", enabled: false, url: "https://pub.example.invalid/mcp" }],
      "保存载荷保持关闭并保留地址");
    const warning = renderer.root.findAll((node) => node.type === "SettingsRow"
      && node.props.label === "未采用的服务");
    assert.equal(warning.length, 1);
    assert.ok(warning[0].props.hint.includes("pub：没有可接收的 provider，未采用"));
    assert.equal(h.toasts.at(-1).message, "设置已保存，但有未采用项");
    assert.equal(h.toasts.some((toast) => /下次交互式打开时装配/.test(toast.message)), false);
  } finally {
    await close();
  }
});

test("公开服务正常删除与更新成功；并发回写旧地址或已删服务时列 ID 不报成功", async () => {
  const base = structuredClone(meta);
  base.providers = ["codex-cchp", "claude-cchp"];
  base.settings.publicServers = [
    { id: "pub", enabled: true, providers: ["codex-cchp"], url: "https://old.example.invalid/mcp" },
  ];
  let mode = "normal";
  const server = structuredClone(base);
  const { renderer, h, close, act } = await mount((harness) => {
    harness.state.rpcs["setup-metadata"] = async () => ({
      ...structuredClone(server),
      settingsRevision: harness.state.settings.revision,
    });
    harness.state.settings.save = async (values, revision) => {
      harness.saved.push({ values: structuredClone(values), revision });
      if (mode === "normal") {
        server.settings.publicServers = values.publicServers.map((entry) => ({
          ...entry,
          providers: entry.providers ?? server.providers,
          enabled: entry.enabled && (entry.providers ?? server.providers).length > 0,
        }));
      } else if (mode === "stale") {
        // 并发回写：别处恢复了已删 pub 且写回旧地址。
        server.settings.publicServers = [
          { id: "pub", enabled: true, providers: ["codex-cchp"], url: "https://old.example.invalid/mcp" },
        ];
      }
      return true;
    };
  });
  try {
    // 正常删除：先展开公开服务编辑区
    const publicToggle = renderer.root.findAll((node) => node.type === "SettingsSwitch"
      && node.props.label === "添加或修改无认证 HTTPS 服务")[0];
    if (!publicToggle.props.value) await act(async () => { publicToggle.props.onValueChange(true); });
    const removeButton = () => renderer.root.findAll((node) => node.type === "Pressable"
      && node.props.label === "移除 pub")[0];
    await act(async () => { removeButton().props.onPress(pressEvent); });
    await act(async () => { byLabel(renderer.root, "保存")[0].props.onPress(pressEvent); });
    await settle(act);
    assert.deepEqual(h.saved.at(-1).values.publicServers, []);
    assert.equal(h.toasts.at(-1).message, "设置已保存，将在下次交互式打开时装配", "正常删除成功");

    // 正常更新地址
    await act(async () => {
      const reloadButton = byLabel(renderer.root, "重载")[0];
      await reloadButton.props.onPress(pressEvent);
    });
    await settle(act);
    const urlInput = () => renderer.root.findAll((node) => node.type === "SettingsInput"
      && node.props.label === "pub 的地址")[0];
    // 重新添加后再更新地址（页面已刷新为空列表）
    const publicSwitch = renderer.root.findAll((node) => node.type === "SettingsSwitch"
      && node.props.label === "添加或修改无认证 HTTPS 服务")[0];
    if (!publicSwitch.props.value) await act(async () => { publicSwitch.props.onValueChange(true); });
    // 展开编辑区后输入框包含两个（pub 输入 + 地址）
    const inputs = renderer.root.findAll((node) => node.type === "SettingsInput")
      .filter((node) => node.props.label === "服务 ID" || node.props.label === "HTTPS 地址");
    await act(async () => { inputs[0].props.onChangeText("pub"); });
    await act(async () => { inputs[1].props.onChangeText("https://new.example.invalid/mcp"); });
    await act(async () => { byLabel(renderer.root, "加入")[0].props.onPress(pressEvent); });
    assert.equal(urlInput().props.initialValue, "https://new.example.invalid/mcp");
    await act(async () => { byLabel(renderer.root, "保存")[0].props.onPress(pressEvent); });
    await settle(act);
    assert.equal(h.toasts.at(-1).message, "设置已保存，将在下次交互式打开时装配", "正常新增/更新成功");
    assert.equal(h.saved.at(-1).values.publicServers[0].url, "https://new.example.invalid/mcp");

    // 并发回写旧地址：保存后必须指出未采用且不报成功
    mode = "stale";
    const beforeStale = h.toasts.length;
    await act(async () => { removeButton().props.onPress(pressEvent); });
    await act(async () => { byLabel(renderer.root, "保存")[0].props.onPress(pressEvent); });
    await settle(act);
    const unadopted = renderer.root.findAll((node) => node.type === "SettingsRow"
      && node.props.label === "未采用的服务");
    assert.equal(unadopted.length, 1);
    assert.ok(unadopted[0].props.hint.includes("pub"));
    assert.equal(h.toasts.at(-1).message, "设置已保存，但有未采用项");
    assert.equal(h.toasts.slice(beforeStale).some((toast) => /下次交互式打开时装配/.test(toast.message)), false);
  } finally {
    await close();
  }
});


test("真实文件存储：非法设置文档点击恢复前先核配置，未配置时原字节不变且 reset 零次；有配置可恢复", { skip: STORE ? false : missingSettingsStoreReason() }, async () => {
  const { PluginSettingsStore } = await import(pathToFileURL(STORE).href);
  for (const mode of ["unconfigured", "configured"]) {
    const root = await mkdtemp(join(tmpdir(), "paseo-invalid-reset-"));
    const home = join(root, "home");
    await mkdir(home, { recursive: true });
    const settingsDir = join(home, "plugin-settings", "paseo-agent-setup");
    await mkdir(settingsDir, { recursive: true });
    const docPath = join(settingsDir, "paseo-agent-setup.json");
    const invalidBytes = JSON.stringify({ version: 99, values: {} });
    await writeFile(docPath, invalidBytes);
    if (mode === "configured") {
      await writeFile(join(home, "agent-setup.json"), JSON.stringify({
        version: 1, providers: ["codex-cchp"],
        mcp: { enabled: false, servers: {} },
      }));
    }
    process.env.PASEO_HOME = home;
    delete process.env.PASEO_AGENT_SETUP_CONFIG;
    const store = new PluginSettingsStore(settingsDir, () => {});
    const registered = store.register(agentSetupSettings);
    const initial = await registered.read.handle({});
    assert.equal(initial.status, "invalid", "真实存储读为 invalid");
    let resetCalls = 0;
    let revision = initial.revision;
    const settings = {
      status: "invalid", error: "invalid settings document",
      get revision() { return revision; },
      saving: false, saveError: null,
      async save() { return false; },
      async reload() {},
      async reset() {
        resetCalls += 1;
        const result = await registered.reset.handle({ revision });
        if (result.status === "saved") { revision = result.revision; return true; }
        return false;
      },
    };
    globalThis.__PASEO_SETTINGS_HARNESS__ = {
      settings,
      rpcs: { "setup-metadata": async () => ({
        configured: mode === "configured",
        providers: [],
        settings: { mcpEnabled: false, servers: [], publicServers: [] },
        ignored: [],
        settingsAvailable: false,
        settingsRevision: null,
        mcp: { enabled: false, bridgeConfigured: false, servers: [] },
      }) },
      toast: { show() {}, error() {} },
    };
    const { AgentSetupSettings, close } = await loadSettings();
    const { create, act } = await import("react-test-renderer");
    const React = await import("react");
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    let renderer;
    await act(async () => {
      renderer = create(React.createElement(AgentSetupSettings, { theme: { colors: {} }, layout: { compact: true } }));
      await new Promise((resolve) => setImmediate(resolve));
    });
    try {
      await settle(act);
      const reset = byLabel(renderer.root, "重置")[0];
      if (mode === "unconfigured") {
        assert.equal(reset.props.disabled, true);
        await act(async () => { reset.props.onPress(pressEvent); });
        await settle(act);
        assert.equal(resetCalls, 0, "未配置时 reset 零次");
        assert.equal(await readFile(docPath, "utf8"), invalidBytes, "非法文档原字节不变");
      } else {
        assert.equal(reset.props.disabled, false);
        await act(async () => { reset.props.onPress(pressEvent); });
        await settle(act);
        assert.equal(resetCalls, 1, "有配置时可恢复并调用一次");
        const restored = await registered.read.handle({});
        assert.equal(restored.status, "ready", "重置后设置文档恢复为可读");
      }
    } finally {
      await close();
      delete process.env.PASEO_HOME;
      await rm(root, { recursive: true, force: true });
    }
  }
});

test("SI-A03 元数据 revision 先旧后新时恢复，不永久显示正在读取", async () => {
  let calls = 0;
  const { renderer, close, act } = await mount((harness) => {
    harness.state.settings.revision = "rev-2";
    harness.state.rpcs["setup-metadata"] = async () => {
      calls += 1;
      return {
        ...structuredClone(meta),
        settingsAvailable: true,
        settingsRevision: calls === 1 ? "rev-1" : "rev-2",
      };
    };
  });
  try {
    await settle(act, 30);
    assert.equal(calls, 2, "先收到旧 revision 后重试一次");
    assert.equal(byLabel(renderer.root, "保存").length, 1, "采用 rev-2 快照后进入设置页");
    assert.equal(renderer.root.findAll((node) => node.type === "Text"
      && node.props.children === "正在读取受信配置…").length, 0, "不永久停留在读取中");
    const onlyboxes = renderer.root.findAll((node) => node.type === "SettingsSwitch"
      && node.props.label === "onlyboxes")[0];
    assert.equal(onlyboxes.props.value, true, "表单来自恢复后的快照");
  } finally {
    await close();
  }
});

test("SI-A03 元数据一直停留在旧 revision 时有界重试并给出可重试错误", async () => {
  let calls = 0;
  let serverRevision = "rev-1";
  const { renderer, close, act } = await mount((harness) => {
    harness.state.settings.revision = "rev-2";
    harness.state.rpcs["setup-metadata"] = async () => {
      calls += 1;
      return {
        ...structuredClone(meta),
        settingsAvailable: true,
        settingsRevision: serverRevision,
      };
    };
  });
  try {
    await settle(act, 80);
    assert.equal(calls, 10, "重试次数有界");
    assert.equal(renderer.root.findAll((node) => node.type === "Text"
      && node.props.children === "正在读取受信配置…").length, 0, "不永久读取中");
    const alerts = renderer.root.findAll((node) => node.type === "Text"
      && node.props.accessibilityRole === "alert");
    assert.ok(alerts.some((node) => String(node.props.children).includes("版本尚未与当前设置同步")
      || String(node.props.children).includes("有限次重试")), "显示可重试错误");
    const retry = byLabel(renderer.root, "重试");
    assert.equal(retry.length, 1, "提供重试按钮");
    serverRevision = "rev-2";
    await act(async () => { retry[0].props.onPress(pressEvent); });
    await settle(act, 30);
    assert.ok(calls > 10, "重试重新请求元数据");
    assert.equal(byLabel(renderer.root, "保存").length, 1, "同步后恢复设置页");
  } finally {
    await close();
  }
});

test("角色保护和诊断可独立保存，重读只保留选中范围", async () => {
  const { renderer, h, close, act } = await mount((h) => {
    h.state.rpcs["setup-metadata"] = async () => {
      const current = structuredClone(meta);
      current.settings.roleGuard = h.saved.at(-1)?.values.roleGuard ??
        { enabled: false, diagnostics: false, providers: [] };
      return current;
    };
  });
  try {
    const toggle = (label) => renderer.root.findByProps({ label, value: false }).props.onValueChange(true);
    for (const label of ["创建保护", "装配诊断", "codex-cchp"]) await act(async () => toggle(label));
    await act(async () => { await byLabel(renderer.root, "保存")[0].props.onPress(pressEvent); });
    await settle(act);
    assert.deepEqual(h.saved[0].values.roleGuard, { enabled: true, diagnostics: true, providers: ["codex-cchp"] });
    assert.ok(h.toasts.some((toast) => /已保存/.test(toast.message)));
  } finally { await close(); }
});
