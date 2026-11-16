import type { EntryKind } from "@/components/entry/kind-mark";

/** Plain-language copy for each entry kind, used by the type picker and the form headers. */
export const KIND_COPY: Record<EntryKind, { title: string; when: string; heading: string }> = {
  project: {
    title: "Project",
    when: "Something you’re building. Add updates as it moves.",
    heading: "New project",
  },
  update: {
    title: "Update",
    when: "Progress on one of your projects.",
    heading: "New update",
  },
  research: {
    title: "Research",
    when: "Findings, with an abstract and sources.",
    heading: "New research",
  },
  ask: {
    title: "Ask",
    when: "A question, or a request for feedback.",
    heading: "New question",
  },
  note: {
    title: "Note",
    when: "A short note tied to your work. 500 characters.",
    heading: "New note",
  },
};

export const COMPOSER_KINDS: EntryKind[] = ["project", "update", "research", "ask", "note"];
