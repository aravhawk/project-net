import { ImageResponse } from "next/og";
import { BRAND, Stamp, loadBrandFonts } from "@/lib/brand/og";

export const alt = "The Project Network";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Social card. Wordmark and one line only: nothing from inside the network is ever shown. */
export default async function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          width: "100%",
          height: "100%",
          padding: "72px 88px",
          background: BRAND.paper,
          color: BRAND.ink,
          fontFamily: "Newsreader",
        }}
      >
        <div style={{ display: "flex", alignItems: "center" }}>
          <Stamp size={72} border={3} />
          <div style={{ display: "flex", marginLeft: 22, fontSize: 38, letterSpacing: "-0.01em" }}>
            The Project Network
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", width: 120, height: 2, background: BRAND.ink, marginBottom: 40 }} />
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              fontSize: 96,
              lineHeight: 1.04,
              letterSpacing: "-0.025em",
            }}
          >
            <div style={{ display: "flex" }}>A private network</div>
            <div style={{ display: "flex" }}>
              for people who{"\u00A0"}
              <span style={{ fontStyle: "italic" }}>build</span>.
            </div>
          </div>
        </div>
      </div>
    ),
    { ...size, fonts: await loadBrandFonts() },
  );
}
