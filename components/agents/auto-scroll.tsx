"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDownIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

const PINNED_WITHIN_PX = 24;

/**
 * Keeps a scrolling container at its newest content while it grows, and lets go the moment the member scrolls up.
 * Following eases toward the bottom a little each frame (an instant jump under reduced motion), so streamed text
 * glides instead of stepping. Returns the refs to attach, whether to show "Jump to latest", and `jump`.
 */
export function useAutoScroll<T extends HTMLElement = HTMLDivElement>(enabled = true) {
  const scrollerRef = useRef<T>(null);
  const enabledRef = useRef(enabled);
  const contentRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastTop = useRef(0);
  const frame = useRef(0);
  const [showJump, setShowJump] = useState(false);

  const follow = useCallback(() => {
    cancelAnimationFrame(frame.current);
    const step = () => {
      const el = scrollerRef.current;
      if (!el || !pinned.current || !enabledRef.current) return;
      const delta = el.scrollHeight - el.clientHeight - el.scrollTop;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reduced || delta < 1) {
        el.scrollTop = el.scrollHeight;
        lastTop.current = el.scrollTop;
        return;
      }
      el.scrollTop += Math.max(1, delta * 0.2);
      lastTop.current = el.scrollTop;
      frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  }, []);

  const onScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (el.scrollTop < lastTop.current - 0.5 && distance > PINNED_WITHIN_PX) {
      pinned.current = false;
      setShowJump(true);
    } else if (distance <= PINNED_WITHIN_PX) {
      pinned.current = true;
      setShowJump(false);
    }
    lastTop.current = el.scrollTop;
  }, []);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current && enabledRef.current) follow();
    });
    observer.observe(content);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame.current);
    };
  }, [follow]);

  const jump = useCallback(() => {
    pinned.current = true;
    setShowJump(false);
    follow();
  }, [follow]);

  return { scrollerRef, contentRef, onScroll, showJump, jump };
}

/** The button that brings the newest content back. It appears only after the member scrolled away from the bottom. */
export function JumpToLatest({ visible, onClick, className }: { visible: boolean; onClick: () => void; className?: string }) {
  if (!visible) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={onClick}
      data-haptic="selection"
      className={cn("pn-enter absolute bottom-3 left-1/2 -translate-x-1/2 bg-paper shadow-paper", className)}
    >
      <ArrowDownIcon weight="bold" />
      Jump to latest
    </Button>
  );
}

/** A scrolling area that follows its content. Give the scroller a height through `className` (`h-56`, or `h-full` inside a sized `wrapperClassName`). */
export function AutoScrollArea({
  children,
  className,
  wrapperClassName,
  label,
}: {
  children: React.ReactNode;
  className?: string;
  wrapperClassName?: string;
  label?: string;
}) {
  const { scrollerRef, contentRef, onScroll, showJump, jump } = useAutoScroll();
  return (
    <div className={cn("relative min-h-0", wrapperClassName)}>
      <div
        ref={scrollerRef}
        onScroll={onScroll}
        data-no-pull-refresh
        tabIndex={0}
        role="region"
        aria-label={label ?? "Run activity"}
        className={cn("overflow-y-auto overscroll-contain", className)}
      >
        <div ref={contentRef}>{children}</div>
      </div>
      <JumpToLatest visible={showJump} onClick={jump} />
    </div>
  );
}
