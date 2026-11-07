import { ImageResponse } from "next/og";
import { BRAND, Stamp, loadBrandFonts } from "@/lib/brand/og";

export const size = { width: 512, height: 512 };
export const contentType = "image/png";

/** Favicon and install icon: the "Pn" stamp, ink on paper. Scaled down by browsers for tabs. */
export default async function Icon() {
  return new ImageResponse(
    (
      <div style={{ display: "flex", width: "100%", height: "100%", background: BRAND.paper }}>
        <Stamp size={512} border={26} />
      </div>
    ),
    { ...size, fonts: await loadBrandFonts() },
  );
}
