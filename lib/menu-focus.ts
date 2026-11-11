/**
 * Dialogs opened from a dropdown menu item lose their way back: the item unmounts with the menu, so Radix has no
 * element to return focus to and focus falls to <body>, which breaks keyboard and screen reader flow. The menu
 * trigger records itself here, and the dialog returns focus to it when its own return target is gone.
 */
let lastTrigger: HTMLElement | null = null;

export function rememberMenuTrigger(el: HTMLElement | null) {
  lastTrigger = el;
}

export function takeMenuTrigger(): HTMLElement | null {
  const el = lastTrigger;
  return el && el.isConnected ? el : null;
}
