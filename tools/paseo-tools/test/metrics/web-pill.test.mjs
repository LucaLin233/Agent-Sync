import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

// client/web.ts imports react-native only for Platform.OS; this test runs the
// web branch in plain Node, so resolve that import to a two-line stub.
const HOOK_SOURCE = `
export async function resolve(specifier, context, next) {
  if (specifier === "react-native") {
    return { url: "data:text/javascript,export const Platform = { OS: 'web' };", shortCircuit: true };
  }
  return next(specifier, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(HOOK_SOURCE)}`);

const { matchChatPolishMetricsPill } = await import("../../client/web.ts");

function styleWith(rules) {
  return {
    localName: "style",
    textContent: "",
    sheet: { cssRules: rules },
    remove() {
      const index = head.children.indexOf(this);
      if (index >= 0) head.children.splice(index, 1);
    },
  };
}

function rule(selectorText, declarations) {
  return {
    selectorText,
    style: { getPropertyValue: (name) => declarations[name] ?? "" },
  };
}

const head = {
  children: [],
  appendChild(child) {
    head.children.push(child);
  },
};

let notify = () => {};
globalThis.document = {
  head,
  createElement() {
    return styleWith([]);
  },
};
globalThis.MutationObserver = class {
  constructor(callback) {
    notify = callback;
  }
  observe() {}
  disconnect() {}
};

test("the Chat Polish switch is read from parsed pill rules, not stylesheet text or leftover markers", () => {
  const cleanup = matchChatPolishMetricsPill();
  assert.equal(head.children.length, 0, "off at start");

  // Leftovers after the switch is off: a marker in style text and --cp-rule
  // still set on the root. Neither proves the capsule rule is in effect.
  const leftover = styleWith([]);
  leftover.textContent = '[data-testid="composer-parent-agent-pill"]) { height: 24px';
  document.documentElement = { style: { getPropertyValue: () => "var(--cp-rule)" } };
  head.appendChild(leftover);
  notify();
  assert.equal(head.children.length, 1, "leftover markers alone must not enable the override");

  // The real rule, however it is formatted, is parsed into selectorText and
  // declarations: activate on its semantics, not its source text.
  const polish = styleWith([
    rule('[data-testid = "composer-parent-agent-pill"]', {
      height: "24px",
      "min-height": "24px",
      "border-radius": "999px",
    }),
  ]);
  head.appendChild(polish);
  notify();
  assert.equal(head.children.length, 3, "matching parsed rule enables the pill override");

  // A pill rule with another size is not Chat Polish's capsule.
  polish.sheet.cssRules = [
    rule('[data-testid="composer-parent-agent-pill"]', { height: "32px", "min-height": "32px" }),
  ];
  notify();
  assert.equal(head.children.length, 2, "a different pill size must not keep the override on");

  // Switch back on, then off by removing the stylesheet; the override follows.
  polish.sheet.cssRules = [
    rule(':is([data-testid="subagents-track-header"], [data-testid="composer-parent-agent-pill"])', {
      height: "24px",
      "min-height": "24px",
      "border-radius": "999px",
    }),
  ];
  notify();
  assert.equal(head.children.length, 3, "switch on");
  polish.remove();
  notify();
  assert.equal(head.children.length, 1, "switch off removes the override while leftovers remain");

  cleanup();
  assert.equal(head.children.length, 1, "cleanup removes the override and keeps foreign styles");
});
