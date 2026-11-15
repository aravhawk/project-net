"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { LightningIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

/**
 * The look and motion of a Signal: the bolt strikes, a ring leaves it, and the count rolls.
 * Motion is feedback for the press; with reduced motion the state simply changes.
 */
export function SignalFace({ active, count, large = false }: { active: boolean; count: number; large?: boolean }) {
  const reduce = useReducedMotion();
  // The count rises when you signal and falls when you take it back, so the roll follows `active`.
  const dir = active ? 1 : -1;
  return (
    <>
      <span className="relative inline-flex">
        <motion.span
          key={String(active)}
          initial={reduce || !active ? false : { scale: 0.5, rotate: -18 }}
          animate={{ scale: 1, rotate: 0 }}
          transition={{ type: "spring", stiffness: 520, damping: 15 }}
          className="inline-flex"
        >
          <LightningIcon weight={active ? "fill" : "regular"} className={large ? "size-4" : "size-3.5"} />
        </motion.span>
        <AnimatePresence>
          {active && !reduce ? (
            <motion.span
              key="ring"
              aria-hidden
              initial={{ scale: 0.4, opacity: 0.55 }}
              animate={{ scale: 2.4, opacity: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
              className="pointer-events-none absolute inset-0 rounded-full border border-signal"
            />
          ) : null}
        </AnimatePresence>
      </span>
      <span className={cn("relative inline-flex overflow-hidden", large ? "h-5" : "h-4")}>
        <AnimatePresence initial={false} mode="popLayout">
          <motion.span
            key={count}
            initial={reduce ? false : { y: dir * 10, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={reduce ? { opacity: 0 } : { y: dir * -10, opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="inline-block leading-none self-center"
          >
            {count}
          </motion.span>
        </AnimatePresence>
      </span>
    </>
  );
}
