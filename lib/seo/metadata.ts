import type { Metadata, MetadataRoute } from "next";
import { APP_NAME, APP_URL, deployContext } from "@/lib/env";
import { LEGAL_UPDATED } from "@/lib/legal";
import { indexingAllowed, isIndexable, PUBLIC_PAGES, type PublicPage } from "./indexing";

/**
 * Metadata for the public pages: canonical URL, robots, Open Graph and Twitter card, the sitemap, the landing page's
 * structured data and the search console verification tags. See lib/seo/indexing.ts for what may be indexed.
 */

/**
 * When each public page's text last changed, as YYYY-MM-DD, for the sitemap's lastmod. The legal pages follow
 * LEGAL_UPDATED; change the other two when their visible text changes.
 */
const PAGE_UPDATED: Record<PublicPage, string> = {
  "/": "2026-11-16",
  "/terms": isoDate(LEGAL_UPDATED),
  "/privacy": isoDate(LEGAL_UPDATED),
  "/conduct": "2026-11-16",
};

/** "November 16, 2026" as "2026-11-16", read as a UTC date so the server's time zone cannot shift it. */
export function isoDate(longDate: string): string {
  const time = Date.parse(`${longDate} 00:00 UTC`);
  if (Number.isNaN(time)) throw new Error(`Not a date: ${longDate}`);
  return new Date(time).toISOString().slice(0, 10);
}

/** Absolute URL of a path on the app's canonical origin (NEXT_PUBLIC_APP_URL). */
export function pageUrl(path: string, appUrl: string = APP_URL): string {
  return new URL(path, appUrl).toString();
}

/** The generated social card (app/opengraph-image.tsx). Named explicitly: a page's own openGraph replaces the inherited one. */
const SOCIAL_CARD = { url: "/opengraph-image", width: 1200, height: 630, alt: APP_NAME, type: "image/png" };

type PageOptions = {
  path: PublicPage;
  /** Short page title for the layout's "%s / The Project Network" template, or an absolute one for the landing page. */
  title: string | { absolute: string };
  description: string;
  context?: string;
  appUrl?: string;
};

export function publicPageMetadata({ path, title, description, context = deployContext, appUrl = APP_URL }: PageOptions): Metadata {
  const url = pageUrl(path, appUrl);
  const shareTitle = typeof title === "string" ? title : title.absolute;
  return {
    title,
    description,
    alternates: { canonical: url },
    robots: isIndexable(path, context)
      ? { index: true, follow: true, "max-image-preview": "large" }
      : { index: false, follow: false },
    openGraph: {
      type: "website",
      url,
      siteName: APP_NAME,
      locale: "en_US",
      title: shareTitle,
      description,
      images: [SOCIAL_CARD],
    },
    // The card image comes from openGraph.images.
    twitter: { card: "summary_large_image", title: shareTitle, description },
  };
}

/** The sitemap: the public pages on production, nothing anywhere else. */
export function buildSitemap({ context = deployContext, appUrl = APP_URL }: { context?: string; appUrl?: string } = {}): MetadataRoute.Sitemap {
  if (!indexingAllowed(context)) return [];
  return PUBLIC_PAGES.map((path) => ({ url: pageUrl(path, appUrl), lastModified: PAGE_UPDATED[path] }));
}

/**
 * Organization and WebSite structured data for the landing page, as the text of an application/ld+json script. No
 * SearchAction: search is for members only. `<` is escaped so the text can never close the script element.
 */
export function siteJsonLd(appUrl: string = APP_URL): string {
  const home = pageUrl("/", appUrl);
  const data = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": `${home}#organization`,
        name: APP_NAME,
        url: home,
        logo: pageUrl("/icons/icon-512.png", appUrl),
      },
      {
        "@type": "WebSite",
        "@id": `${home}#website`,
        name: APP_NAME,
        alternateName: "Project Network",
        url: home,
        inLanguage: "en",
        publisher: { "@id": `${home}#organization` },
      },
    ],
  };
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

type Env = Record<string, string | undefined>;

/** A verification token as the search consoles issue it: letters, digits, `-`, `_`, `.` and `=` only. */
const TOKEN = /^[A-Za-z0-9._=-]{8,128}$/;

/**
 * Site verification meta tags (GOOGLE_SITE_VERIFICATION, BING_SITE_VERIFICATION) for the landing page, on production
 * only. Read when the server loads the page module, so on Netlify a changed value takes effect with the next deploy. A
 * value that does not look like a token (for example the whole meta tag pasted in) is ignored.
 */
export function siteVerification(env: Env = process.env, context: string = deployContext): Metadata["verification"] {
  if (!indexingAllowed(context)) return undefined;
  const token = (key: string) => {
    const value = env[key]?.trim();
    return value && TOKEN.test(value) ? value : undefined;
  };
  const google = token("GOOGLE_SITE_VERIFICATION");
  const bing = token("BING_SITE_VERIFICATION");
  if (!google && !bing) return undefined;
  return { ...(google ? { google } : {}), ...(bing ? { other: { "msvalidate.01": bing } } : {}) };
}
