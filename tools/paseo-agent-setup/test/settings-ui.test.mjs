// 组件级保存入口：直接调用真实设置页的“保存”动作，按手机端 Pressable 的调用形状
// 传入事件对象，核对保存载荷与反馈。React Native / Paseo UI 用薄桩替换，
// 保存、重读和错误反馈走真实组件代码；见 test/support/settings-harness.mjs。
import test from "node:test";
import assert from "node:assert/strict";
import { loadSettings } from "./support/settings-harness.mjs";

const pressEvent = { nativeEvent: { pageX: 10, pageY: 20, timestamp: 1 }, persist() {} };

const meta = {
  providers: ["codex-cchp", "claude-cchp"],
  effectiveProviders: ["codex-cchp", "claude-cchp"],
  settings: {
    providers: ["codex-cchp", "claude-cchp"], sharedEnabled: true, skillsEnabled: true,
    includeSkillIndex: true, mcpEnabled: true,
    servers: [
      { id: "keenable", enabled: false, providers: ["codex-cchp", "claude-cchp"] },
      { id: "onlyboxes", enabled: true, providers: ["codex-cchp", "claude-cchp"] },
    ],
    publicServers: [], disabledSkills: [],
  },
  ignored: [],
  shared: {
    enabled: true, includeSkillIndex: true, includeBackground: false,
    checkout: "/managed", skillsRoot: "/managed/skills", configured: true,
    startupArtifact: "/managed/AGENTS.md", maxStartupBytes: 65536,
    startup: { source: "artifact", text: "受信正文", defaultText: "受信正文", error: null },
    importedRoot: "/paseo/imported", managedError: null, importedError: null,
    managed: [
      { name: "luno-core", description: "core", enabled: true },
      { name: "luno-ops", description: "ops", enabled: true },
    ],
    imported: [{ name: "imported-skill", path: "/paseo/imported/imported-skill/SKILL.md",
      description: "imported", enabled: true }],
  },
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
      async reset() { return true; },
    },
    rpcs: {
      "setup-metadata": async () => structuredClone(meta),
      "skills.import": async () => { throw new Error("unused"); },
      "skills.remove": async () => { throw new Error("unused"); },
    },
    toast: { show(message, options) { toasts.push({ message, options }); }, error(message) { toasts.push({ message }); } },
  };
  return { state, saved, toasts, reloads: () => reloads };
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
    assert.equal(h.saved[0].values.sharedPrompt, "", "默认正文不固化为自定义");
    assert.deepEqual(h.saved[0].values.disabledSkills, []);
    assert.equal(h.saved[0].revision, "rev-1");
    assert.equal(h.reloads(), 1, "保存后重读设置文档");
    assert.ok(h.toasts.some((toast) => /已保存/.test(toast.message)));
  } finally {
    await close();
  }
});

test("受管与导入技能都能逐项切换并进入保存载荷", async () => {
  const { renderer, h, close, act } = await mount();
  try {
    const switches = renderer.root.findAll((node) => node.type === "SettingsSwitch");
    const ops = switches.find((node) => node.props.label === "luno-ops");
    const imported = switches.find((node) => node.props.label === "imported-skill");
    const core = switches.find((node) => node.props.label === "luno-core");
    assert.ok(ops && imported && core);
    assert.equal(core.props.disabled, true, "核心技能不能停用");
    await act(async () => { ops.props.onValueChange(false); });
    await act(async () => { imported.props.onValueChange(false); });
    await act(async () => {
      await byLabel(renderer.root, "保存")[0].props.onPress(pressEvent);
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.deepEqual(h.saved.at(-1).values.disabledSkills.sort(), ["imported-skill", "luno-ops"]);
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

test("保存回读期间 MCP 开关、技能开关与共享开关都禁用，结束后恢复", async () => {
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
    assert.equal(find("luno-ops").props.disabled, true, "技能开关同样禁用");
    assert.equal(find("技能索引").props.disabled, true, "共享开关同样禁用");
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

test("脏草稿时导入技能仍刷新技能清单且保留草稿", async () => {
  let imported = false;
  let requested = 0;
  const { renderer, h, close, act } = await mount((harness) => {
    harness.state.rpcs["setup-metadata"] = async () => {
      requested += 1;
      const next = structuredClone(meta);
      if (imported) {
        next.shared.imported.push({
          name: "fresh-skill", path: "/paseo/imported/fresh-skill/SKILL.md",
          description: "fresh", enabled: true,
        });
      }
      return next;
    };
    harness.state.rpcs["skills.import"] = async () => {
      imported = true;
      return { name: "fresh-skill", path: "/paseo/imported/fresh-skill", files: 1 };
    };
  });
  try {
    const switches = () => renderer.root.findAll((node) => node.type === "SettingsSwitch");
    // 先改 MCP 开关，制造未保存的脏草稿。
    await act(async () => {
      switches().find((node) => node.props.label === "onlyboxes").props.onValueChange(false);
    });
    assert.equal(switches().some((node) => node.props.label === "fresh-skill"), false);

    // 打开导入区，填链接并导入。
    await act(async () => {
      byLabel(renderer.root, "展开")[0].props.onPress(pressEvent);
    });
    const input = renderer.root.findAll((node) => node.type === "SettingsInput"
      && node.props.label === "公开链接")[0];
    await act(async () => { input.props.onChangeText("https://github.com/o/r/tree/main/skill"); });
    await act(async () => {
      await byLabel(renderer.root, "导入")[0].props.onPress(pressEvent);
    });
    await settle(act);

    // 导入成功后清单刷新：新技能可立即切换，同时草稿保留。
    const fresh = switches().find((node) => node.props.label === "fresh-skill");
    assert.ok(fresh, "新导入的技能出现在列表");
    assert.equal(switches().find((node) => node.props.label === "onlyboxes").props.value, false,
      "未保存的 MCP 草稿保留");
    assert.equal(requested, 2, "导入后重新读取元数据");

    // 新技能开关立即可用，并进入保存载荷；保存仍带旧 revision（如实冲突）。
    await act(async () => { fresh.props.onValueChange(false); });
    await act(async () => {
      await byLabel(renderer.root, "保存")[0].props.onPress(pressEvent);
    });
    await settle(act);
    assert.equal(h.saved.at(-1).revision, "rev-1");
    assert.deepEqual(h.saved.at(-1).values.disabledSkills, ["fresh-skill"]);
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
    await act(async () => { byLabel(renderer.root, "查看与编辑")[0].props.onPress(pressEvent); });
    assert.ok(byLabel(renderer.root, "保存").every((button) => button.props.disabled));
    assert.equal(byLabel(renderer.root, "恢复并保存")[0].props.disabled, true);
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
    const load = harness.state.rpcs["setup-metadata"];
    harness.state.rpcs["setup-metadata"] = async () => {
      const revision = harness.state.settings.revision;
      return {
        ...(await load()),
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
      .some((node) => node.props.hint.includes("新会话生效未确认")));
    assert.equal(byLabel(r2.root, "保存")[0].props.disabled, false, "有旧快照时允许修正后提交");
    await a2(async () => {
      r2.root.findAll((node) => node.type === "SettingsSwitch" && node.props.label === "onlyboxes")[0]
        .props.onValueChange(false);
    });
    await a2(async () => { save().props.onPress(pressEvent); });
    await settle(a2);
    assert.equal(h2.saved[1].revision, "rev-2");
    assert.deepEqual(h2.toasts.map((toast) => toast.message), ["设置已保存，新会话生效"]);
  } finally {
    await c2();
  }
});
