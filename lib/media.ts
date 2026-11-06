/** Public URL for an approved upload. Served (with auth + status checks) by app/media/[id]/route.ts. */
export function mediaUrl(uploadId: string | null | undefined, variant?: "thumb") {
  if (!uploadId) return null;
  return variant ? `/media/${uploadId}?v=${variant}` : `/media/${uploadId}`;
}
