/**
 * Clerk component styling mapped onto the design tokens (paper, ink, signal, hairlines, 10px radius).
 * Tailwind classes on `elements` resolve to token variables, so dark mode follows automatically.
 */
const base = {
  variables: {
    colorPrimary: "oklch(0.47 0.19 264)",
    borderRadius: "10px",
    fontFamily: "var(--font-geist-sans)",
    fontSize: "15px",
  },
  elements: {
    rootBox: "w-full",
    // Clerk's card box clips its overflow (`overflow: hidden`, to round its own corners), and we removed the card's
    // padding, so the content sits right at that clip edge. Anything that is meant to reach past the edge was cut:
    // the "Last used" badge (it hangs above and to the right of its button) and the 2px focus ring around the
    // email field and the buttons. We draw no border or corners here, so there is nothing to clip: let it overflow.
    cardBox: "w-full max-w-none overflow-visible rounded-none border-0 bg-transparent shadow-none",
    card: "w-full overflow-visible rounded-none border-0 bg-transparent p-0 shadow-none",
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
    // Clerk paints the footer ("Secured by Clerk", the sign-up prompt) as a gray strip: a gradient background image on
    // `footer` and a border plus padding on each `footerItem`. Clear all of it so the footer sits on the page.
    footer: "mt-3 bg-transparent bg-none",
    footerItem: "border-0 bg-transparent bg-none px-0 py-3",
    footerAction: "bg-transparent bg-none border-0 p-0",
    footerActionText: "text-ink-2",
    footerActionLink: "text-signal underline underline-offset-4 hover:text-signal",
    formResendCodeLink: "text-signal",
    identityPreview: "w-full justify-between rounded-md border border-rule bg-transparent px-3 py-1.5",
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

/**
 * SignIn and SignUp: on the first step the page supplies its own heading, so Clerk's header is hidden there. Every
 * later step ("Check your email", "Enter the code", "Choose another method") keeps Clerk's header, because it is the
 * only text telling the member what to do next. Clerk marks the step on the card (`cl-signIn-start`, `cl-signIn-emailCode`
 * and so on), which is what these selectors key off.
 */
export const clerkAppearance = {
  variables: base.variables,
  elements: {
    ...base.elements,
    header: "mb-5 items-stretch text-left [.cl-signIn-start_&]:hidden [.cl-signUp-start_&]:hidden",
    headerTitle: "type-display text-left text-[1.375rem] text-ink",
    headerSubtitle: "mt-1 text-left text-[15px] leading-snug text-ink-2",
  },
};

/** UserProfile keeps its own page headings. */
export const clerkProfileAppearance = base;
