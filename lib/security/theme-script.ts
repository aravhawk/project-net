/**
 * Applies the stored or system theme before paint, matching next-themes' "theme" key. Used by the last-resort
 * error boundary (app/global-error.tsx), which cannot read a request nonce. The CSP allows exactly this script by
 * hash (lib/security/csp.ts), so changing it here updates the policy automatically.
 */
export const THEME_SCRIPT = `try{var t=localStorage.getItem('theme');var d=t==='dark'||((!t||t==='system')&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d)}catch(e){}`;
