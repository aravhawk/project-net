"use client";

import { useEffect, useRef, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Entrance and scroll reveals for the landing page, in CSS (see `.pn-reveal` in app/globals.css) so the page ships no
 * animation library. Motion carries meaning here: it sequences what to read first. Reduced motion collapses every
 * duration through the global media query. Without JavaScript the page's noscript rule makes everything visible.
 */

/** Fades and rises into place. `inView` waits for the element to scroll into view. */
export function Reveal({
  children,
  className,
  delay = 0,
  y = 14,
  inView = false,
}: {
  children: ReactNode;
  className?: string;
  delay?: number;
  y?: number;
  inView?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!inView || !el) return;
    if (typeof IntersectionObserver === "undefined") {
      el.dataset.in = "";
      return;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        el.dataset.in = "";
        io.disconnect();
      },
      { threshold: 0.15, rootMargin: "0px 0px -8% 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [inView]);

  // Above the fold (no inView) the content is visible in the server HTML and only settles into place, so the hero
  // paints immediately and never waits on JavaScript. Scroll reveals below the fold start transparent.
  return (
    <div
      ref={ref}
      className={cn("pn-reveal", inView ? "pn-reveal-scroll" : "pn-reveal-load", className)}
      style={{ "--pn-y": `${inView ? y : Math.round(y / 2)}px`, "--pn-delay": `${delay}s` } as CSSProperties}
    >
      {children}
    </div>
  );
}

/** The hero ticket is set down on the page: it rises and settles from a slight tilt, then leans toward a mouse pointer. */
export function TicketEntrance({ children, className }: { children: ReactNode; className?: string }) {
  const tilt = useRef<HTMLDivElement>(null);
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || !tilt.current) return;
    const r = e.currentTarget.getBoundingClientRect();
    tilt.current.style.setProperty("--pn-ry", `${((e.clientX - r.left) / r.width - 0.5) * 5}deg`);
    tilt.current.style.setProperty("--pn-rx", `${((e.clientY - r.top) / r.height - 0.5) * -4}deg`);
  };
  const onLeave = () => {
    tilt.current?.style.removeProperty("--pn-ry");
    tilt.current?.style.removeProperty("--pn-rx");
  };
  return (
    <div className={cn("pn-reveal pn-ticket", className)} onPointerMove={onMove} onPointerLeave={onLeave}>
      <div ref={tilt} className="pn-ticket-tilt">
        {children}
      </div>
    </div>
  );
}
