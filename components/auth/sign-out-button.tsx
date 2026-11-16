"use client";

import { useClerk } from "@clerk/nextjs";
import { forgetPushOnSignOut } from "@/lib/push/client";
import { SignOutIcon } from "@phosphor-icons/react";
import { devSignOutAction } from "@/app/actions/session";
import { Button } from "@/components/ui/button";

function ClerkSignOut(props: React.ComponentProps<typeof Button>) {
  const { signOut } = useClerk();
  return (
    <Button type="button" data-haptic="tap" onClick={() => void forgetPushOnSignOut().then(() => signOut({ redirectUrl: "/" }))} {...props}>
      <SignOutIcon aria-hidden /> Sign out
    </Button>
  );
}

function DevSignOut(props: React.ComponentProps<typeof Button>) {
  return (
    <form action={devSignOutAction}>
      <Button type="submit" data-haptic="tap" {...props}>
        <SignOutIcon aria-hidden /> Sign out
      </Button>
    </form>
  );
}

/** Sign out for pages outside the app shell. `clerk` comes from the server (`clerkEnabled`). */
export function SignOutButton({ clerk, variant = "outline", size = "default" }: { clerk: boolean; variant?: "outline" | "ghost" | "default"; size?: "default" | "sm" | "lg" }) {
  return clerk ? <ClerkSignOut variant={variant} size={size} /> : <DevSignOut variant={variant} size={size} />;
}
