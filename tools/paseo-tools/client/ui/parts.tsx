import { type ReactNode, useMemo } from "react";
import { Pressable, View } from "react-native";
import { Text } from "../fonts/text";
import { TYPE, type ToolboxColors, withAlpha } from "./toolbox";

/**
 * Shared chrome for the three toolbox panels. The cards artboard uses one type
 * scale and one card treatment for every surface; keeping the pieces here means
 * the Chinese-titles, workspace-usage and host-resource panels cannot drift.
 */

export function PanelHeader({ title, entry, status, actions, colors, compact, wrap = false }: {
  /** Omitted when the host already titles the surface, as a compact sheet does. */
  title?: string;
  entry: string;
  status?: { label: string; tone: string; plate?: string; text?: string };
  /** Quiet controls that belong beside the status, e.g. refresh. */
  actions?: ReactNode;
  /** Accepted for callers that still pass a decorative glyph; not drawn. */
  badge?: ReactNode;
  badgeTone?: string;
  colors: ToolboxColors;
  compact: boolean;
  /** Opt-in for panels whose header carries a wide status and an action: at
   *  large type the trailing cluster moves to its own row instead of squeezing
   *  the title or overflowing the edge. */
  wrap?: boolean;
}) {
  // The artboard header is a title, an entry line and a status pill — no icon
  // plate, so the three panels share one plain functional header.
  return (
    <View style={{ flexDirection: "row", flexWrap: wrap ? "wrap" : "nowrap", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
      <View style={{ flexShrink: 1, minWidth: 0, gap: 2 }}>
        {title ? (
          <Text style={{ color: colors.foreground, fontSize: compact ? 18 : TYPE.title, lineHeight: compact ? 26 : 24, fontWeight: "600" }}>
            {title}
          </Text>
        ) : null}
        <Text style={{ color: colors.foregroundMuted, fontSize: TYPE.xs, lineHeight: 18 }}>{entry}</Text>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0, marginLeft: wrap ? "auto" : 0 }}>
        {status ? (
          <StatusPill
            label={status.label}
            tone={status.tone}
            plate={status.plate}
            text={status.text}
            colors={colors}
          />
        ) : null}
        {actions}
      </View>
    </View>
  );
}

export function StatusPill({ label, tone, colors, plate, text }: {
  label: string;
  tone: string;
  colors: ToolboxColors;
  /** Optional tinted plate and its readable text, for a graded state. */
  plate?: string;
  text?: string;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 9,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: plate ? withAlpha(tone, 0.55) : colors.border,
        backgroundColor: plate ?? colors.surface2,
      }}
    >
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: tone }} />
      <Text style={{ color: text ?? colors.foreground, fontSize: TYPE.xs, lineHeight: 18 }}>{label}</Text>
    </View>
  );
}

/** The panel-level card: label on top, value underneath, optional note. */
export function SurfaceCard({ label, value, note, colors, children }: {
  label: string;
  value?: ReactNode;
  note?: string;
  colors: ToolboxColors;
  children?: ReactNode;
}) {
  return (
    <View
      style={{
        gap: 6,
        padding: TYPE.sm,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
      }}
    >
      <Text style={{ color: colors.foregroundMuted, fontSize: TYPE.sm, lineHeight: 19 }}>{label}</Text>
      {value}
      {children}
      {note ? <Text style={{ color: colors.foregroundMuted, fontSize: TYPE.xs, lineHeight: 18 }}>{note}</Text> : null}
    </View>
  );
}

/** Feedback keeps one shape for running, success, partial and error states. */
export function Feedback({ tone, title, body, colors }: {
  tone: string;
  title?: string;
  body: string;
  colors: ToolboxColors;
}) {
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={{
        paddingVertical: 9,
        paddingHorizontal: 12,
        borderWidth: 1,
        borderColor: colors.border,
        borderLeftWidth: 3,
        borderLeftColor: tone,
        borderRadius: 9,
        backgroundColor: colors.surface1,
      }}
    >
      {title ? (
        <Text style={{ color: tone, fontSize: TYPE.md, lineHeight: 21, fontWeight: "600" }}>{title}</Text>
      ) : null}
      <Text style={{ color: colors.foregroundMuted, fontSize: TYPE.sm, lineHeight: 20 }}>{body}</Text>
    </View>
  );
}

export function SectionBar({ title, right, colors }: { title: string; right?: ReactNode; colors: ToolboxColors }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <Text style={{ flexShrink: 1, color: colors.foreground, fontSize: TYPE.title, lineHeight: 24, fontWeight: "600" }}>{title}</Text>
      {right}
    </View>
  );
}

/**
 * One compact, neutral toolbar control beside the status pill: same 28 DP
 * height, pill radius and surface as the pill, with a border so it still reads
 * as a button. It is deliberately not tinted with a series colour — a blue
 * "refresh" competed with the data tones and made the header look like a
 * primary action. The visible label never changes while busy, so a narrow
 * popover header cannot reflow; hitSlop keeps the 44 DP touch target while the
 * drawn pill stays small. Busy and disabled states stay spoken.
 */
export function QuietButton({ label, accessibilityLabel, onPress, disabled, busy, colors }: {
  label: string;
  /** Spoken name when the visible label is too short. */
  accessibilityLabel?: string;
  onPress: () => void;
  disabled?: boolean;
  /** A read is in flight; the drawn label stays as it is. */
  busy?: boolean;
  colors: ToolboxColors;
}) {
  const style = useMemo(() => ({
    minHeight: 28,
    justifyContent: "center" as const,
    paddingVertical: 3,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    backgroundColor: colors.surface2,
  }), [colors]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: Boolean(disabled), busy: Boolean(busy) }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={8}
      style={({ pressed }) => [style, pressed ? { backgroundColor: colors.surface1 } : null, disabled ? { opacity: 0.6 } : null]}
    >
      <Text style={{ color: disabled ? colors.foregroundMuted : colors.foreground, fontSize: TYPE.xs, lineHeight: 18, fontWeight: "600" }}>
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * One selectable card: radio, title, optional hint and a trailing meta slot.
 * Kept here so the session list and the three scope choices share one shape,
 * one selected treatment and one accessible radio contract.
 */
export function OptionCard({ selected, disabled, onPress, label, accessibilityLabel, hint, meta, colors, compact, tone, grow }: {
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
  label: string;
  accessibilityLabel?: string;
  hint?: string;
  meta?: ReactNode;
  colors: ToolboxColors;
  compact?: boolean;
  /** The panel's single interaction colour; never the host accent. */
  tone?: string;
  /** Fill the wrapper height so side-by-side scope cards line up. */
  grow?: boolean;
}) {
  const accent = tone ?? colors.foreground;
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected, disabled: Boolean(disabled) }}
      accessibilityLabel={accessibilityLabel ?? label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 10,
        flex: grow ? 1 : undefined,
        paddingVertical: compact ? 10 : 9,
        paddingHorizontal: 12,
        borderWidth: 1,
        borderColor: selected ? accent : colors.border,
        borderRadius: 9,
        backgroundColor: selected ? withAlpha(accent, 0.1) : colors.surface1,
        opacity: disabled ? 0.55 : pressed ? 0.85 : 1,
      })}
    >
      <View
        style={{
          marginTop: 2,
          width: 16,
          height: 16,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: selected ? accent : colors.border,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {selected ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: accent }} /> : null}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ color: colors.foreground, fontSize: TYPE.sm, lineHeight: 20, fontWeight: "600" }}>{label}</Text>
        {hint ? <Text style={{ color: colors.foregroundMuted, fontSize: TYPE.xs, lineHeight: 18 }}>{hint}</Text> : null}
      </View>
      {meta ? <View style={{ flexShrink: 0 }}>{meta}</View> : null}
    </Pressable>
  );
}

/**
 * The artboard's segmented control: one inset track, one raised selected pill.
 * Used for 最近完成轮 / 当前 provider 整轮.
 */
export function Segment({ options, value, onChange, colors, disabled }: {
  options: ReadonlyArray<{ id: string; label: string }>;
  value: string;
  onChange: (id: string) => void;
  colors: ToolboxColors;
  /** An option that cannot work keeps its place but reports its own state. */
  disabled?: (id: string) => boolean;
}) {
  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: "row",
        gap: 2,
        padding: 2,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface2,
      }}
    >
      {options.map((option) => {
        const selected = option.id === value;
        const off = disabled?.(option.id) ?? false;
        return (
          <Pressable
            key={option.id}
            accessibilityRole="tab"
            accessibilityState={{ selected, disabled: off }}
            disabled={off}
            onPress={() => onChange(option.id)}
            style={{
              minHeight: 26,
              justifyContent: "center",
              paddingHorizontal: 10,
              borderRadius: 7,
              backgroundColor: selected ? colors.surface1 : "transparent",
              opacity: off ? 0.45 : 1,
            }}
          >
            <Text style={{ color: selected ? colors.foreground : colors.foregroundMuted, fontSize: TYPE.xs, fontWeight: selected ? "600" : "400" }}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
