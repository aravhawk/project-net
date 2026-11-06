import { ClerkProvider } from "@clerk/nextjs";
import { ThemeProvider } from "next-themes";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { clerkEnabled } from "@/lib/env";

export function Providers({ children }: { children: React.ReactNode }) {
  const tree = (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <TooltipProvider delayDuration={250}>
        {children}
        <Toaster position="bottom-right" />
      </TooltipProvider>
    </ThemeProvider>
  );
  if (!clerkEnabled) return tree;
  return (
    <ClerkProvider
      signInUrl="/sign-in"
      signUpUrl="/sign-up"
      appearance={{
        variables: {
          colorPrimary: "oklch(0.47 0.19 264)",
          borderRadius: "4px",
          fontFamily: "var(--font-geist-sans)",
        },
      }}
    >
      {tree}
    </ClerkProvider>
  );
}
