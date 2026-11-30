import type { PluginHostProps } from "@getpaseo/plugin/client";

type HostColors = PluginHostProps["theme"]["colors"];

/**
 * The toolbox adds module, data and coverage tones to the host theme.
 * Panel chrome uses the host's surfaces, borders and text.
 *
 * Each module owns its identity colours, and the host's five readings own
 * five distinct series colours. Keeping them as named slots (instead of
 * reusing chart-1/chart-2 across modules) is what stops a memory track and the
 * upload track from painting the same tone.
 */
const MODULE_TONES = {
  light: {
    titleTone: "#3D6FB4",
    usageTone: "#1F7A52",
    usageToneSoft: "#3C78AE",
    usageCumulativePlate: "#EAF4EE",
    usageRecentPlate: "#EAF3FB",
    usageCumulativeLabel: "#536158",
    usageRecentLabel: "#506173",
    hostTone: "#087F73",
    seriesCpu: "#1D4ED8",
    seriesMemory: "#6D28D9",
    seriesDisk: "#087F73",
    seriesRx: "#C2410C",
    seriesTx: "#3F6212",
    // Coverage states: a full pass is blue, a partial one orange.
    coverageFull: "#1E5FA8", coverageFullPlate: "#E4EFFF", coverageFullText: "#123A6B",
    coveragePartial: "#B45309", coveragePartialPlate: "#FFF0D9", coveragePartialText: "#7C3A00",
    sessionDot: "#2D7851",
  },
  dark: {
    titleTone: "#6B9BE0",
    usageTone: "#5E9B78",
    usageToneSoft: "#9AC7EB",
    usageCumulativePlate: "#25372E",
    usageRecentPlate: "#2B3D4F",
    usageCumulativeLabel: "#9B9B9B",
    usageRecentLabel: "#B2C2D4",
    hostTone: "#2DD4BF",
    seriesCpu: "#60A5FA",
    seriesMemory: "#B794F6",
    seriesDisk: "#2DD4BF",
    seriesRx: "#FB923C",
    seriesTx: "#A3E635",
    coverageFull: "#7CB4FF", coverageFullPlate: "#1E2A3D", coverageFullText: "#CFE0FF",
    coveragePartial: "#FFA35C", coveragePartialPlate: "#3A271C", coveragePartialText: "#FFD0AA",
    sessionDot: "#63C694",
  },
} as const;

/** Host colour slots, typed for the shared chrome components. */
export type ToolboxColors = HostColors;

/** Host slots plus the toolbox's module identities and host data series. */
export type ToolboxPalette = HostColors & {
  /** Chinese-title module colour. */
  readonly titleTone: string;
  /** Workspace-usage cache accents and matching plates, cumulative then recent. */
  readonly usageTone: string; readonly usageToneSoft: string;
  readonly usageCumulativePlate: string; readonly usageRecentPlate: string;
  readonly usageCumulativeLabel: string; readonly usageRecentLabel: string;
  /** Host-resources module colour, also the sidebar entry's pressed edge. */
  readonly hostTone: string;
  /** CPU / memory / disk / download / upload, all distinct. */
  readonly seriesCpu: string; readonly seriesMemory: string; readonly seriesDisk: string;
  readonly seriesRx: string; readonly seriesTx: string;
  /** Full / partial coverage: dot or border, plate and its readable text. */
  readonly coverageFull: string; readonly coverageFullPlate: string; readonly coverageFullText: string;
  readonly coveragePartial: string; readonly coveragePartialPlate: string; readonly coveragePartialText: string;
  /** The normal per-session cache marker colour. */
  readonly sessionDot: string;
};

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Relative luminance of `#rgb` / `#rrggbb`; unknown formats count as light. */
function luminance(color: string): number {
  const hex = color.trim().replace("#", "");
  const full = hex.length === 3 ? hex.split("").map((c) => c + c).join("") : hex;
  if (!/^[0-9a-f]{6}$/i.test(full)) return 1;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG contrast ratio between two opaque colours. */
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Host colours untouched, plus the series tones for the current brightness.
 * `surface0` is the one theme slot every host build provides for the app
 * background, so it decides light/dark without overriding any host colour.
 */
export function toolboxColors(host: HostColors): ToolboxPalette {
  const tokens = luminance(host.surface0) < 0.4 ? MODULE_TONES.dark : MODULE_TONES.light;
  return { ...host, ...tokens };
}

/**
 * One type scale for the three toolbox panels, taken from the cards artboard:
 * 13 body, 15 card title, 17 section, 20 secondary reading, 30 main reading.
 */
export const TYPE = {
  xs: 12,
  sm: 13,
  md: 15,
  title: 17,
  reading: 20,
  big: 30,
  heading: 22,
} as const;

/** `#rrggbb` plus alpha; anything else (e.g. rgb()) passes through unchanged. */
export function withAlpha(color: string, alpha: number): string {
  return /^#[0-9a-f]{6}$/i.test(color)
    ? color + Math.round(alpha * 255).toString(16).padStart(2, "0")
    : color;
}

/**
 * The title panel's single interaction colour: its own rose module tone.
 * Selection edges, radios and the primary button all read this one source,
 * never the host accent (green in the user's theme) and never a host series
 * colour. The button foreground is chosen from contrast, so the vivid dark
 * rose takes white and the lighter dark-theme rose takes near-black.
 */
export function actionPalette(colors: ToolboxPalette) {
  const actionText = contrast(colors.titleTone, "#141413") > contrast(colors.titleTone, "#ffffff") ? "#141413" : "#ffffff";
  return {
    mark: colors.titleTone,
    action: colors.titleTone,
    actionText,
    selectedPlate: withAlpha(colors.titleTone, 0.1),
    selectedEdge: colors.titleTone,
  };
}
