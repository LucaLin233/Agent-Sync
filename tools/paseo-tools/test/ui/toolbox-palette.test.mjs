import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { actionPalette, toolboxColors } from "../../client/ui/toolbox.ts";

// The panels are native screens: surfaces, borders, text and status must be the
// host's own slots, and only the series tones plus the terracotta selection /
// action colour come from the cards artboard.
const LIGHT = {
  surface0: "#ffffff", surface1: "#fafafa", surface2: "#f4f4f5", border: "#e4e4e7",
  foreground: "#111111", foregroundMuted: "#666666", accent: "#10b981", accentForeground: "#ffffff",
  statusSuccess: "#16a34a", statusWarning: "#d97706", statusDanger: "#dc2626",
};
const DARK = {
  surface0: "#18181b", surface1: "#1f1f22", surface2: "#27272a", border: "#333336",
  foreground: "#ececec", foregroundMuted: "#999999", accent: "#10b981", accentForeground: "#000000",
  statusSuccess: "#4ade80", statusWarning: "#fbbf24", statusDanger: "#f87171",
};

function channel(v) {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function luminance(hex) {
  const h = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("host surfaces, borders, text and status pass through unchanged", () => {
  for (const host of [LIGHT, DARK]) {
    const colors = toolboxColors(host);
    for (const slot of ["surface0", "surface1", "surface2", "border", "foreground", "foregroundMuted", "accent", "statusSuccess", "statusWarning", "statusDanger"]) {
      assert.equal(colors[slot], host[slot], slot);
    }
  }
});

test("series tones follow the artboard's light and dark sets", () => {
  const light = toolboxColors(LIGHT);
  assert.deepEqual([light.chart1, light.chart2, light.chart3, light.chart4], ["#3d6fb4", "#7b5cb8", "#2a9688", "#c2643f"]);
  const dark = toolboxColors(DARK);
  assert.deepEqual([dark.chart1, dark.chart2, dark.chart3, dark.chart4], ["#6b9be0", "#a487e0", "#4cbfb1", "#d9774f"]);
});

test("the title panel has one interaction colour: the artboard blue", () => {
  const light = actionPalette(toolboxColors(LIGHT));
  assert.equal(light.mark, "#3d6fb4");
  assert.equal(light.action, "#3d6fb4");
  assert.equal(light.selectedEdge, "#3d6fb4");
  // The host accent is green in the user's theme; it must not leak in.
  assert.notEqual(light.action, LIGHT.accent);
  // Primary-button text: white on #3d6fb4 is 5.08:1, above AA 4.5.
  assert.ok(contrast(light.actionText, light.action) >= 4.5, "light primary");
  const dark = actionPalette(toolboxColors(DARK));
  assert.equal(dark.action, "#6b9be0");
  // Near-black on #6b9be0 is 6.49:1.
  assert.ok(contrast(dark.actionText, dark.action) >= 4.5, "dark primary");
});

test("OptionCard takes the panel tone instead of the host accent", () => {
  const parts = readFileSync(new URL("../../client/ui/parts.tsx", import.meta.url), "utf8");
  assert.match(parts, /const accent = tone \?\? colors\.foreground;/);
  assert.match(parts, /borderColor: selected \? accent : colors\.border/);
  assert.match(parts, /backgroundColor: selected \? withAlpha\(accent, 0\.1\) : colors\.surface1/);
  assert.doesNotMatch(parts, /selected \? colors\.accent/);
  // The title panel feeds the same blue to session and scope cards.
  const titles = readFileSync(new URL("../../client/titles/regenerate.tsx", import.meta.url), "utf8");
  const tones = titles.match(/tone=\{accent\.mark\}/g) ?? [];
  assert.ok(tones.length >= 2, `session + scope tones: ${tones.length}`);
  // Desktop scope cards stretch to one height.
  assert.match(titles, /<OptionCard\s+grow\s+tone=\{accent\.mark\}/);
});

test("the panels do not paint a full-page background", () => {
  const metrics = readFileSync(new URL("../../client/metrics/panel.tsx", import.meta.url), "utf8");
  const titles = readFileSync(new URL("../../client/titles/regenerate.tsx", import.meta.url), "utf8");
  for (const [name, source] of [["metrics", metrics], ["titles", titles]]) {
    assert.doesNotMatch(source, /backgroundColor: colors\.surface0/, name);
    assert.doesNotMatch(source, /backgroundColor: "#f4f3ef"|backgroundColor: "#141413"/, name);
  }
  // Native page: the panel keeps flex only, the card keeps the host surface.
  assert.match(metrics, /style=\{\{ flex: 1 \}\}/);
  assert.match(metrics, /backgroundColor: colors\.surface1/);
});

test("usage meters bind cumulative to chart-1 and recent to chart-2", () => {
  const metrics = readFileSync(new URL("../../client/metrics/panel.tsx", import.meta.url), "utf8");
  assert.match(metrics, /<CacheMeter rate=\{cumulativeRate\} colors=\{colors\} tone=\{palette\.chart1\} \/>/);
  assert.match(metrics, /<CacheMeter rate=\{recentRate\} colors=\{colors\} tone=\{palette\.chart2\} \/>/);
  // One meter primitive, tone passed in: there is no hard-coded accent fill left.
  assert.doesNotMatch(metrics, /height: 6,[\s\S]{0,200}backgroundColor: colors\.accent \}\}/);
});

test("monitor series: CPU blue, memory purple, disk teal, network terracotta", () => {
  const monitor = readFileSync(new URL("../../client/monitor/monitor.tsx", import.meta.url), "utf8");
  const reading = (label) => monitor.match(new RegExp(`label: "${label}"[^\\n]*tone: colors\\.(\\w+)`))?.[1];
  assert.equal(reading("CPU"), "chart1");
  assert.equal(reading("内存"), "chart2");
  assert.equal(reading("硬盘"), "chart3");
  // The 2x2 cards and the folded trends share the footer's series tones.
  // The disk label is chosen by scope, so match its ternary head.
  const pairs = [["CPU", "chart1", "cpuRuns"], ["内存", "chart2", "memoryRuns"], ["? \"系统盘 /\"", "chart3", "diskRuns"], ["网络 ↓ 下行", "chart4", "rxRuns"]];
  for (const [label, tone, runs] of pairs) {
    const at = label.startsWith("?") ? monitor.indexOf(label) : monitor.indexOf(`label="${label}"`);
    assert.ok(at > 0, label);
    const block = monitor.slice(at, at + 420);
    assert.ok(block.includes(`tone={colors.${tone}}`), `${label} -> ${tone}`);
    // The chart tag now carries a title/legend, so its attributes span lines.
    assert.match(monitor, new RegExp(`<Chart\\s[\\s\\S]{0,400}?runs=\\{${runs}\\}[\\s\\S]{0,400}?tone=\\{colors\\.${tone}\\}`));
  }
});
