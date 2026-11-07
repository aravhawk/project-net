"use client";

import { useEffect } from "react";
import "./globals.css";

/**
 * Last-resort boundary: replaces the root layout, so it carries its own document, tokens and theme.
 * Fonts from the root layout are not available here, so system serif and sans stacks stand in.
 */

// Applies the stored or system theme before paint, matching next-themes' "theme" key.
const THEME_SCRIPT = `try{var t=localStorage.getItem('theme');var d=t==='dark'||((!t||t==='system')&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d)}catch(e){}`;

export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const digest = (error as { digest?: string } | null)?.digest;

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <title>Something went wrong / The Project Network</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "grid",
          alignItems: "center",
          fontFamily: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
        }}
      >
        <main style={{ width: "100%", maxWidth: "40rem", margin: "0 auto", padding: "4rem 1.25rem" }}>
          <p
            style={{
              margin: 0,
              fontFamily: 'ui-monospace, "SF Mono", Menlo, monospace',
              fontSize: "0.75rem",
              color: "var(--ink-3)",
            }}
          >
            Error
          </p>
          <h1
            style={{
              margin: "0.75rem 0 0",
              fontFamily: 'ui-serif, Georgia, "Times New Roman", serif',
              fontWeight: 450,
              fontSize: "clamp(2.25rem, 6vw, 3rem)",
              lineHeight: 1.08,
              letterSpacing: "-0.015em",
              textWrap: "balance",
            }}
          >
            The Project Network could not load.
          </h1>
          <p style={{ margin: "1rem 0 0", maxWidth: "34rem", lineHeight: 1.6, color: "var(--ink-2)" }}>
            Something failed on our side. Trying again often works. If it keeps happening, come back in a few minutes.
          </p>
          <div style={{ marginTop: "2rem", paddingTop: "1.5rem", borderTop: "1px solid var(--border)" }}>
            <button
              type="button"
              onClick={() => retry()}
              style={{
                height: "2.75rem",
                padding: "0 1.25rem",
                border: 0,
                borderRadius: "4px",
                background: "var(--signal)",
                color: "var(--signal-ink)",
                fontSize: "0.9375rem",
                fontWeight: 500,
                fontFamily: "inherit",
                cursor: "pointer",
              }}
            >
              Try again
            </button>
          </div>
          {digest ? (
            <p
              style={{
                margin: "1.5rem 0 0",
                fontFamily: 'ui-monospace, "SF Mono", Menlo, monospace',
                fontSize: "0.75rem",
                color: "var(--ink-3)",
                wordBreak: "break-all",
              }}
            >
              Reference {digest}
            </p>
          ) : null}
        </main>
      </body>
    </html>
  );
}
