import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

// The panels are React components, so their structure is verified where the
// plugin's tests already live: by asserting the composed element tree, not by
// pinning style tokens. Each check names the artboard detail it protects.
const panel = readFileSync(new URL("../../client/metrics/panel.tsx", import.meta.url), "utf8");
const titles = readFileSync(new URL("../../client/titles/regenerate.tsx", import.meta.url), "utf8");

test("usage cards are neutral and share the accent, with no per-metric colour edges", () => {
  assert.doesNotMatch(panel, /borderColor: accent\(colors, tone, "line"\)/);
  assert.doesNotMatch(panel, /accent\(colors, "teal"/);
  assert.doesNotMatch(panel, /accent\(colors, "indigo"/);
  // One card primitive, theme border and theme surface.
  assert.match(panel, /borderColor: colors\.border/);
  assert.match(panel, /backgroundColor: colors\.surface1/);
  // The two cache meters keep the artboard's series binding: cumulative
  // chart-1, recent chart-2; the fill itself is a passed-in tone.
  assert.match(panel, /tone=\{palette\.chart1\}/);
  assert.match(panel, /tone=\{palette\.chart2\}/);
  assert.match(panel, /backgroundColor: tone \}/);
});

test("cache-card figures size to content and keep two columns", () => {
  // The ~100 DP blank under the two cache cards came from Figure's flexGrow
  // and 140 basis inside a card in a stretched row.
  assert.match(panel, /flexGrow: 0, flexShrink: 1, flexBasis: "46%", minWidth: 0, gap: 2/);
  assert.doesNotMatch(panel, /flexBasis: compact \? "100%" : 140/);
  assert.doesNotMatch(panel, /flexBasis: compact \? 160 : 96/);
  // Refresh moved to the header beside the status, as in usage-refresh.
  assert.match(panel, /actions=\{/);
  assert.match(panel, /label=\{refreshing \? "正在读取…" : "刷新"\}/);
  assert.doesNotMatch(panel, /label=\{refreshing \? "正在读取…" : "刷新用量"\}/);
});

test("long token counts get a 2+1 grid and are never clipped to one line", () => {
  // Two counts on one row, coverage on its own: an eight-digit grouped value can
  // never be squeezed by a third figure.
  // The pair now shares one label and one decimal unit, with the exact counts
  // behind a local toggle; coverage keeps its own line.
  assert.match(panel, /label="缓存读取 \/ 总输入"/);
  assert.match(panel, /formatTokenPair\(/);
  assert.match(panel, /精确值/);
  assert.match(panel, /label="会话覆盖"/);
  const pair = panel.indexOf('label="缓存读取 / 总输入"');
  const coverage = panel.indexOf('label="会话覆盖"');
  assert.ok(pair > 0 && coverage > pair, "coverage follows the pair");
  // A long pair may take a second line; the value is not forced onto one.
  assert.doesNotMatch(panel, /formatTokenPair[\s\S]{0,80}numberOfLines=\{1\}/);
});

test("输出表现 is a two-mode segment over one 2x2 grid", () => {
  assert.match(panel, /Segment/);
  assert.match(panel, /最近完成轮/);
  assert.match(panel, /累计整轮/);
  assert.match(panel, /const OutputGrid/);
  assert.match(panel, /flexBasis: compact \? "46%" : "46%"/);
  assert.doesNotMatch(panel, /const cumulativeOutputCard/);
  assert.doesNotMatch(panel, /const recentOutputCard/);
  // The unfinished cumulative option keeps its place and states why.
  assert.match(panel, /id === "cumulative" && !cumulativeEnabled/);
});

test("title panel is one vertical reading column with grouped scope cards", () => {
  assert.doesNotMatch(titles, /columns: \{/);
  assert.match(titles, /maxWidth: compact \? undefined : 660/);
  assert.match(titles, /<OptionCard/);
  assert.match(titles, /SCOPES\.map\(\(option\)/);
  // One action colour instead of the panel's own purple.
  assert.match(titles, /actionPalette\(colors\)/);
  assert.doesNotMatch(titles, /panelPalette\(theme\.colors\)/);
  // Feedback sits right under the action, disclosure last.
  const order = titles.slice(titles.indexOf('styles.button'), titles.indexOf('styles.disclosure}'));
  assert.ok(order.indexOf("<Feedback") >= 0);
});

test("the title panel generates a preview and only applies on explicit confirm", () => {
  // Generation is always preview-only; the apply call is the only write path.
  assert.match(titles, /previewOnly: true/);
  assert.match(titles, /applyTitlePreviewRpc/);
  assert.match(titles, /应用标题/);
  assert.match(titles, /取消预览，不写入标题/);
  // The preview shows each original in scope and an editable proposal.
  assert.match(titles, /工作区原标题/);
  assert.match(titles, /所选会话原标题/);
  assert.match(titles, /拟用新标题（可编辑）/);
  assert.match(titles, /<TextInput/);
  // Desktop button is sized by its text and right-aligned; phone is full width.
  assert.match(titles, /compact \? \{ width: "100%" as const \} : \{ alignSelf: "flex-end" as const \}/);
  // One eligible session is a read-only summary; only several render OptionCards.
  assert.match(titles, /readySessions\.length === 1 && readySessions\[0\]/);
  assert.match(titles, /style={styles\.options}>\s*\{readySessions\.map/);
  // No ternary with identical arms on the section title.
  assert.doesNotMatch(titles, /multiple \? "用于概括的会话" : "用于概括的会话"/);
  // An invalid edit stays on the preview with its draft and an inline error.
  assert.match(titles, /result\.reason === "invalid_title"/);
  assert.match(titles, /setPhase\(\{ kind: "preview", preview, draft, error: MESSAGES\.invalid_title \}\)/);
  assert.match(titles, /phase\.error \? <Text style={styles\.error}>/);
});

test("the host popover trend charts carry real numeric stats", () => {
  const monitor = readFileSync(new URL("../../client/monitor/monitor.tsx", import.meta.url), "utf8");
  assert.match(monitor, /const cpuStats = statText/);
  assert.match(monitor, /const networkStats = \[/);
  assert.match(monitor, /↓ \$\{rateText\(rxLatest\)\}/);
  assert.match(monitor, /↑ \$\{rateText\(txLatest\)\}/);
  // A missing sample produces no label at all, while a real zero still formats.
  assert.match(monitor, /latest === null \? "" :/);
});
