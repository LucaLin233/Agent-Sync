import type { PluginHostProps } from "@getpaseo/plugin/client";

type HostColors = PluginHostProps["theme"]["colors"];

/**
 * Only the artboard's series and selection tokens live here. Surfaces, borders,
 * text and status keep the host's own theme slots: the panels are native
 * screens, so their page and cards must look like the rest of Paseo instead of
 * painting a second warm background over it. The user rejected that overlay.
 */
const ARTBOARD_SERIES = {
  light: {
    chart1: "#3d6fb4", chart2: "#7b5cb8", chart3: "#2a9688", chart4: "#c2643f",
  },
  dark: {
    chart1: "#6b9be0", chart2: "#a487e0", chart3: "#4cbfb1", chart4: "#d9774f",
  },
} as const;

/** Host colour slots, typed for the shared chrome components. */
export type ToolboxColors = HostColors;

/** Host slots plus the artboard's series and local selection plate. */
export type ToolboxPalette = HostColors & {
  /** Series tones for CPU / memory / disk / network. */
  readonly chart1: string; readonly chart2: string; readonly chart3: string; readonly chart4: string;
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
  const tokens = luminance(host.surface0) < 0.4 ? ARTBOARD_SERIES.dark : ARTBOARD_SERIES.light;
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
 * The title panel's single interaction colour: the cards artboard's blue series
 * (chart-1). Selection edges, radios and the primary button all read this one
 * source, never the host accent (green in the user's theme) and never the
 * terracotta accent reserved for host-resource series.
 */
export function actionPalette(colors: ToolboxPalette) {
  // Whichever of white / near-black contrasts more with the blue: #3d6fb4
  // takes white (5.08:1), #6b9be0 takes near-black (6.49:1).
  const actionText = contrast(colors.chart1, "#141413") > contrast(colors.chart1, "#ffffff") ? "#141413" : "#ffffff";
  return {
    mark: colors.chart1,
    action: colors.chart1,
    actionText,
    selectedPlate: withAlpha(colors.chart1, 0.1),
    selectedEdge: colors.chart1,
  };
}
