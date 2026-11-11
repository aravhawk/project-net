import "server-only";

/** Delete a Clerk user through the Backend API. A user that is already gone counts as deleted. */
export async function deleteClerkUser(clerkUserId: string): Promise<void> {
  const { clerkClient } = await import("@clerk/nextjs/server");
  try {
    await (await clerkClient()).users.deleteUser(clerkUserId);
  } catch (err) {
    if ((err as { status?: number })?.status === 404) return;
    throw err;
  }
}
