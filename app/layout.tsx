import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Newsreader } from "next/font/google";
import "./globals.css";
import { cn } from "@/lib/utils";
import { Providers } from "@/components/providers";
import { APP_URL } from "@/lib/env";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });
const newsreader = Newsreader({ variable: "--font-newsreader", subsets: ["latin"], style: "normal", axes: ["opsz"] });
// The italic is the same family (both register as "Newsreader"), declared on its own so it is not preloaded: the "Pn"
// stamp is drawn as outlines, so only an emphasized word in a serif heading needs this file, and the browser fetches
// it only then.
const newsreaderItalic = Newsreader({
  variable: "--font-newsreader-italic",
  subsets: ["latin"],
  style: "italic",
  axes: ["opsz"],
  preload: false,
});

export const metadata: Metadata = {
  metadataBase: new URL(APP_URL),
  title: { default: "The Project Network", template: "%s / The Project Network" },
  description: "An invitation-only site where members post projects and research under their real names.",
  robots: { index: false, follow: false },
  applicationName: "The Project Network",
  // Installed on an iPhone or iPad. "default" keeps the status bar readable on the paper background in both themes.
  appleWebApp: { capable: true, title: "Project Network", statusBarStyle: "default" },
  // Next only emits the unprefixed mobile-web-app-capable tag; older iOS versions still look for the Apple one.
  other: { "apple-mobile-web-app-capable": "yes" },
  formatDetection: { telephone: false, email: false, address: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Draw under the notch and home indicator (the shell pads for env(safe-area-inset-*)). Zoom stays enabled.
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f3f2ee" },
    { media: "(prefers-color-scheme: dark)", color: "#16181f" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={cn("h-full antialiased", geistSans.variable, geistMono.variable, newsreader.variable, newsreaderItalic.variable)}
    >
      <body className="min-h-full pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
