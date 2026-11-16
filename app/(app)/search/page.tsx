import { redirect } from "next/navigation";
import { normalizeTag } from "@/lib/feed/queries";
import { pick, type SearchParams } from "@/lib/feed/params";

/**
 * Search is the command palette (Cmd or Ctrl K), not a page. This route only keeps old links working: a tag goes to its
 * tag page, anything else opens the palette on Home.
 */
export default async function SearchRedirect({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const q = (pick(sp.q) ?? "").trim();
  const tag = normalizeTag(pick(sp.tag) ?? (q.startsWith("#") ? q : "")).slice(0, 60);
  if (/^[a-z0-9-]+$/.test(tag)) redirect(`/tags/${encodeURIComponent(tag)}`);
  redirect("/home?search=1");
}
