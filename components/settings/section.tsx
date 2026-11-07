import type { ReactNode } from "react";

/** A settings section: title and explanation on the left from lg up, controls on the right. Hairline between sections. */
export function SettingsSection({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section className="grid gap-5 border-t border-rule pt-8 first:border-t-0 first:pt-0 lg:grid-cols-[14rem_minmax(0,1fr)] lg:gap-10">
      <div>
        <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
        {description ? <p className="mt-1.5 text-[14px] leading-relaxed text-ink-2">{description}</p> : null}
      </div>
      <div className="min-w-0 max-w-[34rem]">{children}</div>
    </section>
  );
}
