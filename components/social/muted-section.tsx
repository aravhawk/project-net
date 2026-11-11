import { getDb } from "@/lib/db";
import { listMuted } from "@/lib/social/mutes";
import { MutedList } from "./muted-list";

/**
 * Server wrapper for Settings: loads the viewer's muted members and tags and renders <MutedList>.
 * Mount it inside a settings section titled "Muted": <MutedSection viewerId={viewer.id} />.
 */
export async function MutedSection({ viewerId }: { viewerId: string }) {
  const muted = await listMuted(await getDb(), viewerId);
  return <MutedList members={muted.members} tags={muted.tags} />;
}
