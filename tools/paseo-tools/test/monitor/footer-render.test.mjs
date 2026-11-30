import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The plan can be right while the component ignores it, so also check the
// rendered branch: which JSX block draws the two rates, which draws the clock,
// and that nothing gates the meter on `layout.compact` any more.
const source = readFileSync(new URL("../../client/monitor/monitor.tsx", import.meta.url), "utf8");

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
  // The disk keeps its explicit term in the popover, chosen by scope.
  assert.match(source, /label=\{diskTotal\?\.scope === "root-disk" \? "系统盘 \/" : "本地磁盘"\}/);
  // The 30 px primary reading lives in each grid card.
  assert.match(source, /fontSize: 30/);
  // /proc wording is behind the disclosure, not in the first screen.
  assert.match(source, /function HostDetails/);
  assert.match(source, /\/proc\/stat/);
  // The trends are short, not the old 44 DP wall.
  assert.match(source, /height=\{26\}/);
});

test("footer groups use the plan's roomier inset and a thicker short track", () => {
  // The three groups at the real ~310 DP sidebar drop the repeated glyph, keep
  // name + percentage on one line and draw the 5 DP track beneath with a 5 DP gap.
  assert.match(source, /paddingHorizontal: padX/);
  assert.match(source, /gap: trackBelow \? 5 : iconGap/);
  assert.match(source, /height: 5,\s*\n\s*borderRadius: 3,/);
  const layout = readFileSync(new URL("../../shared/monitor/layout.ts", import.meta.url), "utf8");
  assert.match(layout, /columnPadX: trackBelow \? FOOTER_LABELED_COL_PAD_X : FOOTER_COL_PAD_X/);
});

test("the popover is the cards.html host panel, not four stacked full cards", () => {
  // Header: title + connection, status pill, refresh; then the footer preview.
  for (const text of ["宿主机资源", "重新采样", ">刷新<", "Paseo daemon 主进程"]) {
    assert.ok(source.includes(text), text);
  }
  // 2x2 grid order CPU / memory / system disk / network, each a HostCard.
  const calls = [...source.matchAll(/<HostCard\s[\s\S]{0,120}?label=\{?([^\n]*)/g)].map((m) => m[1]);
  assert.ok(calls.length >= 4, `cards ${calls.length}`);
  assert.match(source, /label="CPU"/);
  assert.match(source, /label="内存"/);
  assert.match(source, /diskTotal\?\.scope === "root-disk" \? "系统盘 \/" : "本地磁盘"/);
  assert.match(source, /label="网络 ↓ 下行"/);
  assert.match(source, /flexBasis: "47%"/);
  // A single same-colour short bar per card and one field line.
  assert.match(source, /<Meter percent=\{percent\} tone=\{tone\} colors=\{colors\} width=\{0\} block \/>/);
  // Trends, per-disk rows and the /proc wording are folded, not on the first screen.
  assert.match(source, /function HostDetails/);
  assert.match(source, /近 3 分钟趋势、磁盘明细与采样口径/);
  assert.match(source, /accessibilityState=\{\{ expanded: detailsOpen \}\}/);
  // The host surface owns the only scroll area; the plugin never nests one.
  assert.doesNotMatch(source, /<ScrollView/);
  assert.match(source, /maxWidth: 400/);
  assert.match(source, /width: "100%"/);
});

test("host cards carry the artboard's real fields", () => {
  assert.match(source, /\$\{value\.cpuCores\} 逻辑核心/);
  assert.match(source, /bytesText\(value\.memoryUsedBytes\)/);
  assert.match(source, /压力正常/);
  assert.match(source, /diskPair\(diskTotal\.usedBytes, diskTotal\.availableBytes\)/);
  assert.match(source, /note=\{`↑ 上行 \$\{up\}`\}/);
  // Load stays one readable line; the row wraps only when its own width runs out.
  assert.match(source, /负载 <Text[^>]*>\{loadText\(value\?\.loadAverage\)\}/);
  // Network has no fake percentage: only the sampled-window peak drives a trend.
  assert.match(source, /max=\{networkPeak\}/);
});

test("the host card is the artboard's four stacked layers", () => {
  const card = source.slice(source.indexOf("function HostCard"), source.indexOf("function HostDetails"));
  // label line -> reading + unit line -> track -> note, in that order.
  const order = ["{label}", "fontSize: 30", "<Meter", "{note}"];
  let cursor = -1;
  for (const part of order) {
    const at = card.indexOf(part);
    assert.ok(at > cursor, `${part} out of order in HostCard`);
    cursor = at;
  }
  // The label is no longer laid out in the same row as the reading.
  assert.doesNotMatch(card, /justifyContent: "space-between"/);
  assert.match(card, /flexBasis: "47%"/);
  // Unit is its own smaller run so a wide number never clips another label.
  assert.match(card, /fontSize: 12, lineHeight: 16, fontWeight: "600"/);
  assert.match(card, /adjustsFontSizeToFit/);
});

test("the network track is a sampled-peak position, not a utilisation", () => {
  assert.match(source, /relativePeakPercent\(value\?\.network\?\.rxBytesPerSecond \?\? null, seriesPeak\(rxRuns\)\)/);
  assert.match(source, /note=\{`↑ 上行 \$\{up\}`\}/);
  assert.match(source, /按近 3 分钟峰值归一化，只表示窗口内的相对位置/);
  assert.doesNotMatch(source, /网络[^"\n]*利用率|利用率[^"\n]*网络/);
  // Rate number and unit travel separately.
  assert.match(source, /function rateParts/);
  assert.match(source, /reading=\{downParts\.reading\}/);
  assert.match(source, /unit=\{downParts\.unit\}/);
});

test("the popover sets no height of its own and lets the host measure it", () => {
  // A forced minHeight (412 DP) padded a ~396 DP body out to the cap and left a
  // visible tail plus a scrollbar; the root now closes at its content height.
  assert.doesNotMatch(source, /HOST_POPOVER_MIN_HEIGHT/);
  const root = source.slice(source.indexOf("const rootStyle"), source.indexOf("return (\n    <View style={rootStyle}>"));
  const rootKeys = root.replace(/\/\/[^\n]*/g, "");
  assert.doesNotMatch(rootKeys, /minHeight|\bheight\b/);
  assert.match(rootKeys, /maxWidth: 400/);
  // The host cap and single scroll area still come from the installed client:
  // PluginPopoverSurface -> MenuSurface({ maxHeight: 440, scrollable: true }).
  assert.match(source, /maxHeight 440 DP/);
  assert.match(source, /owns the only scroll/);
  assert.doesNotMatch(source, /<ScrollView/);
});

test("host popover hierarchy: header, split summary, daemon groups, labelled trends", () => {
  // Header: title 18, host name 14, and no second connection word beside the name.
  assert.match(source, /fontSize: 18, lineHeight: 25, fontWeight: "700" \}\}>宿主机资源/);
  assert.match(source, /fontSize: 14, lineHeight: 21 \}\}>\s*\{host\.label\}/);
  assert.doesNotMatch(source, /\{host\.label\} · \{connectionText\}/);
  // Summary: four independent items that wrap whole, names neutral, only values tinted.
  assert.match(source, /flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10, rowGap: 4/);
  for (const name of ['name: "CPU"', 'name: "内存"', 'name: "硬盘"', 'name: "下行"']) {
    assert.ok(source.includes(name), name);
  }
  // Daemon: CPU and RSS are separate groups that wrap naturally, never ellipsized.
  assert.ok(source.includes('CPU{" "}'));
  assert.ok(source.includes("占用内存 <Text"));
  // Trends: four titled tracks, a text legend for network, one shared axis.
  for (const title of ['title="CPU"', 'title="内存"', 'title="硬盘"', 'title="网络"']) {
    assert.ok(source.includes(title), title);
  }
  assert.match(source, /legend=\{\[\{ label: "下行", color: colors\.chart4 \}, \{ label: "上行", color: colors\.chart2 \}\]\}/);
  assert.equal((source.match(/showAxis=\{false\}/g) ?? []).length, 4);
  assert.match(source, /磁盘明细/);
  assert.match(source, /采样口径/);
});

test("footer type sizes and measured fallbacks move together", () => {
  const layout = readFileSync(new URL("../../shared/monitor/layout.ts", import.meta.url), "utf8");
  // Visible label 12, reading 13, and the hidden measuring nodes reuse the very
  // same style runs, so the plan measures the glyphs it actually draws.
  const labelRun = 'fontSize: 12, lineHeight: 16, fontWeight: "600", flexShrink: 0';
  const valueRun = 'fontSize: 13, lineHeight: 17, fontWeight: "700", fontVariant: ["tabular-nums"], flexShrink: 0';
  assert.ok(source.includes(labelRun));
  assert.ok(source.includes(valueRun));
  const labelAt = source.indexOf(labelRun);
  assert.ok(source.slice(labelAt, labelAt + 200).includes("{label}"));
  const valueAt = source.indexOf(valueRun);
  assert.ok(source.slice(valueAt, valueAt + 200).includes("{percentText(percent)}"));
  // The off-screen measuring row draws the names at the same 12 px run.
  const measureAt = source.indexOf("recordLabelWidth(index");
  const measureBlock = source.slice(measureAt, source.indexOf("</View>", measureAt));
  assert.ok(measureBlock.includes('fontSize: 12, lineHeight: 16, fontWeight: "600"'));
  assert.ok(measureBlock.includes("{reading.label}"));
  assert.match(layout, /export const FOOTER_LABEL_FALLBACK = 26;/);
  assert.match(layout, /export const FOOTER_TEXT_FALLBACK = 46;/);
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
  assert.match(source, /note=\{diskTotal \? diskPair\(diskTotal\.usedBytes, diskTotal\.availableBytes\)/);
  // The network note keeps the real up rate; peak wording lives in the disclosure.
  assert.match(source, /note=\{`↑ 上行 \$\{up\}`\}/);
  assert.match(source, /近 3 分钟峰值/);
});

test("the collapsed first screen stays inside the 414 DP host body", () => {
  // Height budget taken from the styles in this file, with the two bottom
  // notes allowed to wrap to two lines (the memory note always does). One card:
  // label 18 + reading 32 + track 5 + note 18 or 36 + two 2 DP gaps + 10 DP
  // padding + 2 DP border.
  const card = (noteLines) => 18 + 32 + 5 + noteLines * 18 + 2 * 2 + 10 + 2;
  const grid = card(2) + card(2) + 8;
  // Header 49, summary 28, uptime 19, daemon 29, control row 29, five 4 DP gaps.
  const body = 49 + 28 + 19 + grid + 29 + 29 + 5 * 4;
  assert.ok(body <= 414, `first screen ${body} DP exceeds the 414 DP body`);
  assert.ok(body >= 380, `first screen ${body} DP leaves too much dead space`);
  // The budget only holds while these style values hold.
  assert.match(source, /read them as separate blocks without\n\s*\/\/ spending height[^\n]*\n\s*gap: 4,/);
  assert.match(source, /gap: 2, paddingVertical: 5, paddingHorizontal: 12,/);
  assert.match(source, /fontSize: 30, lineHeight: 32/);
  assert.match(source, /paddingVertical: 4, paddingHorizontal: 12, borderRadius: 9, borderWidth: 1/);
  assert.match(source, /flexWrap: "wrap", paddingVertical: 4, paddingHorizontal: 12, borderLeftWidth: 3/);
});

test("trend stats keep a real zero and still omit an absent series", () => {
  const block = source.slice(source.indexOf("const statText"), source.indexOf("const rxLatest"));
  // Both labels depend on the latest sample, so a sampled 0 yields 最新 0% and
  // 峰值 0%; an empty history (latest null) yields neither.
  assert.match(block, /latest === null \? "" : `最新 \$\{latest\.toFixed/);
  assert.match(block, /latest === null \? "" : `峰值 \$\{peak\.toFixed/);
  assert.doesNotMatch(block, /peak <= 0/);
});
