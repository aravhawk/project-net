import { ImageResponse } from "next/og";
import { BRAND, Stamp, loadBrandFonts } from "@/lib/brand/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

/** Home screen icon. iOS rounds the corners itself, so the stamp sits inside a full paper square. */
export default async function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: "100%",
          height: "100%",
          background: BRAND.paper,
        }}
      >
        <Stamp size={132} border={6} />
      </div>
    ),
    { ...size, fonts: await loadBrandFonts() },
  );
}
