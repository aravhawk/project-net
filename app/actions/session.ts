"use server";

import { redirect } from "next/navigation";
import { clearDevIdentity } from "@/lib/auth/identity";

/** Development auth sign-out. Clerk sign-out happens client-side via useClerk().signOut. */
export async function devSignOutAction() {
  await clearDevIdentity();
  redirect("/");
}
