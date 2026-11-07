/** Fixtures for membership service tests. */
import { users, type User } from "@/lib/db/schema";
import type { Db } from "@/lib/db/core";

let seq = 0;

export async function makeUser(db: Db, overrides: Partial<typeof users.$inferInsert> = {}): Promise<User> {
  seq += 1;
  const [row] = await db
    .insert(users)
    .values({
      email: `member${seq}@example.com`,
      handle: `member_${seq}`,
      legalName: `Test Member ${seq}`,
      status: "active",
      identityId: `dev:member${seq}@example.com`,
      activatedAt: new Date(),
      onboardedAt: new Date(),
      ...overrides,
    })
    .returning();
  return row;
}
