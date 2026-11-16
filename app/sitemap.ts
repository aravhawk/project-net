import type { MetadataRoute } from "next";
import { buildSitemap } from "@/lib/seo/metadata";

/** The public marketing and legal pages, on production only (lib/seo/indexing.ts). No member content, ever. */
export default function sitemap(): MetadataRoute.Sitemap {
  return buildSitemap();
}
