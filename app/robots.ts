import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { APP_URL, deployContext } from "@/lib/env";
import { isMediaHost } from "@/lib/media-config";
import { buildRobots } from "@/lib/seo/indexing";

/**
 * robots.txt. Production allows the public pages and keeps crawlers out of the signed-in app; every other deploy, and
 * the media host on any deploy, disallows everything (lib/seo/indexing.ts). The media host is a second hostname of this
 * same deployment and robots.txt skips proxy.ts, so the Host header is checked here, which makes this file per request.
 */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const mediaHost = isMediaHost((await headers()).get("host"));
  return buildRobots({ context: deployContext, appUrl: APP_URL, mediaHost });
}
