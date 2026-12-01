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

test("module tones follow the fixed light and dark identities", () => {
  const light = toolboxColors(LIGHT);
  assert.equal(light.titleTone, "#3D6FB4");
  assert.equal(light.usageTone, "#1F7A52");
  assert.equal(light.hostTone, "#087F73");
  // Light module tones are text colours and must stay readable on white.
  for (const slot of ["titleTone", "usageTone", "hostTone"]) {
    assert.ok(contrast(light[slot], "#ffffff") >= 4.5, `light ${slot}`);
  }
  const dark = toolboxColors(DARK);
  assert.equal(dark.titleTone, "#6B9BE0");
  assert.deepEqual(
    [dark.usageTone, dark.usageCumulativePlate, dark.usageToneSoft, dark.usageRecentPlate, dark.sessionDot],
    ["#5E9B78", "#25372E", "#9AC7EB", "#2B3D4F", "#63C694"],
  );
  assert.equal(dark.hostTone, "#2DD4BF");
  for (const slot of ["titleTone", "usageTone", "hostTone"]) {
    assert.ok(contrast(dark[slot], "#18181b") >= 4.5, `dark ${slot}`);
  }
  // Coverage: a full pass is blue, a partial one orange, both readable on their
  // own plate so the pill never reads as a success by colour alone.
  for (const [name, colors] of [["light", light], ["dark", dark]]) {
    assert.ok(contrast(colors.coverageFullText, colors.coverageFullPlate) >= 4.5, `${name} full pill`);
    assert.ok(contrast(colors.coveragePartialText, colors.coveragePartialPlate) >= 4.5, `${name} partial pill`);
    assert.notEqual(colors.coverageFull, colors.coveragePartial, `${name}: full and partial differ`);
  }
  for (const colors of [light, dark]) {
    for (const [tone, plate, text] of [
      [colors.usageTone, colors.usageCumulativePlate, colors.usageCumulativeLabel],
      [colors.usageToneSoft, colors.usageRecentPlate, colors.usageRecentLabel],
    ]) {
      assert.ok(contrast(tone, colors.border) >= 3, `${tone}: meter fill visible on the track`);
      assert.ok(contrast(tone, plate) >= 3, `${tone}: marker visible on the plate`);
      assert.ok(contrast(text, plate) >= 4.5, `${plate}: label readable`);
    }
  }
});

test("host series are five distinct, high-contrast data colours", () => {
  const light = toolboxColors(LIGHT);
  assert.deepEqual(
    [light.seriesCpu, light.seriesMemory, light.seriesDisk, light.seriesRx, light.seriesTx],
    ["#1D4ED8", "#6D28D9", "#087F73", "#C2410C", "#3F6212"],
  );
  const dark = toolboxColors(DARK);
  assert.deepEqual(
    [dark.seriesCpu, dark.seriesMemory, dark.seriesDisk, dark.seriesRx, dark.seriesTx],
    ["#60A5FA", "#B794F6", "#2DD4BF", "#FB923C", "#A3E635"],
  );
  for (const [name, colors, background] of [["light", light, "#ffffff"], ["dark", dark, "#18181b"]]) {
    const series = [colors.seriesCpu, colors.seriesMemory, colors.seriesDisk, colors.seriesRx, colors.seriesTx];
    assert.equal(new Set(series).size, 5, `${name}: five distinct tones`);
    for (const tone of series) assert.ok(contrast(tone, background) >= 4.5, `${name} ${tone}`);
  }
});

test("the title panel has one interaction colour: the approved blue", () => {
  const light = actionPalette(toolboxColors(LIGHT));
  assert.equal(light.mark, "#3D6FB4");
  assert.equal(light.action, "#3D6FB4");
  assert.equal(light.selectedEdge, "#3D6FB4");
  // The host accent is green in the user's theme; it must not leak in.
  assert.notEqual(light.action, LIGHT.accent);
  // White on #3D6FB4 is 5.08:1, above AA 4.5.
  assert.ok(contrast(light.actionText, light.action) >= 4.5, "light primary");
  const dark = actionPalette(toolboxColors(DARK));
  assert.equal(dark.action, "#6B9BE0");
  // Near-black on #6B9BE0 is 7.33:1.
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

test("usage cards use separate green and blue accents and plates", () => {
  const metrics = readFileSync(new URL("../../client/metrics/panel.tsx", import.meta.url), "utf8");
  assert.match(metrics, /<CacheHalf background=\{palette\.usageCumulativePlate\}/);
  assert.match(metrics, /<CacheHalf background=\{palette\.usageRecentPlate\}/);
  assert.match(metrics, /<CacheMeter rate=\{cumulativeRate\} colors=\{colors\} tone=\{palette\.usageTone\} \/>/);
  assert.match(metrics, /<CacheMeter rate=\{recentRate\} colors=\{colors\} tone=\{palette\.usageToneSoft\} \/>/);
  // The per-row cache reading is white; only its small marker is coloured by
  // the normal/stale/missing state.
  assert.match(metrics, /backgroundColor: stale[\s\S]{0,120}colors\.sessionDot/);
  assert.match(metrics, /color: sample \? colors\.foreground : colors\.foregroundMuted/);
  assert.doesNotMatch(metrics, /sample \? colors\.accent/);
  // One meter primitive, tone passed in: there is no hard-coded accent fill left.
  assert.doesNotMatch(metrics, /height: 6,[\s\S]{0,200}backgroundColor: colors\.accent \}\}/);
});

test("monitor series: five distinct slots, upload never reuses memory or download", () => {
  const monitor = readFileSync(new URL("../../client/monitor/monitor.tsx", import.meta.url), "utf8");
  const reading = (label) => monitor.match(new RegExp(`label: "${label}"[^\\n]*tone: colors\\.(\\w+)`))?.[1];
  assert.equal(reading("CPU"), "seriesCpu");
  assert.equal(reading("内存"), "seriesMemory");
  assert.equal(reading("硬盘"), "seriesDisk");
  // The cards and the folded trends share the footer's series tones.
  const pairs = [["CPU", "seriesCpu", "cpuRuns"], ["内存", "seriesMemory", "memoryRuns"], ["系统盘", "seriesDisk", "diskRuns"], ["网络", "seriesRx", "rxRuns"]];
  for (const [label, tone, runs] of pairs) {
    // The chart tag carries a title/legend, so its attributes span lines.
    assert.match(monitor, new RegExp(`<Chart\\s[\\s\\S]{0,400}?runs=\\{${runs}\\}[\\s\\S]{0,400}?tone=\\{colors\\.${tone}\\}`), label);
  }
  // The four summary cards use the same slots as their tracks.
  for (const tone of ["seriesCpu", "seriesMemory", "seriesDisk"]) {
    assert.match(monitor, new RegExp(`tone=\\{colors\\.${tone}\\}`), tone);
  }
  // Upload is its own slot in the track, the legend and the summary track.
  assert.match(monitor, /second=\{\{ runs: txRuns, color: colors\.seriesTx \}\}/);
  assert.match(monitor, /legend=\{\[\{ label: "下行", color: colors\.seriesRx \}, \{ label: "上行", color: colors\.seriesTx \}\]\}/);
  assert.match(monitor, /column\("↑", "上行", tx, upPercent, colors\.seriesTx\)/);
  // Only the host entry keeps the host module tone as its pressed edge.
  assert.match(monitor, /borderColor: pressed \? colors\.hostTone : colors\.border/);
  assert.doesNotMatch(monitor, /colors\.chart[1-5]/);
});
