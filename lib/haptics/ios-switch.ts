/**
 * The iOS tick. Safari (17.4 and later) gives a light haptic when a native switch toggles, so a hidden
 * `<input type="checkbox" switch>` inside a `<label>` is toggled by clicking the label.
 *
 * The element is created lazily (on the first user gesture, see HapticsProvider), is invisible and out of the layout,
 * hidden from assistive technology and unfocusable. Its styles are set through the CSSOM, which the Content Security
 * Policy allows, unlike a `style` attribute.
 */
let label: HTMLLabelElement | null = null;

export function ensureSwitch(): HTMLLabelElement | null {
  if (typeof document === "undefined" || !document.body) return null;
  if (label?.isConnected) return label;

  const el = document.createElement("label");
  el.setAttribute("aria-hidden", "true");
  el.setAttribute("inert", "");
  el.setAttribute("data-pn-haptic-switch", "");
  Object.assign(el.style, {
    position: "fixed",
    top: "0",
    left: "-9999px",
    width: "1px",
    height: "1px",
    margin: "0",
    padding: "0",
    overflow: "hidden",
    opacity: "0",
    pointerEvents: "none",
    userSelect: "none",
    contain: "strict",
  } satisfies Partial<CSSStyleDeclaration>);

  const input = document.createElement("input");
  input.type = "checkbox";
  input.setAttribute("switch", "");
  input.setAttribute("aria-hidden", "true");
  input.setAttribute("inert", "");
  input.tabIndex = -1;
  input.autocomplete = "off";
  el.appendChild(input);

  document.body.appendChild(el);
  label = el;
  return el;
}

/** One tick. Must run inside a user gesture on iOS. */
export function tickSwitch(): void {
  ensureSwitch()?.click();
}
