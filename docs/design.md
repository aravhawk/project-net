# Design language

These rules are what keep the interface from looking generated. Read `app/globals.css` for the tokens.

## Color

Warm paper, ink, and one accent.

`paper`, `paper-2`, `paper-3` (surfaces), `ink`, `ink-2`, `ink-3` (text), `rule`, `rule-strong` (hairlines), `signal` (the single accent, cobalt), `signal-ink`, `signal-wash`, `danger`, `danger-wash`.

Never use raw Tailwind palette colors (`gray-500`, `blue-600`) or introduce new hues. Dark mode follows the tokens automatically; check both.

## Type

- Sans (Geist) for UI and body text.
- `type-display` (Newsreader serif) only for page titles, entry titles and a few editorial headings.
- `font-mono` or `type-meta` for metadata: member numbers, timestamps, codes, counts.

## Shape and layout

- Soft, never pill. Controls, inputs and tiles use `rounded-md` (10px); menus and popovers `rounded-lg` (14px); dialogs and the command palette `rounded-xl` (18px). Avatars are rounded-square stamps whose radius scales with their size (`components/member/avatar.tsx`). No pills, no `rounded-full` except tiny semantic dots. Tokens live in `app/globals.css`.
- No shadows except `shadow-paper` on floating surfaces.
- Hairline rules (`border-rule`, `divide-rule`) and whitespace instead of card boxes. Never cards inside cards.
- The reading column is 44rem at most.

## Copy

Calm, precise and plain, in sentence case.

- No em dashes or en dashes in visible strings (use periods, commas, colons or parentheses).
- No filler words ("seamless", "elevate", "unleash"), no exclamation marks, no emoji, no "Oops".
- No visible developer notes or placeholder text.

## Writing like a person who knows the product

Generic copy is the quickest tell that a page was generated. The test: if a sentence would fit any other product, rewrite it.

- Say what happens and who does it. "Members publish projects under their real names" beats "a network for builders".
- State only what the code does. Check a claim against the product before writing it (the lineage rules in AGENTS.md are the usual trap).
- No slogans or aphorisms, no "X, not Y" or "less X, more Y", no lists of three fragments for rhythm ("No ads. No reposts. No feed."). Write one sentence with the facts in it.
- No headline with one emphasized word, no section whose heading is a mood ("Made for work in progress"). A heading says what the section contains.
- Name the real thing: the 21-day Discover window, the 500 character note, the 90 day name change. A number or a mechanism is what makes a sentence ours.
- Do not underline text that is not a link.

## Layout tells to avoid

- Identical sections stacked with the same rule, padding and fade-in. Alternate the column that carries the visual, and alternate the ground (`bg-paper-2/50` bands, never a dark or tinted jump).
- Fading every element in on scroll. Reveal a section once, with about 10px of travel; the hero settles on load and never waits for JavaScript.
- Three equal cards with an icon on top, a pill badge above the headline, gradient or glow backgrounds, sparkle iconography.
- Visitor-facing sections that show nothing true. Show the real component (the invitation stubs, the status tracks, a working Signal) rather than a picture of one.

## States and forms

- Every list needs designed empty, loading and error states. Skeletons should match the shape of the content and live inside the page, around the part that is slow (not as a route-level `loading.tsx`; see AGENTS.md).
- Forms: label above the input, hint or error below, inline errors, pending states on submit (`useActionState` or `useFormStatus`). Toasts (`sonner`) are for transient confirmation only.

## Responsive and accessible

- Design for 360, 768, 1280 and 1920 px. Tap targets are at least 40px on mobile. The mobile tab bar covers the last 56px (`Page` already pads for it).
- Semantic HTML, visible focus, `aria-label` on icon buttons, `aria-current`, `aria-pressed`, full keyboard support.
- Respect reduced motion. Animate with transform and opacity only.

## Icons

`@phosphor-icons/react` only (use `@phosphor-icons/react/dist/ssr` in server components; names end in `Icon`). No other icon sets, hand-drawn SVG icons or emoji.
