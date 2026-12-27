import { Platform } from "react-native";
import { JETBRAINS_MONO_WOFF2_BASE64, jetbrainsMonoFontFaceCss } from "./fonts/index.ts";

export const METRICS_PILL_ICON_TEST_ID = "a-paseo-tools-metrics-pill-icon";

type CssStyleDeclarationLike = {
  getPropertyValue(name: string): string;
};

type CssRuleLike = {
  selectorText?: string;
  style?: CssStyleDeclarationLike;
  cssRules?: ArrayLike<CssRuleLike>;
};

type StyleSheetLike = {
  cssRules: ArrayLike<CssRuleLike>;
};

type HeadChild = {
  localName: string;
  textContent: string | null;
  sheet?: StyleSheetLike | null;
  remove(): void;
};

type Head = {
  children: ArrayLike<HeadChild>;
  appendChild(child: HeadChild): void;
};

declare const document: {
  head: Head;
  createElement(tag: "style"): HeadChild;
};

declare const MutationObserver: new (callback: () => void) => {
  observe(target: Head, options: { childList: true }): void;
  disconnect(): void;
};

const METRICS_PILL_STYLE = `
[data-testid="composer-track-scroll"] :is(button, [role="button"]):has([data-testid="${METRICS_PILL_ICON_TEST_ID}"]) {
  height: 24px !important;
  min-height: 24px !important;
  padding: 0 10px !important;
  border-radius: 999px !important;
  border-color: var(--cp-rule) !important;
}
`;

// Chat Polish inserts and removes one stylesheet with its restyle switch. Its
// DOM markers and --cp-rule variable can remain after the stylesheet is removed,
// so the switch is read from the browser's parsed rules instead: a rule that
// targets Paseo's parent-agent pill and declares Chat Polish's capsule size.
// Text formatting, rule order and minification do not affect this.
const CHAT_POLISH_PILL_SELECTOR =
  /\[\s*data-testid\s*=\s*(?:"composer-parent-agent-pill"|'composer-parent-agent-pill'|composer-parent-agent-pill)\s*\]/i;

function declaresChatPolishPillSize(style: CssStyleDeclarationLike): boolean {
  return style.getPropertyValue("height") === "24px"
    && style.getPropertyValue("min-height") === "24px"
    && style.getPropertyValue("border-radius") === "999px";
}

function ruleIsChatPolishPill(rule: CssRuleLike): boolean {
  if (rule.selectorText && rule.style
    && CHAT_POLISH_PILL_SELECTOR.test(rule.selectorText)
    && declaresChatPolishPillSize(rule.style)) return true;
  if (!rule.cssRules) return false;
  for (const nested of Array.from(rule.cssRules)) {
    if (ruleIsChatPolishPill(nested)) return true;
  }
  return false;
}

function sheetHasChatPolishPill(sheet: StyleSheetLike): boolean {
  try {
    for (const rule of Array.from(sheet.cssRules)) {
      if (ruleIsChatPolishPill(rule)) return true;
    }
  } catch {
    // A stylesheet whose rules cannot be read cannot prove the switch is on.
  }
  return false;
}

function chatPolishPillActive(head: Head): boolean {
  for (const child of Array.from(head.children)) {
    if (child.localName === "style" && child.sheet && sheetHasChatPolishPill(child.sheet)) return true;
  }
  return false;
}

export function matchChatPolishMetricsPill(): () => void {
  if (Platform.OS !== "web" || typeof document === "undefined") return () => {};

  const head = document.head;
  const style = document.createElement("style");
  style.textContent = METRICS_PILL_STYLE;
  let applied = false;

  const sync = () => {
    const active = chatPolishPillActive(head);
    if (active === applied) return;
    applied = active;
    if (active) head.appendChild(style);
    else style.remove();
  };

  const observer = new MutationObserver(sync);
  observer.observe(head, { childList: true });
  sync();

  return () => {
    observer.disconnect();
    style.remove();
  };
}


/**
 * Adds the toolbox's own @font-face sheet on web only. It is owned by this
 * plugin's contribution and removed on teardown, independently of the other
 * plugin and of host styles.
 */
export function installPluginFonts(): () => void {
  if (Platform.OS !== "web" || typeof document === "undefined") return () => {};
  const style = document.createElement("style");
  style.textContent = jetbrainsMonoFontFaceCss(JETBRAINS_MONO_WOFF2_BASE64);
  const head = document.head;
  head.appendChild(style);
  let alive = true;
  return () => {
    if (!alive) return;
    alive = false;
    style.remove();
  };
}
