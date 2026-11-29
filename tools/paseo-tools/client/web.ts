import { Platform } from "react-native";

export const METRICS_PILL_ICON_TEST_ID = "a-paseo-tools-metrics-pill-icon";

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

// Chat Polish inserts and removes this stylesheet with its restyle switch.
// Its DOM markers can remain on mounted controls after the stylesheet is removed.
const CHAT_POLISH_PILL_RULE = '[data-testid="composer-parent-agent-pill"]) { height: 24px';

export function matchChatPolishMetricsPill(): () => void {
  if (Platform.OS !== "web" || typeof document === "undefined") return () => {};

  const head = document.head;
  const style = document.createElement("style");
  style.textContent = METRICS_PILL_STYLE;
  let applied = false;

  const sync = () => {
    const active = Array.from(head.children).some(
      (child) => child.localName === "style" && child.textContent?.includes(CHAT_POLISH_PILL_RULE),
    );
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
