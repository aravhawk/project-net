/**
 * Clerk component styling mapped onto the design tokens (paper, ink, signal, hairlines, 4px radius).
 * Tailwind classes on `elements` resolve to token variables, so dark mode follows automatically.
 */
const base = {
  variables: {
    colorPrimary: "oklch(0.47 0.19 264)",
    borderRadius: "4px",
    fontFamily: "var(--font-geist-sans)",
    fontSize: "15px",
  },
  elements: {
    rootBox: "w-full",
    cardBox: "w-full max-w-none rounded-none border-0 bg-transparent shadow-none",
    card: "w-full rounded-none border-0 bg-transparent p-0 shadow-none",
    headerTitle: "type-display text-ink",
    headerSubtitle: "text-ink-2",
    formFieldLabel: "text-sm font-medium text-ink",
    formFieldInput:
      "h-11 rounded-md border border-input bg-card px-3 text-[15px] text-ink shadow-none focus:border-signal focus:ring-2 focus:ring-signal/25",
    formButtonPrimary:
      "h-11 rounded-md bg-signal bg-none text-[15px] font-medium text-signal-ink shadow-none hover:bg-signal/90 focus:ring-2 focus:ring-signal/40",
    socialButtonsBlockButton: "h-11 rounded-md border border-rule-strong bg-transparent text-ink shadow-none hover:bg-paper-2",
    socialButtonsBlockButtonText: "text-[15px] font-medium text-ink",
    dividerLine: "bg-rule",
    dividerText: "text-ink-3",
    footer: "bg-transparent",
    footerActionText: "text-ink-2",
    footerActionLink: "text-signal underline underline-offset-4 hover:text-signal",
    formResendCodeLink: "text-signal",
    identityPreview: "rounded-md border border-rule bg-transparent",
    identityPreviewText: "text-ink",
    identityPreviewEditButton: "text-signal",
    alert: "rounded-md border border-danger/40 bg-danger-wash text-danger",
    formFieldErrorText: "text-danger",
    otpCodeFieldInput: "rounded-md border border-input bg-card text-ink",
    // UserProfile
    navbar: "hidden md:flex border-r border-rule bg-transparent",
    navbarButton: "rounded-md text-ink-2 hover:bg-paper-2 hover:text-ink",
    pageScrollBox: "p-0 md:pl-8",
    profileSectionTitleText: "text-sm font-semibold text-ink",
    badge: "rounded-md bg-paper-2 text-ink-2",
  },
} as const;

/** SignIn and SignUp: the page supplies its own heading, so Clerk's header is hidden. */
export const clerkAppearance = {
  variables: base.variables,
  elements: { ...base.elements, header: "hidden" },
};

/** UserProfile keeps its own page headings. */
export const clerkProfileAppearance = base;
