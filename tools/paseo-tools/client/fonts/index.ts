export { JETBRAINS_MONO_WOFF2_BASE64 } from "./jetbrains-mono-data.ts";

/**
 * JetBrains Mono is bundled only for the Latin glyphs the approved Prism
 * artboard limits it to (letters, hyphen and slash). Digits stay outside the
 * unicode-range, so standalone numbers keep the sans-serif stack with
 * tabular figures, as in the artboard.
 */
export const JETBRAINS_MONO_UNICODE_RANGE = "U+002D,U+002F,U+0041-005A,U+0061-007A";

/**
 * Private family alias for this plugin's @font-face sheet. It must stay out of
 * the public "JetBrains Mono" family so no host or other plugin sheet can pick
 * it up, and both the CSS sheet and Text stack below use this one name.
 */
export const PLUGIN_LATIN_FONT_FAMILY = "PaseoAgentToolsLatin";

/**
 * Plugin-owned text stack: English letters resolve to this plugin's private
 * JetBrains Mono alias, Chinese falls back to the system Microsoft YaHei on
 * Windows (not bundled), and digits use the sans-serif fallback.
 */
export const PLUGIN_FONT_STACK =
  '"' + PLUGIN_LATIN_FONT_FAMILY + '","Segoe UI","Microsoft YaHei","PingFang SC",system-ui,sans-serif';

/**
 * Native mobile keeps its system font; the bundled web face and this stack
 * are for the web/desktop surface only, so native and native mobile get
 * undefined and keep the host's default font unchanged.
 */
export function fontFamilyFor(platform?: string): string | undefined {
  if (platform === "web") return PLUGIN_FONT_STACK;
  return undefined;
}

export function jetbrainsMonoFontFaceCss(base64: string): string {
  return `@font-face{font-family:"${PLUGIN_LATIN_FONT_FAMILY}";src:url("data:font/woff2;base64,${base64}") format("woff2");font-style:normal;font-weight:100 800;font-display:swap;unicode-range:${JETBRAINS_MONO_UNICODE_RANGE};}`;
}
