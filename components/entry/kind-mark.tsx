import {
  CubeIcon,
  FlaskIcon,
  NotePencilIcon,
  QuestionIcon,
  ArrowBendDownRightIcon,
} from "@phosphor-icons/react/dist/ssr";
import { cn } from "@/lib/utils";
import { KIND_LABEL, PROJECT_STATUS_LABEL } from "@/lib/format";

export type EntryKind = keyof typeof KIND_LABEL;
export type ProjectStatus = keyof typeof PROJECT_STATUS_LABEL;

const ICONS = {
  project: CubeIcon,
  update: ArrowBendDownRightIcon,
  research: FlaskIcon,
  ask: QuestionIcon,
  note: NotePencilIcon,
} as const;

export function KindIcon({ kind, className }: { kind: EntryKind; className?: string }) {
  const Icon = ICONS[kind];
  return <Icon aria-hidden weight="regular" className={cn("size-3.5", className)} />;
}

/** Functional label for the entry type, mono, sentence case. */
export function KindMark({ kind, className }: { kind: EntryKind; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 font-mono text-xs text-ink-2", className)}>
      <KindIcon kind={kind} />
      {KIND_LABEL[kind]}
    </span>
  );
}

const STAGES: ProjectStatus[] = ["idea", "building", "shipped"];

/**
 * Project status as a three-step track (idea, building, shipped). Paused/archived render as text only.
 * This conveys real state, so the filled segments are semantic.
 */
export function ProjectStatusTrack({ status, className }: { status: ProjectStatus; className?: string }) {
  const idx = STAGES.indexOf(status);
  return (
    <span className={cn("inline-flex items-center gap-2 font-mono text-xs text-ink-2", className)}>
      {idx >= 0 ? (
        <span aria-hidden className="flex gap-[3px]">
          {STAGES.map((s, i) => (
            <span
              key={s}
              className={cn("h-1.5 w-3 rounded-[2px]", i <= idx ? "bg-signal" : "bg-rule-strong")}
            />
          ))}
        </span>
      ) : null}
      <span>{PROJECT_STATUS_LABEL[status]}</span>
    </span>
  );
}
