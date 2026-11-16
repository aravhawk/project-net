import { cn } from "@/lib/utils";
import { initials } from "@/lib/format";

/** Square "ID stamp" avatar. Approved uploads only; otherwise initials. */
export function Avatar({
  name,
  src,
  size = 32,
  className,
}: {
  name: string;
  src?: string | null;
  size?: number;
  className?: string;
}) {
  // A rounded square whose corner scales with its size (a fixed radius would turn a small avatar into a circle).
  const style = { width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.36)), borderRadius: Math.min(Math.round(size * 0.28), 18) };
  if (src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
        style={style}
        className={cn("shrink-0 bg-paper-3 object-cover outline outline-1 -outline-offset-1 outline-ink/10", className)}
      />
    );
  }
  return (
    <span
      aria-hidden
      style={style}
      className={cn(
        "inline-grid shrink-0 place-items-center bg-paper-3 font-mono font-medium tracking-tight text-ink-2 outline outline-1 -outline-offset-1 outline-ink/10 select-none",
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}
