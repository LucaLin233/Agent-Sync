import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The plan can be right while the component ignores it, so also check the
// rendered branch: which JSX block draws the two rates, which draws the clock,
// and that nothing gates the meter on `layout.compact` any more.
const source = readFileSync(new URL("../../client/monitor/monitor.tsx", import.meta.url), "utf8");
const parts = readFileSync(new URL("../../client/ui/parts.tsx", import.meta.url), "utf8");

test("the footer renders the network branch with stacked rates and short units", () => {
  assert.match(source, /plan\.tail === "network"/);
  assert.match(source, /plan\.tailStacked \? "column" : "row"/);
  assert.match(source, /↓\{shortRate\(value\?\.network\?\.rxBytesPerSecond\)\}/);
  assert.match(source, /↑\{shortRate\(value\?\.network\?\.txBytesPerSecond\)\}/);
});

test("the clock is only drawn for the time tail, never for compact", () => {
  // One clock call site, inside the fallback branch of the network ternary.
  assert.equal(source.match(/clockText\(value/g).length, 1);
  assert.match(source, /clockText\(value\.sampledAt, plan\.tailWidth\)/);
  assert.doesNotMatch(source, /layout\.compact[^,;)]*showTail/);
});

test("compact no longer disables meters or rates", () => {
  assert.doesNotMatch(source, /!layout\.compact/);
  assert.doesNotMatch(source, /fontScale <= 1\.4/);
  // Compact is still passed so the plan can stack the two rates and size the tail.
  assert.match(source, /compact: layout\.compact/);
});

test("the footer draws visible names, and the disk is 硬盘, never a bare 盘", () => {
  // The three names are the artboard's; the disk name is the user's wording.
  for (const label of ["CPU", "内存", "硬盘"]) {
    assert.match(source, new RegExp(`label: "${label}"`), `missing footer label ${label}`);
  }
  assert.match(source, /showLabels=\{plan\.showLabels/);
  // No user-visible string calls the disk just 盘: every 盘 must be part of a
  // full term (硬盘 / 系统盘 / 磁盘 / 根盘), so a bare 盘 label fails here.
  const quoted = source.match(/"[^"\n]*"/g) ?? [];
  for (const text of quoted) {
    for (const hit of text.matchAll(/盘/g)) {
      const index = hit.index ?? 0;
      const lead = text.slice(Math.max(0, index - 3), index);
      assert.ok(/(硬|系统|磁|根)$/.test(lead), `bare 盘 in ${text}`);
    }
  }
});

test("the popover keeps the headline reading and folds the long scope text", () => {
  for (const label of ['label="CPU"', 'label="内存"']) {
    assert.ok(source.includes(label), `missing ${label}`);
  }
  // The disk title carries no trailing slash; the scope is spelled out.
  assert.match(source, /label=\{diskTotal\?\.scope === "root-disk" \? "系统盘" : "本地磁盘"\}/);
  // The card header pairs the title with the percentage on one line.
  assert.match(source, /\{reading\}/);
  // /proc wording is behind the disclosure, not in the first screen.
  assert.match(source, /function HostDetails/);
  assert.match(source, /\/proc\/stat/);
  // The trends are short, not the old 44 DP wall.
  assert.match(source, /height=\{26\}/);
});

test("the popover reuses the shared panel chrome instead of a bespoke header", () => {
  // Same header/status/refresh/section/feedback pieces as the usage panel, so
  // the three toolbox surfaces cannot drift apart.
  assert.match(source, /import \{ PanelHeader, QuietButton, SectionBar, Feedback \} from "\.\.\/ui\/parts";/);
  // The anchored desktop popover has no host header, so it keeps the title; a
  // compact sheet already shows it and the body must not repeat it.
  assert.match(source, /title=\{layout\.compact \? undefined : "宿主机资源"\}/);
  // The shared header allows that omission without changing other callers.
  assert.match(parts, /title\?: string;/);
  assert.match(parts, /\{title \? \(/);
  assert.match(source, /entry=\{host\.label\}/);
  assert.match(source, /colors=\{colors\}\s+compact=\{layout\.compact\}/);
  assert.match(source, /status=\{\{ label: shown === "live" \? "已连接" : statusText, tone: statusTone \}\}/);
  assert.match(source, /<QuietButton[\s\S]*?accessibilityLabel="重新采样"/);
  // The two failure states use the shared Feedback shape.
  assert.match(source, /<Feedback\s+tone=\{colors\.statusWarning\}\s+title="正在显示旧样本"/);
  assert.match(source, /<Feedback\s+tone=\{colors\.statusDanger\}\s+title="无法读取主机资源"/);
  // Section titles inside the disclosure come from the same SectionBar.
  for (const title of ['title="近 3 分钟趋势"', 'title="磁盘明细"', 'title="采样口径"']) {
    assert.ok(source.includes(title), title);
  }
});

test("the popover is the cards.html host panel, not four stacked full cards", () => {
  // Header: title + connection, status pill, refresh; then the footer preview.
  for (const text of ["宿主机资源", "重新采样", "Paseo daemon 主进程"]) {
    assert.ok(source.includes(text), text);
  }
  // 2x2 grid order CPU / memory / system disk, plus the network card.
  const calls = [...source.matchAll(/<HostCard\s[\s\S]{0,120}?label=\{?([^\n]*)/g)].map((m) => m[1]);
  assert.equal(calls.length, 3, `metric cards ${calls.length}`);
  assert.match(source, /label="CPU"/);
  assert.match(source, /label="内存"/);
  assert.match(source, /diskTotal\?\.scope === "root-disk" \? "系统盘" : "本地磁盘"/);
  // The network reading has its own two-column card beside the three metrics.
  assert.match(source, /<NetworkCard rx=\{downParts\} tx=\{upParts\}/);
  assert.match(source, /flexBasis: "47%"/);
  // A single same-colour short bar per card and one field line.
  assert.match(source, /<Meter percent=\{percent\} tone=\{tone\} colors=\{colors\} width=\{0\} block \/>/);
  // Trends, per-disk rows and the /proc wording are folded, not on the first screen.
  assert.match(source, /function HostDetails/);
  assert.match(source, /展开近 3 分钟趋势、磁盘明细与采样口径/);
  assert.match(source, /accessibilityState=\{\{ expanded: detailsOpen \}\}/);
  // Paseo 0.20.0 removed the host scroll and the 12 DP inset, so the panel
  // owns exactly one scroller and its own padding.
  assert.equal(source.match(/<ScrollView/g)?.length, 1);
  assert.match(source, /import \{ Icon, ScrollView \} from "@getpaseo\/plugin\/client\/ui";/);
  assert.match(source, /<ScrollView style=\{rootStyle\} contentContainerStyle=\{bodyStyle\}>/);
  assert.match(source, /padding: POPOVER_PADDING/);
  assert.match(source, /width: "100%"/);
});

test("host cards carry the artboard's real fields", () => {
  assert.match(source, /\$\{value\.cpuCores\} 逻辑核心/);
  assert.match(source, /bytesText\(value\.memoryUsedBytes\)/);
  assert.match(source, /压力正常/);
  assert.match(source, /diskPair\(diskTotal\.usedBytes, diskTotal\.availableBytes\)/);
  // The real mount count is drawn only when enumeration returned rows.
  assert.match(source, /disks\.length > 0 \?/);
  assert.match(source, /\{disks\.length\} 个挂载点/);
  // Load stays one readable line and spells out its 1 / 5 / 15 minute basis.
  assert.match(source, /负载 1 \/ 5 \/ 15 分钟 <Text[^>]*>\{loadText\(value\?\.loadAverage\)\}/);
  // Network has no fake percentage: only the sampled-window peak drives a trend.
  assert.match(source, /max=\{networkPeak\}/);
});

test("the host card is title left, percentage right, track then note", () => {
  const card = source.slice(source.indexOf("function HostCard"), source.indexOf("function NetworkCard"));
  // Title and value share one baseline row; the track and note sit under it.
  const order = ["justifyContent: \"space-between\"", "{label}", "{reading}", "<Meter", "{note}"];
  let cursor = -1;
  for (const part of order) {
    const at = card.indexOf(part);
    assert.ok(at > cursor, `${part} out of order in HostCard`);
    cursor = at;
  }
  assert.match(card, /flexBasis: "47%"/);
  // A string note is wrapped in a real Text so RN never sees a bare string.
  assert.match(card, /typeof note === "string"/);
  assert.match(card, /fontSize: 12, lineHeight: 16, fontVariant: \["tabular-nums"\] \}\}>\{note\}/);
});

test("the network summary track is a fixed 1 Gbps linear scale; the trend keeps its own peak", () => {
  // Both summary tracks: 1,000,000,000 bit/s / 8 = 125,000,000 B/s at full.
  assert.match(source, /const NETWORK_LINK_LIMIT_BYTES_PER_SECOND = 125_000_000;/);
  assert.match(source, /percentOfLimit\(\s*value\?\.network\?\.rxBytesPerSecond \?\? null,\s*NETWORK_LINK_LIMIT_BYTES_PER_SECOND,?\s*\)/);
  assert.match(source, /percentOfLimit\(\s*value\?\.network\?\.txBytesPerSecond \?\? null,\s*NETWORK_LINK_LIMIT_BYTES_PER_SECOND,?\s*\)/);
  assert.doesNotMatch(source, /relativePeakPercent\(value\?\.network\?\.rxBytesPerSecond/);
  // The history chart keeps its independent sampled-peak max.
  assert.match(source, /const networkPeak = Math\.max\(/);
  assert.match(source, /max=\{networkPeak\}/);
  // The card states the fixed scale next to the title, not as a footnote.
  assert.match(source, /满格 1 Gbps/);
  // Wording states the fixed scale without claiming a utilisation.
  assert.match(source, /网络摘要条为固定线性刻度，满格 1 Gbps/);
  assert.match(source, /趋势图仍按近 3 分钟峰值自适应缩放/);
  assert.doesNotMatch(source, /下方趋势图/);
  assert.doesNotMatch(source, /网络[^"\n]*利用率|利用率[^"\n]*网络/);
  // Rate number and unit travel separately, one pair per direction.
  assert.match(source, /function rateParts/);
  assert.match(source, /const downParts = rateParts\(value\?\.network\?\.rxBytesPerSecond\)/);
  assert.match(source, /const upParts = rateParts\(value\?\.network\?\.txBytesPerSecond\)/);
});

test("the popover lets the host bound it and never fixes its own height", () => {
  // A forced minHeight (412 DP) padded a ~396 DP body out to the cap and left a
  // visible tail plus a scrollbar; the root now closes at its content height.
  assert.doesNotMatch(source, /HOST_POPOVER_MIN_HEIGHT/);
  const root = source.slice(source.indexOf("const rootStyle"), source.indexOf("const bodyStyle"));
  const rootKeys = root.replace(/\/\/[^\n]*/g, "");
  // minHeight: 0 only lets the flex child shrink inside the host cap; a numeric
  // minHeight or any fixed height would re-create the old padded-out body.
  assert.doesNotMatch(rootKeys, /minHeight:\s*(?!0\b)\d/);
  assert.doesNotMatch(rootKeys, /(^|[\s{,])height:/);
  // Desktop keeps its 400 DP reading cap. A compact sheet is already bounded by
  // the host; capping the body there left it left-aligned with extra space on
  // the right, so compact fills the sheet and keeps symmetric 12 DP insets.
  assert.match(rootKeys, /maxWidth: layout\.compact \? undefined : 400/);
  // 0.20.0 passes scrollable={false} and no padding, so the panel supplies the
  // inset and the scroller. The host still bounds the canvas; the plugin must
  // not duplicate that cap with a guessed maxHeight.
  assert.doesNotMatch(source, /popoverBodyMaxHeight|windowHeight/);
  assert.match(source, /padding: POPOVER_PADDING/);
  assert.match(source, /flexShrink: 1/);
  assert.match(source, /minHeight: 0/);
});

test("host popover hierarchy: shared header, no repeated strip, cards, process card, labelled trends", () => {
  const popover = source.slice(source.indexOf("function Popover"), source.indexOf("function ProcessCard"));
  // Header comes from the shared PanelHeader: title + entry + status + actions.
  assert.match(popover, /<PanelHeader\s[\s\S]*?title=\{layout\.compact \? undefined : "宿主机资源"\}[\s\S]*?entry=\{host\.label\}/);
  assert.doesNotMatch(source, /\{host\.label\} · \{connectionText\}/);
  // The old footer-style strip that repeated CPU / 内存 / 硬盘 / 下行 above the
  // cards is gone: each figure is stated once, in its own card.
  assert.doesNotMatch(popover, /columnGap: 10, rowGap: 4,/);
  for (const name of ['name: "CPU"', 'name: "内存"', 'name: "硬盘"', 'name: "下行"']) {
    assert.ok(!source.includes(name), `strip item survived: ${name}`);
  }
  // Three metric cards plus the network card, then the daemon process as its
  // own full-width card.
  assert.equal((popover.match(/<HostCard\s/g) ?? []).length, 3);
  assert.match(popover, /<NetworkCard rx=\{downParts\}/);
  assert.match(popover, /<ProcessCard process=\{process\} platform=\{value\?\.platform \?\? null\} colors=\{colors\} \/>/);
  // Process card: CPU, RSS and the PID the older panel had, each labelled and
  // never ellipsized; a missing baseline says 待采样 and never 0%.
  const process = source.slice(source.indexOf("function ProcessCard"), source.indexOf("function HostCard"));
  for (const field of ["进程 CPU", "常驻内存 RSS", "PID"]) {
    assert.ok(process.includes(field), field);
  }
  assert.match(process, /process\.cpuPercent === null \? "待采样"/);
  assert.match(process, /process\.rssBytes/);
  assert.match(process, /process\.pid/);
  assert.match(process, /platform !== null && platform !== "linux"/);
  // Trends: five titled tracks (four aggregate + per-disk), a network legend,
  // and one shared axis instead of one per track.
  for (const title of ['title="CPU"', 'title="内存"', 'title="网络"']) {
    assert.ok(source.includes(title), title);
  }
  assert.match(source, /title=\{diskChartTitle\(diskScopeKind\)\}/);
  assert.match(source, /legend=\{\[\{ label: "下行", color: colors\.seriesRx \}, \{ label: "上行", color: colors\.seriesTx \}\]\}/);
  assert.ok((source.match(/showAxis=\{false\}/g) ?? []).length >= 4);
  assert.match(source, /磁盘明细/);
  assert.match(source, /采样口径/);
});

test("the popover's bottom control row merges sampling status and the disclosure", () => {
  // One row: status text + last success on the left, the trend/details toggle
  // on the right. The interval moves into the opened 采样口径 text.
  const row = source.slice(source.indexOf("One control row"), source.indexOf("<HostDetails"));
  assert.match(row, /趋势与明细/);
  assert.match(row, /accessibilityState=\{\{ expanded: detailsOpen \}\}/);
  assert.match(row, /flexWrap: "wrap"/);
  assert.doesNotMatch(source, /采样成功 · 每 \$\{\(interval/);
  const details = source.slice(source.indexOf("function HostDetails"));
  assert.match(details, /\$\{intervalSeconds\} 秒采样一次/);
  // Controlled by the popover: no second toggle or state inside HostDetails.
  assert.match(details, /open: boolean;/);
  assert.doesNotMatch(details, /useState\(false\)/);
  assert.match(details, /if \(!open\) return null;/);
});

test("the disk note shares one unit so it need not wrap", () => {
  assert.match(source, /const diskPair = \(used: number, available: number\)/);
  assert.match(source, /diskPair\(diskTotal\.usedBytes, diskTotal\.availableBytes\)/);
  // Peak wording still lives in the disclosure, not on the first screen.
  assert.match(source, /近 3 分钟峰值/);
});

test("trend stats keep a real zero and still omit an absent series", () => {
  const block = source.slice(source.indexOf("const statText"), source.indexOf("const rxLatest"));
  // Both labels depend on the latest sample, so a sampled 0 yields 最新 0% and
  // 峰值 0%; an empty history (latest null) yields neither.
  assert.match(block, /latest === null \? "" : `最新 \$\{latest\.toFixed/);
  assert.match(block, /latest === null \? "" : `峰值 \$\{peak\.toFixed/);
  assert.doesNotMatch(block, /peak <= 0/);
});

test("a real process reading and an absent one never read the same", () => {
  const process = source.slice(source.indexOf("function ProcessCard"), source.indexOf("function HostCard"));
  // A real 0.0% is printed as a measurement; only a null CPU is 待采样.
  assert.match(process, /process\.cpuPercent === null \? "待采样" : `\$\{process\.cpuPercent\.toFixed\(1\)\}%`/);
  // A null payload says why rather than drawing zeros.
  assert.match(process, /"此平台未提供主进程读数" : "暂未读到可靠读数"/);
  // RSS keeps its own labelled slot and never fabricates bytes.
  assert.match(process, /常驻内存 RSS/);
});

test("disk details are compact rows: one current share, no per-disk chart", () => {
  const details = source.slice(source.indexOf("function HostDetails"));
  // No per-mount Chart and none of the chart-only wording.
  assert.doesNotMatch(details, /title=\{\`\$\{name\} · \$\{entry\.fstype\}\`\}/);
  assert.doesNotMatch(details, /等待下一次磁盘采样/);
  assert.doesNotMatch(details, /每 30 秒一个点/);
  assert.doesNotMatch(details, /旧样本未记录/);
  // Name + filesystem on the left, the real current share once on the right.
  assert.match(details, /\$\{name\} · \$\{entry\.fstype\}/);
  assert.match(details, /entry\.percent === null \? "使用率未读到" : percentText\(entry\.percent\)/);
  // Used / total / available stay, with a missing share called out in place.
  assert.match(details, /已用 \$\{bytesText\(entry\.usedBytes\)\} \/ 总量 \$\{bytesText\(entry\.totalBytes\)\} · 可用 \$\{bytesText\(entry\.availableBytes\)\}/);
  // The trend title follows the actual disk scope (local aggregate vs root fallback).
  assert.match(details, /title=\{diskChartTitle\(diskScopeKind\)\}/);
});

test("compact keeps one title, symmetric insets and an accessible close", () => {
  const popover = source.slice(source.indexOf("function Popover"), source.indexOf("function ProcessCard"));
  // The compact sheet's host header already names the surface; the body shows
  // only the host name line plus status, refresh and close.
  assert.match(popover, /title=\{layout\.compact \? undefined : "宿主机资源"\}/);
  assert.match(popover, /entry=\{host\.label\}/);
  assert.match(popover, /<QuietButton[\s\S]*?accessibilityLabel="重新采样"/);
  assert.match(popover, /accessibilityRole="button" accessibilityLabel="关闭宿主机资源详情"/);
  // One 12 DP inset on every side, and no width cap that would offset the body
  // inside a wider sheet.
  assert.match(popover, /padding: POPOVER_PADDING/);
  assert.match(popover, /maxWidth: layout\.compact \? undefined : 400/);
  assert.equal((popover.match(/<ScrollView/g) ?? []).length, 1);
});


test("stale disk refreshes are labelled while keeping the last aggregate reading", () => {
  const popover = source.slice(source.indexOf("function Popover"), source.indexOf("function ProcessCard"));
  assert.match(source, /const diskStale = value\?\.diskStale === true;/);
  assert.match(popover, /\{diskStale \? \(/);
  assert.match(popover, /磁盘读数陈旧 · 刷新失败，沿用上次读数/);
  const footer = source.slice(source.indexOf("export function HostMonitorItem"), source.indexOf("const CHART_BUCKETS"));
  assert.match(footer, /diskStale \? "硬盘读数陈旧"/);
});

test("the sampling basis uses the live cadence and current disk scope", () => {
  const details = source.slice(source.indexOf("function HostDetails"));
  assert.match(details, /diskCurveBasis\(intervalSeconds, diskScopeKind\)/);
  assert.match(details, /title=\{diskChartTitle\(diskScopeKind\)\}/);
  assert.match(details, /diskScopeKind: "local-disks" \| "root-disk" \| null/);
  assert.doesNotMatch(details, /中间 2 秒采样/);
  assert.doesNotMatch(details, /硬盘曲线为本地磁盘汇总/);
  const hostDetailsCall = source.slice(source.indexOf("<HostDetails"), source.indexOf("function ProcessCard"));
  assert.match(hostDetailsCall, /diskScopeKind=\{diskTotal\?\.scope \?\? null\}/);
});
