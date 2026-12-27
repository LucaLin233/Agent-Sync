import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import test from "node:test";
import ts from "typescript";

// react-native is stubbed only for Platform.OS; the plugin's own TS sources use
// ext(ensionless) bundler imports, so plain Node resolves them to .ts here.
const HOOK_SOURCE = `
export async function resolve(specifier, context, next) {
  if (specifier === "react-native") {
    return { url: "data:text/javascript,export const Platform = { get OS() { return globalThis.__FONT_OS__ ?? 'web'; } };", shortCircuit: true };
  }
  try { return await next(specifier, context); }
  catch (error) {
    if (specifier.startsWith(".") && !/\\.[cm]?[jt]sx?$/.test(specifier)) return next(specifier + ".ts", context);
    throw error;
  }
}
`;
register(`data:text/javascript,${encodeURIComponent(HOOK_SOURCE)}`);

const fonts = await import("../../client/fonts/index.ts");
const { installPluginFonts } = await import("../../client/web.ts");

const ofl = readFileSync(new URL("../../client/fonts/JETBRAINS-MONO-OFL.txt", import.meta.url), "utf8");
const EXPECTED_WOFF2_SHA256 = "71994b58182d2fc513ba3b7b540a23e4c9b27f75012c14c330229ee7ad0f228a";

const head = {
  children: [],
  appendChild(child) {
    head.children.push(child);
  },
};

let lastStyle = null;
let createdCount = 0;
globalThis.document = {
  head,
  createElement() {
    createdCount += 1;
    lastStyle = {
      localName: "style",
      textContent: "",
      remove() {
        const index = head.children.indexOf(this);
        if (index >= 0) head.children.splice(index, 1);
      },
    };
    return lastStyle;
  },
};

test("embedded JetBrains Mono bytes match the approved E hash and keep the full OFL", () => {
  const raw = Buffer.from(fonts.JETBRAINS_MONO_WOFF2_BASE64, "base64");
  assert.equal(raw.subarray(0, 4).toString("latin1"), "wOF2");
  assert.equal(createHash("sha256").update(raw).digest("hex"), EXPECTED_WOFF2_SHA256);
  assert.match(ofl, /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.match(ofl, /Copyright 2020 The JetBrains Mono Project Authors/);
  assert.equal(fonts.JETBRAINS_MONO_UNICODE_RANGE, "U+002D,U+002F,U+0041-005A,U+0061-007A");
  assert.equal(fonts.JETBRAINS_MONO_UNICODE_RANGE.includes("0030"), false, "digits keep the sans stack");
});

test("the @font-face uses this plugin's private family alias and the E unicode range", () => {
  assert.equal(fonts.PLUGIN_LATIN_FONT_FAMILY, "PaseoAgentToolsLatin");
  assert.notEqual(fonts.PLUGIN_LATIN_FONT_FAMILY, "JetBrains Mono");
  const css = fonts.jetbrainsMonoFontFaceCss(fonts.JETBRAINS_MONO_WOFF2_BASE64);
  assert.match(css, new RegExp(`^@font-face\\{font-family:"${fonts.PLUGIN_LATIN_FONT_FAMILY}";`));
  assert.match(css, /unicode-range:U\+002D,U\+002F,U\+0041-005A,U\+0061-007A;\}$/);
  assert.equal(css.includes('font-family:"JetBrains Mono"'), false, "no public family name in the sheet");
});

test("font policy applies only on web and native mobile keeps the caller's style untouched", () => {
  globalThis.__FONT_OS__ = "web";
  const webStack = fonts.fontFamilyFor("web");
  assert.ok(webStack.startsWith(`"${fonts.PLUGIN_LATIN_FONT_FAMILY}"`));
  assert.ok(webStack.includes("Microsoft YaHei"));
  assert.equal(fonts.fontFamilyFor("ios"), undefined);
  assert.equal(fonts.fontFamilyFor("android"), undefined);
  assert.equal(fonts.fontFamilyFor("windows"), undefined);
});

test("web sheet is installed by this plugin and removed on teardown without touching foreign styles", () => {
  globalThis.__FONT_OS__ = "web";
  const foreign = { localName: "style", textContent: "host", remove() {} };
  head.children.push(foreign);
  const stop = installPluginFonts();
  assert.equal(head.children.length, 2);
  assert.match(lastStyle.textContent, /data:font\/woff2;base64,/);
  assert.match(lastStyle.textContent, new RegExp(`font-family:"${fonts.PLUGIN_LATIN_FONT_FAMILY}"`));
  assert.match(lastStyle.textContent, /unicode-range:U\+002D,U\+002F,U\+0041-005A,U\+0061-007A/);
  stop();
  assert.deepEqual(head.children, [foreign], "teardown removes only this plugin's sheet");
  stop();
  assert.deepEqual(head.children, [foreign], "teardown is idempotent");
});

test("native platforms never create or inject a web font sheet", () => {
  const before = createdCount;
  globalThis.__FONT_OS__ = "ios";
  const stop = installPluginFonts();
  assert.equal(createdCount, before, "no style element on native");
  assert.equal(head.children.length, 1, "only the foreign style remains");
  stop();
  assert.equal(head.children.length, 1);
  globalThis.__FONT_OS__ = "web";
});

function loadTextModule(platform) {
  const compile = (relative) => ts.transpileModule(
    readFileSync(new URL(relative, import.meta.url), "utf8"),
    {
      fileName: relative,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    },
  ).outputText;
  const rnStub = {
    Platform: { OS: platform },
    Text: (props) => ({ host: "Text", props }),
    TextInput: (props) => ({ host: "TextInput", props }),
  };
  const jsxRuntime = { jsx: (type, props) => ({ type, props }) };
  const run = (code, requireFn) => {
    const module = { exports: {} };
    new Function("require", "module", "exports", code)(requireFn, module, module.exports);
    return module.exports;
  };
  const indexModule = run(compile("../../client/fonts/index.ts"), (id) => {
    if (id === "./jetbrains-mono-data.ts") return { JETBRAINS_MONO_WOFF2_BASE64: "" };
    throw new Error(`unexpected import ${id}`);
  });
  const textModule = run(compile("../../client/fonts/text.tsx"), (id) => {
    if (id === "./index.ts") return indexModule;
    if (id === "react-native") return rnStub;
    if (id === "react/jsx-runtime") return jsxRuntime;
    throw new Error(`unexpected import ${id}`);
  });
  return { Text: textModule.Text, TextInput: textModule.TextInput };
}

test("Text and TextInput put the private web face and tabular-nums first; caller overrides, native passes through", () => {
  const render = (element) => (typeof element.type === "function" ? element.type(element.props) : element);
  const web = loadTextModule("web");
  const caller = { color: "#ffffff", fontSize: 16 };
  const webText = render(web.Text({ style: caller, children: "abc" }));
  assert.equal(webText.host, "Text");
  assert.deepEqual(webText.props.style[0], { fontFamily: fonts.PLUGIN_FONT_STACK, fontVariant: ["tabular-nums"] });
  assert.equal(webText.props.style[1], caller);
  const webInput = render(web.TextInput({ style: caller, value: "x" }));
  assert.equal(webInput.host, "TextInput");
  assert.deepEqual(webInput.props.style[0], { fontFamily: fonts.PLUGIN_FONT_STACK, fontVariant: ["tabular-nums"] });
  assert.equal(webInput.props.style[1], caller);

  const override = { fontFamily: "Courier", fontVariant: ["small-caps"] };
  const overridden = render(web.Text({ style: override, children: "abc" }));
  const merged = overridden.props.style.reduce((all, item) => ({ ...all, ...item }), {});
  assert.equal(merged.fontFamily, "Courier", "caller fontFamily wins");
  assert.deepEqual(merged.fontVariant, ["small-caps"], "caller fontVariant wins");

  for (const platform of ["ios", "android", "windows"]) {
    const native = loadTextModule(platform);
    const nativeCaller = { color: "#ffffff" };
    const nativeText = render(native.Text({ style: nativeCaller, children: "abc" }));
    assert.equal(nativeText.props.style, nativeCaller, `${platform} Text style passes through untouched`);
    assert.equal(nativeText.props.style.fontFamily, undefined);
    assert.equal(nativeText.props.style.fontVariant, undefined);
    const nativeInput = render(native.TextInput({ style: nativeCaller, value: "x" }));
    assert.equal(nativeInput.props.style, nativeCaller, `${platform} TextInput style passes through untouched`);
  }
});
