// 组件级夹具：用 TypeScript 转译真实 client/settings.tsx，再把 React Native 与
// Paseo UI 换成按官方契约调用 onPress(props) 的薄桩。Pressable 的桩仍以事件对象
// 调用 onPress，和手机端真实行为一致；这不是真机点击，见测试说明。
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const SOURCE_ROOT = fileURLToPath(new URL("../..", import.meta.url));

const RN_STUB = `
import React from "react";
const host = (name) => (props) => React.createElement(name, props, props.children);
const flat = (style) => Array.isArray(style)
  ? style.reduce((merged, item) => ({ ...merged, ...flat(item) }), {})
  : (style ?? {});
export const View = host("View");
export const Text = (props) => React.createElement("Text", { ...props, style: flat(props.style) }, props.children);
export const Pressable = host("Pressable");
export const TextInput = (props) => React.createElement("TextInput", { ...props, style: flat(props.style) }, props.children);
export const ScrollView = host("ScrollView");
export const Platform = { get OS() { return globalThis.__FONT_TEST_OS__ ?? "web"; } };
export function useWindowDimensions() { return { width: 390, height: 844 }; }
`;

const CLIENT_STUB = `
export function useSettings() { return globalThis.__PASEO_SETTINGS_HARNESS__.settings; }
export function useRpc(contract) { return globalThis.__PASEO_SETTINGS_HARNESS__.rpcs[contract.name]; }
`;

const UI_STUB = `
import React from "react";
import { Pressable } from "react-native";
const host = (name) => (props) => React.createElement(name, props, props.children);
export const SettingsSection = host("SettingsSection");
export const SettingsCard = host("SettingsCard");
export const SettingsRow = host("SettingsRow");
export const SettingsSwitch = host("SettingsSwitch");
export const SettingsInput = host("SettingsInput");
export const TextInput = host("TextInput");
export const SettingsAction = (props) => React.createElement(Pressable, {
  accessibilityLabel: props.actionLabel, disabled: props.disabled, label: props.label,
  onPress: props.onPress,
});
const ModalBase = (props) => (props.open ? React.createElement("Modal", props, props.children) : null);
export const Modal = Object.assign(ModalBase, { Content: host("ModalContent") });
export function useToast() { return globalThis.__PASEO_SETTINGS_HARNESS__.toast; }
`;

const FILES = [
  "client/settings.tsx",
  "client/save.ts",
  "shared/metadata.ts",
  "shared/settings.ts",
  "client/fonts/text.tsx",
  "client/fonts/index.ts",
  "client/fonts/jetbrains-mono-data.ts",
];

export async function loadSettings(sourceRoot = SOURCE_ROOT) {
  const root = await mkdtemp(join(tmpdir(), "paseo-settings-ui-"));
  await symlink(join(REPO, "node_modules"), join(root, "node_modules"), "dir");
  for (const file of FILES) {
    const source = join(sourceRoot, file);
    if (!existsSync(source)) continue;
    const output = ts.transpileModule(await (await import("node:fs/promises")).readFile(source, "utf8"), {
      fileName: file,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;
    const target = join(root, file.replace(/\.tsx?$/, ".js"));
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

  const module = await import(pathToFileURL(join(root, "client", "settings.js")).href);
  return {
    AgentSetupSettings: module.AgentSetupSettings,
    async close() {
      await rm(root, { recursive: true, force: true });
    },
  };
}
