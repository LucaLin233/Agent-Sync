import { Platform } from "react-native";
import { JETBRAINS_MONO_WOFF2_BASE64, jetbrainsMonoFontFaceCss } from "./fonts/index";

type HeadChild = {
  localName: string;
  textContent: string | null;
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


/**
 * Adds this plugin's own @font-face sheet on web only. The sheet stays inside
 * this plugin's contribution: removing it on teardown leaves the host font
 * and any other plugin's sheet untouched, so the two plugins remain
 * independently installable and removable.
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
