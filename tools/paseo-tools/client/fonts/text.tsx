import { Platform, Text as RNText, TextInput as RNTextInput,
  type StyleProp, type TextInputProps, type TextProps, type TextStyle } from "react-native";
import { fontFamilyFor } from "./index.ts";

/**
 * Pass the plugin face and web tabular figures in front of the caller's style;
 * native gets the caller's style untouched.
 */
function withPluginFont(style: StyleProp<TextStyle>): StyleProp<TextStyle> {
  const family = fontFamilyFor(Platform.OS);
  if (family === undefined) return style;
  return [{ fontFamily: family, fontVariant: ["tabular-nums"] }, style];
}

/** Native Text with the plugin font policy; host components are untouched. */
export function Text({ style, ...rest }: TextProps) {
  return <RNText {...rest} style={withPluginFont(style)} />;
}

/** Native TextInput with the same plugin font policy. */
export function TextInput({ style, ...rest }: TextInputProps) {
  return <RNTextInput {...rest} style={withPluginFont(style)} />;
}
