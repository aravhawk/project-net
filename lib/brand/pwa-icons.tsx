import { ImageResponse } from "next/og";
import { createElement, type ComponentType, type ReactElement } from "react";
import { MagnifyingGlassIcon, BellSimpleIcon, PlusIcon } from "@phosphor-icons/react/dist/ssr";
import { BRAND, Stamp, loadBrandFonts } from "./og";

/**
 * Installed-app artwork, drawn from the same "Pn" stamp as the favicon and Apple icon (lib/brand/og.tsx) so the brand
 * stays identical everywhere. Served as static route handlers under /icons (app/icons/*.png/route.tsx). The file
 * extension in the path keeps them out of the Clerk proxy (see the matcher in proxy.ts).
 *
 *  - any:        the stamp edge to edge, exactly the favicon at 192 and 512 px.
 *  - maskable:   the stamp inside the safe zone (the central 80% circle), on a full paper square, so Android can crop
 *                it to any shape without cutting the mark.
 *  - monochrome: ink only, transparent elsewhere, for themed home screens that recolor the icon by its alpha channel.
 */

export type IconVariant = "any" | "maskable" | "monochrome";

/** Stamp side as a share of the canvas. The stamp's diagonal must stay inside the 80% safe-zone circle: 0.54 * sqrt(2) < 0.8. */
const SAFE_STAMP = 0.54;

function MonoStamp({ size }: { size: number }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        border: `${Math.round(size * 0.05)}px solid #000`,
        borderRadius: Math.round(size * 0.125),
        color: "#000",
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

export async function renderPwaIcon(size: number, variant: IconVariant) {
  const fonts = await loadBrandFonts();
  const stamp = Math.round(size * SAFE_STAMP);
  const centered = { display: "flex", alignItems: "center", justifyContent: "center", width: "100%", height: "100%" } as const;
  const tree =
    variant === "any" ? (
      <div style={{ ...centered, background: BRAND.paper }}>
        <Stamp size={size} border={Math.round(size * 0.0508)} />
      </div>
    ) : variant === "maskable" ? (
      <div style={{ ...centered, background: BRAND.paper }}>
        <Stamp size={stamp} border={Math.round(stamp * 0.05)} />
      </div>
    ) : (
      <div style={centered}>
        <MonoStamp size={stamp} />
      </div>
    );
  return new ImageResponse(tree, { width: size, height: size, fonts });
}

type PhosphorIcon = ComponentType<{ size?: number; color?: string; weight?: "bold" }>;

/**
 * Phosphor's server icons are forwardRef components, which Satori cannot call. Unwrapping them yields the plain
 * <svg> element they render, which Satori draws directly. No new artwork: these are the same icons the app uses.
 */
function unwrap(node: ReactElement): ReactElement {
  let current = node;
  for (let i = 0; i < 4; i++) {
    const type = current.type as { render?: (props: unknown, ref: null) => ReactElement } | string;
    if (typeof type === "string" || !type.render) break;
    current = type.render(current.props, null);
  }
  return current;
}

async function renderShortcutIcon(Icon: PhosphorIcon, size = 192) {
  const fonts = await loadBrandFonts();
  const glyph = unwrap(createElement(Icon, { size: Math.round(size * 0.5), color: BRAND.ink, weight: "bold" }));
  return new ImageResponse(
    (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", width: "100%", height: "100%", background: BRAND.paper }}>
        {glyph}
      </div>
    ),
    { width: size, height: size, fonts },
  );
}

export const shortcutIcons = {
  new: () => renderShortcutIcon(PlusIcon),
  notifications: () => renderShortcutIcon(BellSimpleIcon),
  search: () => renderShortcutIcon(MagnifyingGlassIcon),
};
