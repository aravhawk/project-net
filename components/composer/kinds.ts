import type { EntryKind } from "@/components/entry/kind-mark";

/** Plain-language copy for each entry kind, used by the type picker and the form headers. */
export const KIND_COPY: Record<EntryKind, { title: string; when: string; heading: string }> = {
  project: {
    title: "Project",
    when: "A living page for something you are building. Add updates as it changes.",
    heading: "New project",
  },
  update: {
    title: "Update",
    when: "A dated progress note on a project you own or collaborate on.",
    heading: "New update",
  },
  research: {
    title: "Research",
    when: "Findings, a preprint or a write-up, with an abstract and links to the sources.",
    heading: "New research",
  },
  ask: {
    title: "Ask",
    when: "A question or a request for feedback. You can accept the answer that helped.",
    heading: "New question",
  },
  note: {
    title: "Note",
    when: "A short thought tied to your work. Up to 500 characters and at least one tag.",
    heading: "New note",
  },
};

export const COMPOSER_KINDS: EntryKind[] = ["project", "update", "research", "ask", "note"];
