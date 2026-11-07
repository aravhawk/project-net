import { UserError } from "@/lib/errors";
import { screenText } from "./screening";

/** Collapse whitespace; official names are 2 to 100 characters with at least one letter. */
export function cleanLegalName(input: string): string {
  const name = input.normalize("NFC").replace(/\s+/g, " ").trim();
  if (name.length < 2 || [...name].length > 100) {
    throw new UserError("Enter your full official name (2 to 100 characters).", "invalid_name");
  }
  if (!/\p{L}/u.test(name) || /[@<>]|https?:|www\./i.test(name) || /\d{3,}/.test(name)) {
    throw new UserError("Enter your full official name as it appears on your ID or publications.", "invalid_name");
  }
  return name;
}

/** Plain-text profile fields. Severe wording is refused; ambiguous wording is allowed (people review it later if flagged). */
export function cleanProfileText(label: string, input: string | null | undefined, max: number): string | null {
  const text = (input ?? "").replace(/\r\n/g, "\n").trim();
  if (!text) return null;
  if ([...text].length > max) throw new UserError(`${label} can be at most ${max} characters.`, "too_long");
  if (screenText(text).severity === "severe") throw new UserError(`That ${label.toLowerCase()} can't be saved.`, "screened");
  return text;
}

export type LinkInput = { label: string; url: string };

/** Up to 5 http(s) links with short labels. */
export function cleanLinks(input: LinkInput[]): LinkInput[] {
  const out: LinkInput[] = [];
  for (const raw of input) {
    const url = (raw.url ?? "").trim();
    const label = (raw.label ?? "").trim();
    if (!url && !label) continue;
    let parsed: URL;
    try {
      parsed = new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`);
    } catch {
      throw new UserError(`"${url}" is not a valid link.`, "invalid_link");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new UserError("Links must start with http or https.", "invalid_link");
    if (!parsed.hostname.includes(".") || parsed.username || parsed.password) throw new UserError(`"${url}" is not a valid link.`, "invalid_link");
    const l = label || parsed.hostname.replace(/^www\./, "");
    if ([...l].length > 40) throw new UserError("Link labels can be at most 40 characters.", "too_long");
    if (screenText(l).severity === "severe") throw new UserError("That link label can't be saved.", "screened");
    out.push({ label: l, url: parsed.toString() });
  }
  if (out.length > 5) throw new UserError("You can add up to 5 links.", "too_many");
  return out;
}
