import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

// The plugin ships TSX with bundler-style extensionless imports and React
// Native primitives. This harness transpiles only the settings screen and
// provides a minimal hook runtime plus stubbed SDK/UI primitives, so the real
// component state machine is what runs in these tests.
const SOURCE = ts.transpileModule(
  readFileSync(new URL("../../client/titles/settings.tsx", import.meta.url), "utf8"),
  {
    fileName: "client/titles/settings.tsx",
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  },
).outputText;

const UI = {
  SettingsAction: "SettingsAction",
  SettingsCard: "SettingsCard",
  SettingsSection: "SettingsSection",
  SettingsSelect: "SettingsSelect",
  SettingsSwitch: "SettingsSwitch",
};

function createRuntime({ getSettings, getLoadCatalog }) {
  const stateSlots = [];
  const refSlots = [];
  const effectSlots = [];
  let cursor = 0;
  let rendering = false;
  let dirty = false;
  let mounted = true;
  let tree = null;

  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in stateSlots)) stateSlots[index] = typeof initial === "function" ? initial() : initial;
      const setState = (next) => {
        if (!mounted) return;
        const value = typeof next === "function" ? next(stateSlots[index]) : next;
        if (Object.is(value, stateSlots[index])) return;
        stateSlots[index] = value;
        schedule();
      };
      return [stateSlots[index], setState];
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in refSlots)) refSlots[index] = { current: initial };
      return refSlots[index];
    },
    useEffect(effect, deps) {
      const index = cursor++;
      const previous = effectSlots[index];
      const changed = !previous || !deps || !previous.deps || deps.length !== previous.deps.length ||
        deps.some((value, position) => !Object.is(value, previous.deps[position]));
      if (changed) {
        effectSlots[index] = { effect, deps, pending: true, cleanup: previous?.cleanup };
      }
    },
  };
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const jsxRuntime = { jsx, jsxs: jsx, Fragment: "Fragment" };

  const module = { exports: {} };
  const requireFn = (id) => {
    switch (id) {
      case "react": return react;
      case "react/jsx-runtime": return jsxRuntime;
      case "react-native": return { View: "View" };
      case "../fonts/text": return { Text: "Text" };
      case "../../shared/titles/settings": return { CHINESE_TITLES_SETTINGS: { id: "chinese-titles" } };
      case "../../shared/titles/rpc": return { titleCatalogRpc: { name: "chinese-titles.provider-catalog" } };
      case "@getpaseo/plugin/client": return {
        useSettings: () => getSettings(),
        useRpc: () => getLoadCatalog(),
      };
      case "@getpaseo/plugin/client/ui": return UI;
      default: throw new Error(`unexpected import ${id}`);
    }
  };
  new Function("require", "module", "exports", SOURCE)(requireFn, module, module.exports);

  const runEffects = () => {
    for (let index = 0; index < effectSlots.length; index += 1) {
      const slot = effectSlots[index];
      if (!slot?.pending) continue;
      slot.pending = false;
      if (typeof slot.cleanup === "function") slot.cleanup();
      slot.cleanup = undefined;
      const cleanup = slot.effect();
      if (typeof cleanup === "function") slot.cleanup = cleanup;
    }
  };
  const renderNow = () => {
    if (!mounted) return tree;
    if (rendering) {
      dirty = true;
      return tree;
    }
    rendering = true;
    do {
      dirty = false;
      cursor = 0;
      tree = module.exports.ChineseTitlesSettingsScreen({
        theme: { colors: { foreground: "#fff", foregroundMuted: "#aaa", statusDanger: "#f00" } },
      });
      runEffects();
    } while (dirty);
    rendering = false;
    return tree;
  };
  const schedule = () => {
    if (!mounted) return;
    if (rendering) {
      dirty = true;
      return;
    }
    renderNow();
  };
  const unmount = () => {
    mounted = false;
    for (const slot of effectSlots) {
      if (typeof slot?.cleanup === "function") slot.cleanup();
      if (slot) slot.cleanup = undefined;
    }
  };

  return {
    render: renderNow,
    rerender: renderNow,
    unmount,
    tree: () => tree,
  };
}

const DEFAULT_VALUES = {
  enabled: true,
  autoNameProjects: true,
  autoNameWorkspaces: true,
  autoNameSessions: true,
  provider: "",
  model: "",
  thinkingOptionId: "",
  projectMaxChars: 20,
  titleMaxChars: 28,
  paseoBin: "paseo",
};

const PROVIDER_CATALOG = {
  providers: [{
    id: "cchp",
    label: "CCHP",
    models: [{
      id: "m1",
      label: "Model 1",
      isDefault: true,
      thinkingOptions: [{ id: "low", label: "Low", isDefault: true }],
    }],
  }],
};

function makeHarness(overrides = {}) {
  let revisionNumber = Number(String(overrides.revision ?? "r1").replace(/\D/g, "")) || 1;
  let loadCalls = 0;
  let rerender = () => {};
  const settings = {
    status: "ready",
    values: { ...DEFAULT_VALUES, ...(overrides.values ?? {}) },
    revision: overrides.revision ?? "r1",
    saving: false,
    saveError: null,
    saveCalls: [],
    onSave: overrides.onSave ?? null,
    async save(values, revision) {
      settings.saveCalls.push({ values: { ...values }, revision });
      settings.saveError = null;
      let ok;
      if (settings.onSave) {
        ok = await settings.onSave(values, revision);
      } else {
        settings.values = { ...values };
        settings.revision = `r${++revisionNumber}`;
        ok = true;
      }
      rerender();
      return ok;
    },
    async reload() {},
    async reset() { return true; },
  };
  const loadCatalog = async () => {
    loadCalls += 1;
    if (overrides.catalog) return overrides.catalog(settings, loadCalls);
    return PROVIDER_CATALOG;
  };
  const runtime = createRuntime({ getSettings: () => settings, getLoadCatalog: () => loadCatalog });
  rerender = runtime.rerender;
  runtime.render();
  return { settings, runtime, loadCalls: () => loadCalls };
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
}

function walk(node, visit) {
  if (!node || typeof node !== "object") return;
  visit(node);
  const children = node.props?.children;
  if (Array.isArray(children)) {
    for (const child of children) walk(child, visit);
  } else {
    walk(children, visit);
  }
}

function byLabel(tree, type, label) {
  let found = null;
  walk(tree, (node) => {
    if (!found && node.type === type && node.props?.label === label) found = node;
  });
  assert.ok(found, `missing ${type} labelled ${label}`);
  return found;
}

function action(tree) {
  let found = null;
  walk(tree, (node) => {
    if (!found && node.type === "SettingsAction" && node.props?.label === "保存设置") found = node;
  });
  return found;
}

function visibleText(tree) {
  const parts = [];
  walk(tree, (node) => {
    if (node.type !== "Text") return;
    const children = node.props?.children;
    if (typeof children === "string") parts.push(children);
    else if (Array.isArray(children)) parts.push(children.filter((child) => typeof child === "string").join(""));
  });
  return parts.join("\n");
}

test("editing a setting then toggling the master switch keeps the pending draft", async () => {
  const { settings, runtime } = makeHarness();
  await flush();

  byLabel(runtime.tree(), "SettingsSwitch", "新会话标题").props.onValueChange(false);
  assert.ok(action(runtime.tree()), "editing creates a pending draft");

  byLabel(runtime.tree(), "SettingsSwitch", "启用中文标题").props.onValueChange(false);
  await flush();

  assert.equal(settings.saveCalls.length, 1);
  assert.deepEqual(settings.saveCalls[0], {
    values: { ...DEFAULT_VALUES, enabled: false },
    revision: "r1",
  });
  assert.ok(action(runtime.tree()), "the master switch must not clear the pending draft");
  assert.equal(byLabel(runtime.tree(), "SettingsSwitch", "新会话标题").props.value, false);
  assert.equal(byLabel(runtime.tree(), "SettingsSwitch", "启用中文标题").props.value, false);

  // The draft remains saveable after the switch saved and advanced the revision.
  action(runtime.tree()).props.onPress();
  await flush();
  assert.equal(settings.saveCalls.length, 2);
  assert.equal(settings.saveCalls[1].revision, "r2");
  assert.equal(settings.saveCalls[1].values.autoNameSessions, false);
  assert.equal(settings.saveCalls[1].values.enabled, false);
  assert.equal(action(runtime.tree()), null, "a successful draft save clears it");
});

test("a concurrent version conflict is shown and the draft stays open", async () => {
  const { settings, runtime } = makeHarness();
  await flush();
  byLabel(runtime.tree(), "SettingsSwitch", "新会话标题").props.onValueChange(false);

  settings.onSave = async () => {
    settings.saveError = "revision_mismatch";
    return false;
  };
  action(runtime.tree()).props.onPress();
  await flush();

  const conflict = visibleText(runtime.tree());
  assert.match(conflict, /冲突/);
  assert.match(conflict, /revision_mismatch/);
  assert.ok(action(runtime.tree()), "a failed save keeps the draft");
  assert.equal(byLabel(runtime.tree(), "SettingsSwitch", "新会话标题").props.value, false);
});

test("a non-conflict save error is shown verbatim and the draft stays open", async () => {
  const { settings, runtime } = makeHarness();
  await flush();
  byLabel(runtime.tree(), "SettingsSwitch", "新项目侧栏名称").props.onValueChange(false);

  settings.onSave = async () => {
    settings.saveError = "disk full";
    return false;
  };
  action(runtime.tree()).props.onPress();
  await flush();

  const message = visibleText(runtime.tree());
  assert.match(message, /disk full/);
  assert.match(message, /保存失败/);
  assert.ok(action(runtime.tree()), "a failed save keeps the draft");
});

test("a failed master-switch save reports the conflict and keeps the draft", async () => {
  const { settings, runtime } = makeHarness();
  await flush();
  byLabel(runtime.tree(), "SettingsSwitch", "新会话标题").props.onValueChange(false);

  settings.onSave = async () => {
    settings.saveError = "revision_mismatch";
    return false;
  };
  byLabel(runtime.tree(), "SettingsSwitch", "启用中文标题").props.onValueChange(false);
  await flush();

  assert.match(visibleText(runtime.tree()), /冲突/);
  assert.ok(action(runtime.tree()), "a failed switch save keeps the pending draft");
  assert.equal(byLabel(runtime.tree(), "SettingsSwitch", "新会话标题").props.value, false);
});

test("entering while disabled and enabling reloads the provider catalog", async () => {
  const emptyWhenDisabled = (settings) => (settings.values.enabled ? PROVIDER_CATALOG : { providers: [] });
  const { settings, runtime, loadCalls } = makeHarness({
    values: { enabled: false },
    catalog: emptyWhenDisabled,
  });
  await flush();
  const beforeEnable = loadCalls();
  assert.equal(byLabel(runtime.tree(), "SettingsSelect", "Provider").props.options.some((option) => option.value === "cchp"), false);

  byLabel(runtime.tree(), "SettingsSwitch", "启用中文标题").props.onValueChange(true);
  await flush();
  assert.ok(loadCalls() > beforeEnable, "enabling the switch reloads the provider catalog");
  assert.ok(byLabel(runtime.tree(), "SettingsSelect", "Provider").props.options.some((option) => option.value === "cchp"));

  // Turning it off and on again reloads the catalog again.
  byLabel(runtime.tree(), "SettingsSwitch", "启用中文标题").props.onValueChange(false);
  await flush();
  const beforeSecondEnable = loadCalls();
  byLabel(runtime.tree(), "SettingsSwitch", "启用中文标题").props.onValueChange(true);
  await flush();
  assert.ok(loadCalls() > beforeSecondEnable);
  assert.ok(byLabel(runtime.tree(), "SettingsSelect", "Provider").props.options.some((option) => option.value === "cchp"));

  // Leaving the page while disabled and re-entering, then enabling, also loads it.
  byLabel(runtime.tree(), "SettingsSwitch", "启用中文标题").props.onValueChange(false);
  await flush();
  runtime.unmount();
  const second = makeHarness({ values: { ...settings.values, enabled: false }, catalog: emptyWhenDisabled });
  await flush();
  assert.equal(byLabel(second.runtime.tree(), "SettingsSelect", "Provider").props.options.some((option) => option.value === "cchp"), false);
  const beforeReenterEnable = second.loadCalls();
  byLabel(second.runtime.tree(), "SettingsSwitch", "启用中文标题").props.onValueChange(true);
  await flush();
  assert.ok(second.loadCalls() > beforeReenterEnable);
  assert.ok(byLabel(second.runtime.tree(), "SettingsSelect", "Provider").props.options.some((option) => option.value === "cchp"));
});


test("a switch save advances the draft only when the committed document matches the expected switch document", async () => {
  const { settings, runtime } = makeHarness();
  await flush();
  byLabel(runtime.tree(), "SettingsSwitch", "新会话标题").props.onValueChange(false);
  const expected = { ...DEFAULT_VALUES, enabled: false };
  settings.onSave = async () => {
    settings.values = { ...expected };
    settings.revision = "r2";
    return true;
  };
  byLabel(runtime.tree(), "SettingsSwitch", "启用中文标题").props.onValueChange(false);
  await flush();
  action(runtime.tree()).props.onPress();
  await flush();
  assert.equal(settings.saveCalls.at(-1).revision, "r2");
  assert.equal(settings.saveCalls.at(-1).values.autoNameSessions, false);
  assert.equal(action(runtime.tree()), null, "the matched r2 document lets the draft save cleanly");
});

test("a switch save that resolves directly on r3 with different projectMaxChars does not advance the draft", async () => {
  const { settings, runtime } = makeHarness();
  await flush();
  byLabel(runtime.tree(), "SettingsSwitch", "新会话标题").props.onValueChange(false);
  const expected = { ...DEFAULT_VALUES, enabled: false };
  settings.onSave = async () => {
    // The switch committed r2, then a remote client saved r3 with projectMaxChars=30
    // before this save call resolved and rendered.
    settings.values = { ...expected, projectMaxChars: 30 };
    settings.revision = "r3";
    return true;
  };
  byLabel(runtime.tree(), "SettingsSwitch", "启用中文标题").props.onValueChange(false);
  await flush();

  settings.onSave = async () => {
    settings.saveError = "revision_mismatch";
    return false;
  };
  action(runtime.tree()).props.onPress();
  await flush();
  assert.equal(settings.saveCalls.at(-1).revision, "r1", "the draft must keep its old base revision instead of submitting r3");
  assert.notEqual(settings.saveCalls.at(-1).revision, "r3");
  assert.match(visibleText(runtime.tree()), /冲突/);
  assert.ok(action(runtime.tree()), "the mismatched switch save keeps the draft open");
});

test("a delayed remote r3 arriving while the switch revision is pending does not advance the draft", async () => {
  const { settings, runtime } = makeHarness();
  await flush();
  byLabel(runtime.tree(), "SettingsSwitch", "新会话标题").props.onValueChange(false);
  const expected = { ...DEFAULT_VALUES, enabled: false };
  settings.onSave = async () => true;
  byLabel(runtime.tree(), "SettingsSwitch", "启用中文标题").props.onValueChange(false);
  await flush();

  // While the switch save's revision is still pending, a remote save lands on
  // r3 changing an unrelated field; the effect must not move the draft to r3.
  settings.values = { ...expected, projectMaxChars: 30 };
  settings.revision = "r3";
  runtime.rerender();
  await flush();

  settings.onSave = async () => {
    settings.saveError = "revision_mismatch";
    return false;
  };
  action(runtime.tree()).props.onPress();
  await flush();
  assert.equal(settings.saveCalls.at(-1).revision, "r1");
  assert.match(visibleText(runtime.tree()), /冲突/);
});

test("a delayed saveError from the SDK replaces the generic failure text", async () => {
  for (const [saveError, pattern] of [["revision_mismatch", /冲突/], ["disk full", /disk full/]]) {
    const { settings, runtime } = makeHarness();
    await flush();
    byLabel(runtime.tree(), "SettingsSwitch", "新会话标题").props.onValueChange(false);
    settings.onSave = async () => false;
    action(runtime.tree()).props.onPress();
    await flush();
    assert.match(visibleText(runtime.tree()), /保存失败/);

    // The failed save resolved before the SDK published saveError.
    settings.saveError = saveError;
    runtime.rerender();
    await flush();
    const message = visibleText(runtime.tree());
    assert.match(message, pattern, `delayed ${saveError} is shown`);
    assert.ok(action(runtime.tree()), "the draft stays open after a delayed failure");
  }
});

test("a delayed saveError after a failed master-switch save is shown", async () => {
  const { settings, runtime } = makeHarness();
  await flush();
  byLabel(runtime.tree(), "SettingsSwitch", "新会话标题").props.onValueChange(false);
  settings.onSave = async () => false;
  byLabel(runtime.tree(), "SettingsSwitch", "启用中文标题").props.onValueChange(false);
  await flush();
  settings.saveError = "revision_mismatch";
  runtime.rerender();
  await flush();
  assert.match(visibleText(runtime.tree()), /冲突/);
  assert.match(visibleText(runtime.tree()), /revision_mismatch/);
  assert.ok(action(runtime.tree()), "the draft stays open");
});
