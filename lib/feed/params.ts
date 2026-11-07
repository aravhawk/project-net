/** URL parameter helpers shared by server pages and client filter components. */
import { KIND_LABEL, PROJECT_STATUS_LABEL } from "@/lib/format";

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export type KindParam = keyof typeof KIND_LABEL;
export type StatusParam = keyof typeof PROJECT_STATUS_LABEL;

export function pick(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

export function parseKind(v: string | undefined): KindParam | undefined {
  return v && v in KIND_LABEL ? (v as KindParam) : undefined;
}

export function parseStatus(v: string | undefined): StatusParam | undefined {
  return v && v in PROJECT_STATUS_LABEL ? (v as StatusParam) : undefined;
}

/** Build `/path?a=1&b=2`, dropping empty values. */
export function buildHref(path: string, params: Record<string, string | null | undefined>) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}

export const KIND_PLURAL: Record<KindParam, string> = {
  project: "Projects",
  update: "Updates",
  research: "Research",
  ask: "Asks",
  note: "Notes",
};
