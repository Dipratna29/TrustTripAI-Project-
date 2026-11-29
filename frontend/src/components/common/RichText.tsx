import React from "react";
import { StyleProp, StyleSheet, Text, TextStyle, View } from "react-native";

/**
 * Minimal Markdown for AI replies: headings (#), bullet (-, *, •) and numbered lists, **bold**,
 * and tables flattened to "a · b · c" rows. Anything else is shown as plain text.
 */
export default function RichText({ text, style }: { text: string; style?: StyleProp<TextStyle> }) {
  const lines = (text || "").replace(/\r/g, "").split("\n");
  const out: React.ReactNode[] = [];
  lines.forEach((raw, i) => {
    const line = raw.trimEnd();
    if (!line.trim()) {
      out.push(<View key={i} style={{ height: 6 }} />);
      return;
    }
    if (/^\s*\|?\s*:?-{3,}/.test(line)) return; // table separator
    const heading = line.match(/^\s*#{1,4}\s+(.*)$/);
    const bullet = line.match(/^(\s*)[-*•]\s+(.*)$/);
    const numbered = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/);
    if (heading) {
      out.push(<Text key={i} style={[style, styles.heading]}>{inline(heading[1], style)}</Text>);
    } else if (bullet) {
      out.push(
        <View key={i} style={[styles.row, { paddingLeft: Math.min(24, bullet[1].length * 6) }]}>
          <Text style={[style, styles.marker]}>•</Text>
          <Text style={[style, styles.flex]}>{inline(bullet[2], style)}</Text>
        </View>
      );
    } else if (numbered) {
      out.push(
        <View key={i} style={[styles.row, { paddingLeft: Math.min(24, numbered[1].length * 6) }]}>
          <Text style={[style, styles.marker]}>{numbered[2]}.</Text>
          <Text style={[style, styles.flex]}>{inline(numbered[3], style)}</Text>
        </View>
      );
    } else if (line.includes("|") && line.trim().startsWith("|")) {
      const cells = line.split("|").map((c) => c.trim()).filter(Boolean);
      out.push(<Text key={i} style={style}>{inline(cells.join("  ·  "), style)}</Text>);
    } else {
      out.push(<Text key={i} style={style}>{inline(line, style)}</Text>);
    }
  });
  return <View>{out}</View>;
}

function inline(text: string, style?: StyleProp<TextStyle>): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|__[^_]+__)/g).filter((p) => p !== "");
  return parts.map((p, i) =>
    /^(\*\*|__).*(\*\*|__)$/.test(p) ? (
      <Text key={i} style={[style, styles.bold]}>{p.slice(2, -2)}</Text>
    ) : (
      p.replace(/`([^`]+)`/g, "$1")
    )
  );
}

const styles = StyleSheet.create({
  heading: { fontWeight: "800", marginTop: 4, marginBottom: 2 },
  row: { flexDirection: "row", alignItems: "flex-start", marginVertical: 1 },
  marker: { width: 18 },
  flex: { flex: 1 },
  bold: { fontWeight: "800" },
});
