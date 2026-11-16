import { headers } from "next/headers";
import { ClerkProvider } from "@clerk/nextjs";
import { ThemeProvider } from "next-themes";
import { TooltipProvider } from "@/components/ui/tooltip";
import { HapticsProvider } from "@/components/haptics/haptics-provider";
import { Toaster } from "@/components/ui/sonner";
import { PwaRuntime } from "@/components/pwa/pwa-runtime";
import { clerkEnabled } from "@/lib/env";

/**
 * Root providers. Reading the request's nonce (set by proxy.ts for the Content-Security-Policy) does two jobs:
 * it hands the nonce to the inline theme script and to ClerkProvider, and it makes every page render per request,
 * which a nonce-based CSP requires (a prerendered page has no request to take a nonce from).
 */
export async function Providers({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const tree = (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange nonce={nonce}>
      <TooltipProvider delayDuration={250}>
        {children}
        {/* On a phone the toasts clear the 56px tab bar and the home indicator. */}
        <Toaster
          position="bottom-right"
          offset={{ bottom: "calc(1.5rem + env(safe-area-inset-bottom))" }}
          mobileOffset={{ bottom: "calc(4.5rem + env(safe-area-inset-bottom))" }}
        />
        <PwaRuntime />
        <HapticsProvider />
      </TooltipProvider>
    </ThemeProvider>
  );
  if (!clerkEnabled) return tree;
  return (
    <ClerkProvider
      dynamic
      nonce={nonce}
      signInUrl="/sign-in"
      signUpUrl="/sign-up"
      appearance={{
        // See the layer order at the top of app/globals.css: Clerk's CSS goes below our Tailwind utilities.
        cssLayerName: "clerk",
        variables: {
          colorPrimary: "oklch(0.47 0.19 264)",
          borderRadius: "10px",
          fontFamily: "var(--font-geist-sans)",
        },
      }}
    >
      {tree}
    </ClerkProvider>
  );
}
