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

## States and forms

- Every list needs designed empty, loading and error states. Skeletons should match the shape of the content and live inside the page, around the part that is slow (not as a route-level `loading.tsx`; see AGENTS.md).
- Forms: label above the input, hint or error below, inline errors, pending states on submit (`useActionState` or `useFormStatus`). Toasts (`sonner`) are for transient confirmation only.

## Responsive and accessible

- Design for 360, 768, 1280 and 1920 px. Tap targets are at least 40px on mobile. The mobile tab bar covers the last 56px (`Page` already pads for it).
- Semantic HTML, visible focus, `aria-label` on icon buttons, `aria-current`, `aria-pressed`, full keyboard support.
- Respect reduced motion. Animate with transform and opacity only.

## Icons

`@phosphor-icons/react` only (use `@phosphor-icons/react/dist/ssr` in server components; names end in `Icon`). No other icon sets, hand-drawn SVG icons or emoji.
