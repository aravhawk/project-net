import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Shared pieces for generated brand images (favicon, Apple icon, social card).
 * Satori renders these, so styles are inline flexbox only. Colors mirror the light theme tokens in
 * app/globals.css (paper, ink) as hex because ImageResponse does not read CSS variables.
 *
 * Fonts: Newsreader (SIL OFL, see assets/fonts/Newsreader-OFL.txt), instanced at weight 450 and
 * subset to the glyphs these images use. If you add copy to an image, add its glyphs to the subset.
 */

export const BRAND = {
  paper: "#f3f2ee",
  ink: "#181b24",
  inkSoft: "#555a68",
  rule: "#cfcdc6",
} as const;

const fontsPromise = Promise.all([
  readFile(join(process.cwd(), "assets/fonts/Newsreader-Regular-subset.ttf")),
  readFile(join(process.cwd(), "assets/fonts/Newsreader-Italic-subset.ttf")),
]);

export async function loadBrandFonts() {
  const [regular, italic] = await fontsPromise;
  return [
    { name: "Newsreader", data: regular, weight: 400 as const, style: "normal" as const },
    { name: "Newsreader", data: italic, weight: 400 as const, style: "italic" as const },
  ];
}

/** The "Pn" square stamp from components/shell/wordmark.tsx, scaled to `size` pixels. */
export function Stamp({ size, border }: { size: number; border?: number }) {
  const b = border ?? Math.max(2, Math.round(size * 0.04));
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        border: `${b}px solid ${BRAND.ink}`,
        borderRadius: Math.round(size * 0.125),
        background: BRAND.paper,
        color: BRAND.ink,
        fontFamily: "Newsreader",
        fontStyle: "italic",
        fontSize: Math.round(size * 0.53),
        lineHeight: 1,
        letterSpacing: "-0.02em",
        paddingTop: Math.round(size * 0.13),
      }}
    >
      Pn
    </div>
  );
}
