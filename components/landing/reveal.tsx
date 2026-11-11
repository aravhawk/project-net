"use client";

import type { ReactNode } from "react";
import { motion, MotionConfig, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";

const EASE = [0.22, 1, 0.36, 1] as const;

/**
 * Entrance and scroll reveals for the landing page. Client leaves only.
 * Motion carries meaning here: it sequences what to read first. With reduced motion the
 * transforms are dropped (MotionConfig) and durations collapse, so content simply appears.
 * Without JavaScript the `pn-reveal` class is neutralized by a noscript rule in the page.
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
  const reduce = useReducedMotion();
  const transition = { duration: reduce ? 0 : 0.7, delay: reduce ? 0 : delay, ease: EASE };
  const target = { opacity: 1, y: 0 };
  return (
    <MotionConfig reducedMotion="user">
      <motion.div
        className={cn("pn-reveal", className)}
        // Above the fold (no inView) content is visible in the server HTML and only settles into place, so the hero
        // paints immediately and never waits on JavaScript. Scroll reveals below the fold may start transparent.
        initial={inView ? { opacity: 0, y } : { opacity: 1, y: Math.round(y / 2) }}
        {...(inView
          ? { whileInView: target, viewport: { once: true, amount: 0.15, margin: "0px 0px -8% 0px" } }
          : { animate: target })}
        transition={transition}
      >
        {children}
      </motion.div>
    </MotionConfig>
  );
}

/** The hero ticket is set down on the page: it rises and settles from a slight tilt. */
export function TicketEntrance({ children, className }: { children: ReactNode; className?: string }) {
  const reduce = useReducedMotion();
  return (
    <MotionConfig reducedMotion="user">
      <motion.div
        className={cn("pn-reveal", className)}
        initial={{ opacity: 1, y: 12, rotate: -1.2 }}
        animate={{ opacity: 1, y: 0, rotate: 0 }}
        transition={{ duration: reduce ? 0 : 0.95, delay: reduce ? 0 : 0.2, ease: EASE }}
      >
        {children}
      </motion.div>
    </MotionConfig>
  );
}
