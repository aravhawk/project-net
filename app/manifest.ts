import type { MetadataRoute } from "next";

/**
 * Web app manifest, served at /manifest.webmanifest (outside the proxy matcher, so it needs no session).
 * Colors are the paper token (see lib/brand/og.tsx and viewport.themeColor in app/layout.tsx, which also covers dark
 * mode: a manifest has a single color, the viewport tags switch with the system theme). Icons are generated from the
 * "Pn" stamp by app/icons/*.png.
 */
export default function manifest(): MetadataRoute.Manifest {
  const paper = "#f3f2ee";
  return {
    id: "/",
    name: "The Project Network",
    short_name: "Project Network",
    description: "An invitation-only site where members post projects and research under their real names.",
    // The signed-in home. Signed-out visitors are sent on to sign in.
    start_url: "/home",
    scope: "/",
    lang: "en",
    dir: "ltr",
    display: "standalone",
    // Browsers pick the first mode they support, so "minimal-ui" is only the fallback for ones without standalone.
    display_override: ["standalone", "minimal-ui"],
    orientation: "any",
    background_color: paper,
    theme_color: paper,
    categories: ["social", "productivity"],
    launch_handler: { client_mode: ["navigate-existing", "auto"] },
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon-monochrome-512.png", sizes: "512x512", type: "image/png", purpose: "monochrome" },
    ],
    shortcuts: [
      {
        name: "New entry",
        short_name: "New",
        description: "Start writing an entry",
        url: "/new",
        icons: [{ src: "/icons/shortcut-new.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Notifications",
        short_name: "Activity",
        description: "See what is new",
        url: "/notifications",
        icons: [{ src: "/icons/shortcut-notifications.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Search",
        short_name: "Search",
        description: "Search entries and members",
        url: "/home?search=1",
        icons: [{ src: "/icons/shortcut-search.png", sizes: "192x192", type: "image/png" }],
      },
    ],
    screenshots: [
      { src: "/screenshots/wide-home.png", sizes: "1280x800", type: "image/png", form_factor: "wide", label: "The home feed" },
      { src: "/screenshots/wide-project.png", sizes: "1280x800", type: "image/png", form_factor: "wide", label: "An entry" },
      { src: "/screenshots/wide-spaces.png", sizes: "1280x800", type: "image/png", form_factor: "wide", label: "Spaces" },
      { src: "/screenshots/narrow-home.png", sizes: "780x1688", type: "image/png", form_factor: "narrow", label: "The home feed on a phone" },
      { src: "/screenshots/narrow-entry.png", sizes: "780x1688", type: "image/png", form_factor: "narrow", label: "An entry on a phone" },
    ],
  };
}
