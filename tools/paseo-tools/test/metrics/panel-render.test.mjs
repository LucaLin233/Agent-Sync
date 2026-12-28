import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

// The panels are React components, so their structure is verified where the
// plugin's tests already live: by asserting the composed element tree, not by
// pinning style tokens. Each check names the artboard detail it protects.
const panel = readFileSync(new URL("../../client/metrics/panel.tsx", import.meta.url), "utf8");
const titles = readFileSync(new URL("../../client/titles/regenerate.tsx", import.meta.url), "utf8");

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
  assert.match(panel, /当前 provider 整轮/);
  assert.match(panel, /const OutputGrid/);
  // One panel: four columns wide, 2x2 when compact.
  assert.match(panel, /flexBasis: compact \? "50%" : "25%"/);
  assert.doesNotMatch(panel, /const cumulativeOutputCard/);
  assert.doesNotMatch(panel, /const recentOutputCard/);
  // The unfinished cumulative option keeps its place and states why.
  assert.match(panel, /id === "cumulative" && !cumulativeEnabled/);
  // The shared mode switch stays neutral: no module tone reaches it.
  assert.doesNotMatch(panel, /<Segment[\s\S]{0,400}?tone=/);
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
  assert.match(titles, /<MappingRow/);
  assert.match(titles, /label="工作区"/);
  assert.match(titles, /label="会话"/);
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
  assert.match(titles, /setPhase\(\{ \.\.\.phase, draft, error: MESSAGES\.invalid_title \}\)/);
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

test("the session row always shows a cache chip and labels an old reading", () => {
  // A missing sample reads 缓存 — instead of dropping the chip entirely.
  assert.match(panel, /缓存 \{sample \? formatCacheRate\(sample\.cached \/ sample\.input\) : "—"\}/);
  // An old reading is named where the number is; the shared rule decides gone.
  assert.match(panel, /cacheReadingFor\(\s*query\.data\?\.get\(id\),\s*claudeLatest\.get\(id\) \?\? claudeKept\?\.get\(id\) \?\? null,\s*claudeStale,/);
  assert.match(panel, /旧读数/);
  assert.match(panel, /未计入本轮覆盖/);
  // The gone state explains why there is no reading rather than showing zeros.
  assert.match(panel, /可能已离开当前工作区或归档；未沿用旧读数/);
});

test("the header pill reports coverage of visible sessions, not query map size", () => {
  // Only a complete pass says 覆盖; anything short says 部分读到 n/m, from one
  // shared formatter used by both the pill and the card figure.
  assert.match(panel, /const coverageText = \(covered: number, total: number, complete: boolean\) =>/);
  assert.match(panel, /"覆盖" : "部分读到"/);
  assert.match(panel, /label: coverageText\(totals\.covered, refs\.length, complete\)/);
  assert.match(panel, /coverageText\(totals\.covered, refs\.length, !recentPartial && staleCount === 0\)/);
  // Loading, no sessions and zero usable samples each have their own label.
  assert.match(panel, /label: "读取中"/);
  assert.match(panel, /label: "暂无会话"/);
  assert.match(panel, /label: "0 份有效样本"/);
  // A graded coverage pill: a full pass is blue, a partial one orange, both on
  // their own plate. A danger state (no samples) keeps red and is checked
  // before the cumulative-failure branch, so failure never paints a full pass.
  assert.match(panel, /tone: colors\.statusDanger \}/);
  assert.match(panel, /tone: palette\.coverageFull, plate: palette\.coverageFullPlate, text: palette\.coverageFullText/);
  assert.match(panel, /tone: palette\.coveragePartial, plate: palette\.coveragePartialPlate, text: palette\.coveragePartialText/);
  const danger = panel.indexOf("recentPill.tone === colors.statusDanger");
  const cumulativeFailure = panel.indexOf("cumulativeError || (cumulativeEnabled && cumulative.data?.error)");
  assert.ok(danger > 0 && cumulativeFailure > danger, "danger is decided before a cumulative failure");
  assert.doesNotMatch(panel, /"覆盖 " \+ totals\.covered/);
});

test("the preview keeps coverage while editing and colours it as a caveat", () => {
  assert.match(titles, /setPhase\(\{ \.\.\.phase, draft \}\)/);
  assert.match(titles, /setPhase\(\{ \.\.\.phase, draft, error: MESSAGES\.invalid_title \}\)/);
  assert.match(titles, /phase\.coverage \? \(/);
  assert.match(titles, /styles\.helper, \{ color: colors\.statusWarning \}/);
  // Artboard order: editable draft, then original → new mapping, then the
  // coverage caveat directly before the apply action.
  const draftAt = titles.indexOf("拟用新标题（可编辑）");
  const mapAt = titles.indexOf("<MappingRow");
  const coverageAt = titles.indexOf("phase.coverage ? (");
  const applyAt = titles.indexOf("应用标题</Text>");
  assert.ok(draftAt > 0 && mapAt > draftAt && coverageAt > mapAt && applyAt > coverageAt, "draft → mapping → coverage → apply");
  // The preview header names the pending state instead of looking idle.
  assert.match(titles, /label: "预览待应用", tone: colors\.statusWarning/);
});

test("a Claude sample survives a pending refresh only within its own scope", () => {
  // One plain ref holds the last successful pass; a different key clears it.
  assert.match(panel, /const claudeMemory = useRef</);
  assert.match(panel, /claudeMemory\.current\?\.key !== claudeKey\) claudeMemory\.current = null/);
  // Only a successful current pass may update the memory.
  assert.match(panel, /if \(claudeFresh\) claudeMemory\.current = \{ key: claudeKey, samples: claudeLatest \}/);
  // While pending or failed the kept map is used and the reading is old.
  assert.match(panel, /const claudeKept = !claudeFresh && cumulativeEnabled \? claudeMemory\.current\?\.samples : undefined/);
  assert.match(panel, /const claudeStale = Boolean\(claudeKept\)/);
  assert.match(panel, /claudeLatest\.get\(id\) \?\? claudeKept\?\.get\(id\) \?\? null,\s*claudeStale,/);
  // Closing cumulative read drops the memory too.
  assert.match(panel, /if \(!cumulativeEnabled \|\| claudeMemory\.current\?\.key !== claudeKey\)/);
});

test("the remembered Claude key is the production scope and nothing else", () => {
  // The panel builds its own key inline; there is no test-only helper standing
  // in for the comparison.
  const metrics = readFileSync(new URL("../../shared/metrics/metrics.ts", import.meta.url), "utf8");
  assert.doesNotMatch(metrics, /sameClaudeScope/);
  assert.match(panel, /const claudeKey = JSON\.stringify\(\[/);
  for (const part of ["host\.id", "workspaceId", "cumulativeEnabled \? scopeKey : null", "settingsRevision", "refs\.map\(\(\{ id \}\) => id\)"]) {
    assert.ok(panel.includes(part), `key carries ${part}`);
  }
  // A settings/scope/member change and a disabled read both drop the memory.
  assert.match(panel, /if \(!cumulativeEnabled \|\| claudeMemory\.current\?\.key !== claudeKey\) claudeMemory\.current = null/);
});

test("an errored background refetch is not a fresh Claude pass", () => {
  assert.match(panel, /!cumulative\.isPending && !cumulative\.isError && !!cumulative\.data && !cumulative\.data\.error/);
  // Old readings use one neutral sentence whether the pass is pending or failed.
  assert.match(panel, /本轮没有新的成功读数，以下为上次成功读数，未计入本轮覆盖/);
  assert.doesNotMatch(panel, /本轮刷新失败，以下为上一轮读数/);
});

test("the shared refresh is a compact neutral toolbar pill", () => {
  const parts = readFileSync(new URL("../../client/ui/parts.tsx", import.meta.url), "utf8");
  // Same height and pill radius as the status pill, one theme surface.
  assert.match(parts, /minHeight: 28,/);
  assert.match(parts, /borderRadius: 999,/);
  assert.match(parts, /backgroundColor: colors\.surface2,/);
  // Neutral text: the series colour is no longer accepted or applied.
  assert.match(parts, /color: disabled \? colors\.foregroundMuted : colors\.foreground/);
  // QuietButton itself takes no tone; OptionCard's own tone prop is unrelated.
  assert.doesNotMatch(parts, /QuietButton\(\{[^}]*tone/);
  // Still an accessible, easy-to-hit button with a spoken busy state.
  assert.match(parts, /hitSlop=\{8\}/);
  assert.match(parts, /accessibilityState=\{\{ disabled: Boolean\(disabled\), busy: Boolean\(busy\) \}\}/);
  // The visible label stays short while reading, so the header cannot reflow.
  assert.match(panel, /<QuietButton label="刷新" accessibilityLabel="刷新用量" disabled=\{refreshing\} busy=\{refreshing\}/);
  const monitor = readFileSync(new URL("../../client/monitor/monitor.tsx", import.meta.url), "utf8");
  assert.match(monitor, /<QuietButton\s+label="刷新"\s+accessibilityLabel="重新采样"\s+disabled=\{status === "loading"\}\s+busy=\{status === "loading"\}/);
  assert.doesNotMatch(monitor, /tone=\{colors\.chart1\}\s*\/>\s*<Pressable accessibilityRole="button" accessibilityLabel="关闭宿主机资源详情"/);
});

test("a closed Codex session explains its missing sample and marks a roll-out reading", () => {
  // The row's reason comes from its own status, not a single generic sentence.
  assert.match(panel, /missingCacheReason\(agent\.status\)/);
  // A roll-out fallback is marked 记录, distinct from a live reading and from 旧读数.
  assert.match(panel, /source === "rollout"/);
  assert.match(panel, /记录<\/Text>/);
});

test("the cache coverage figure takes its content height, not a column percentage", () => {
  // 会话覆盖 is a plain figure stacked in the card column. A percentage
  // flexBasis there resolves against the column main axis as a height and
  // leaves the tall blank seen between the figure and the 口径 footnote on a
  // phone. The width constraint belongs to the pair, which sits in a row.
  const figure = panel.slice(panel.indexOf("const Figure = ("), panel.indexOf("const PairFigure = ("));
  assert.ok(figure.length > 0, "Figure is defined before PairFigure");
  const figureStyle = figure.match(/<View style=\{\{([^}]*)\}\}>/)?.[1] ?? "";
  assert.ok(figureStyle.length > 0, "Figure draws one container");
  assert.doesNotMatch(figureStyle, /flexBasis/);
  assert.match(figureStyle, /flexGrow: 0/);
  const pair = panel.slice(panel.indexOf("const PairFigure = ("), panel.indexOf("const CacheHalf = ("));
  assert.ok(pair.length > 0, "PairFigure is defined before CacheHalf");
  assert.match(pair, /flexBasis: "46%"/);
});

test("the phone sheet scrolls its own body inside the bounded canvas", () => {
  // Paseo 0.21.1 gives a plugin popover a raw bounded canvas
  // (PluginPopoverSurface scrollable=false), so a plain View here clips
  // 输出表现 and 会话 with no wheel or gesture to reach them. The sheet body is
  // one SDK ScrollView, the sheet-gesture-aware scroller.
  assert.match(panel, /import \{ ScrollView \} from "@getpaseo\/plugin\/client\/ui";/);
  // Bound the slice to the sheet block: the desktop ScrollView below is a
  // separate branch and must not satisfy these checks.
  const sheetStart = panel.indexOf("if (sheet)");
  const sheetEnd = panel.indexOf("</ScrollView>", sheetStart);
  assert.ok(sheetStart > 0 && sheetEnd > sheetStart, "the sheet branch closes on its own ScrollView");
  const sheetReturn = panel.slice(sheetStart, sheetEnd);
  assert.match(sheetReturn, /return \(\s*<ScrollView/);
  // It shrinks inside the host height cap instead of growing past it.
  assert.match(sheetReturn, /flexShrink: 1/);
  assert.match(sheetReturn, /minHeight: 0/);
  // The 12 DP inset stays on the top and sides, and the content keeps extra
  // tail room: at the 80% sheet cap the last session otherwise ends inside the
  // bottom edge, so scrolling to the end must lift it clear.
  assert.match(sheetReturn, /contentContainerStyle=\{\{ gap: 14, paddingTop: 12, paddingHorizontal: 12, paddingBottom: 52 \}\}/);
  // The desktop panel keeps its own responsive inset.
  assert.match(panel, /paddingHorizontal: compact \? 14 : 32/);
});

test("the compact usage sheet omits the host title while desktop keeps it", () => {
  // 紧凑宿主弹层标题栏已显示胶囊标题，正文不再重复「工作区用量」；
  // 桌面原生面板保留页内标题，字体与布局不变。
  assert.match(panel, /title=\{sheet \? undefined : "工作区用量"\}/);
  assert.match(panel, /export function MetricsSheet\(props: PluginButtonContentProps\) \{\s*return <WorkspaceMetrics[^>]*sheet \/>;/);
  assert.match(panel, /export function MetricsPanel\(props: PluginWorkspacePanelProps\) \{\s*return <WorkspaceMetrics[^>]*\/>;/);
});

test("the native usage sheet stays titled 工作区用量 while desktop keeps the open-action title", () => {
  const module = readFileSync(new URL("../../client/metrics/module.tsx", import.meta.url), "utf8");
  assert.match(module, /const SHEET_TITLE = "工作区用量";/);
  assert.match(module, /title: native \? SHEET_TITLE : title/);
  assert.match(module, /if \(native\) next\.title = SHEET_TITLE;/);
  assert.match(module, /else if \(patch\.title !== undefined\) next\.title = patch\.title;/);
  // 胶囊可见标签仍只显示实时百分比；无障碍信息由 label 承担。
  assert.match(module, /label,/);
});

test("the compact usage header can wrap its status and refresh under a long title", () => {
  const parts = readFileSync(new URL("../../client/ui/parts.tsx", import.meta.url), "utf8");
  const header = parts.slice(parts.indexOf("export function PanelHeader"), parts.indexOf("export function StatusPill"));
  assert.ok(header.length > 0, "PanelHeader is defined before StatusPill");
  // Wrapping is an opt-in: at large type the usage sheet lets the title keep a
  // readable width and moves the status/refresh cluster to its own row. Other
  // panels keep their single row.
  assert.match(header, /wrap\?: boolean/);
  assert.match(header, /flexWrap: wrap \? "wrap" : "nowrap"/);
  assert.match(header, /marginLeft: wrap \? "auto" : 0/);
  assert.match(panel, /<PanelHeader\s[\s\S]{0,200}?wrap=\{compact\}/);
  const monitor = readFileSync(new URL("../../client/monitor/monitor.tsx", import.meta.url), "utf8");
  const titles = readFileSync(new URL("../../client/titles/regenerate.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(monitor, /wrap=/);
  assert.doesNotMatch(titles, /wrap=/);
});

test("zero coverage and speed-sample figures are labelled and never fake 0/0", () => {
  assert.match(panel, /formatCoverage\(cumulative\.data\?\.covered \?\? null, cumulative\.data\?\.eligible \?\? null\)/);
  assert.doesNotMatch(panel, /"覆盖 " \+ cumulative\.data\?\.covered/);
  assert.match(panel, /当前 provider 整轮耗时（仅速率样本）/);
  assert.match(panel, /当前 provider 输出 Token（仅速率样本）/);
  assert.match(panel, /formatSpeedSampleDuration/);
  assert.match(panel, /formatSpeedSampleCount/);
});

test("the panel claims the shared workspace surface and refreshes through its revision", () => {
  assert.match(panel, /shared\.claimSurface\(workspaceId\)/);
  assert.match(panel, /useWorkspaceUsage\(host\.id, workspaceId, refs, recentRevision\)/);
  assert.doesNotMatch(panel, /void query\.refetch\(\)/);
});

test("over-limit is an explicit panel error, never a loading or 0/0 state", () => {
  assert.match(panel, /cumulativeAgentLimitError\(refs\.map\(\(\{ id \}\) => id\)\)/);
  assert.match(panel, /const overLimit = refs\.length > CUMULATIVE_AGENT_LIMIT/);
  assert.match(panel, /!overLimitError && cumulative\.isPending/);
  assert.match(panel, /累计读取失败：" \+ cumulativeError/);
});

test("over-limit cumulative cannot keep the panel loading or show a 0/0 pair", () => {
  assert.match(panel, /hidden=\{!hasCumulative \|\| cumulativePending \|\| !cumulative\.data\?\.covered\}/);
  assert.match(panel, /const recentRevision = useRecentRevision\(shared, workspaceId\)/);
  assert.match(panel, /shared\.bumpRecent\(workspaceId\)/);
});
