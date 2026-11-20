import type { PlanStep } from "../../../lib/agents/events";

const WORKSPACE = `You are working in the current directory, which is your own sandbox. Node 24, npm and pnpm are installed, and the package registry is the only network you can reach (a public API the member asked for is the one exception). Your tools are bash, read, write and edit.`;

const RULES = `Rules for the app:
- It is a small, good looking, accessible single page app that builds to static files with Vite, using plain JavaScript or React. \`npm run build\` must produce a \`dist\` folder with an index.html at its root.
- The app is served from its own folder, not from the root of a domain, so every address in it must be relative: set \`base: "./"\` in vite.config, and write \`./logo.svg\` or \`assets/logo.svg\`, never \`/logo.svg\`. The build is checked and fails when a built page or stylesheet has an address that starts with a slash.
- There is no backend and no database. Keep state in the page or in localStorage. Never ask for, read or write a secret or a key. Make no network calls except to a public API the member asked for.
- Design with restraint: system fonts, one accent color, plenty of space, clear focus outlines, labels on every control, enough contrast, and a layout that works from a phone to a wide screen. Respect prefers-reduced-motion.
- Do not use emoji or exclamation marks in the app's text, and avoid long dashes. Write calm, specific sentences.
- Keep it small. Fewer files and fewer packages are better. Do not add a test suite or a linter unless asked.`;

/** The planning call: a short checklist of the building work, as JSON. */
export function planSystemPrompt(mode: "build" | "edit"): string {
  const [min, max] = mode === "build" ? [3, 6] : [1, 3];
  return [
    mode === "build" ? "You plan the build of a small web app for a member of a community of student makers." : "You plan one change to a small web app a member already built.",
    `Reply with JSON only, no code fences and no other text, shaped as {"summary": string, "steps": [{"id": string, "title": string}]}.`,
    `"summary" is one plain sentence about ${mode === "build" ? "the app" : "the change"}. "steps" has ${min} to ${max} entries with ids "s1", "s2" and so on, in order. Each title is a short imperative phrase in sentence case with no full stop, such as "Write the timer logic".`,
    "Plan only the work of writing and checking code. Building the final files, the preview and publishing are done for you, so leave them out.",
    "Use no emoji, no exclamation marks and no long dashes.",
  ].join("\n");
}

export function planUserPrompt(mode: "build" | "edit", request: string): string {
  return mode === "build" ? `The member asked for this app:\n\n${request}` : `The member wants this change to their app:\n\n${request}`;
}

const STEP_TOOL = `When you finish a step of the plan, call complete_step with its id before you start the next one. Work through the steps in order. When every step is done, reply with one plain sentence that tells the member what you built or changed, and stop.`;

function planBlock(steps: PlanStep[]): string {
  return `The plan:\n${steps.map((s) => `${s.id}: ${s.title}`).join("\n")}`;
}

/** The system prompt of the build loop for a new app. */
export function buildSystemPrompt(steps: PlanStep[]): string {
  return [
    "You build a small web app for a member of a community of student makers.",
    WORKSPACE,
    "Build the app in the current directory: create package.json, index.html and the source files there, install what you need, and run `npm run build` yourself to check that it works before you finish.",
    RULES,
    planBlock(steps),
    STEP_TOOL,
  ].join("\n\n");
}

/** The system prompt of the build loop for a change to an existing app, whose source is already in the directory. */
export function editSystemPrompt(steps: PlanStep[]): string {
  return [
    "You change a small web app that a member already built. Its source is in the current directory and its packages are installed.",
    WORKSPACE,
    "Make the requested change only. Do not restyle, rename or restructure anything the request does not touch, and keep the app's existing look and conventions. Run `npm run build` yourself to check that it still builds before you finish.",
    RULES,
    planBlock(steps),
    STEP_TOOL,
  ].join("\n\n");
}

export function buildUserPrompt(mode: "build" | "edit", request: string): string {
  return mode === "build" ? `Build this app:\n\n${request}` : `Make this change:\n\n${request}`;
}

/** Sent to the same session when `npm run build` failed. */
export function buildFailedPrompt(output: string, attempt: number): string {
  return `\`npm run build\` failed (fix attempt ${attempt} of 2). Here is the end of its output:\n\n${output}\n\nFix the cause, run the build again to check, and reply with one sentence when it passes.`;
}

/** The rescue model starts fresh, so it is told the situation in full. */
export function rescuePrompt(input: { mode: "build" | "edit"; request: string; steps: PlanStep[]; doneSteps: string[]; reason: string; recent: string[]; buildOutput?: string }): string {
  return [
    `You are taking over a ${input.mode === "build" ? "build" : "change"} that got stuck. The member asked for:`,
    input.request,
    planBlock(input.steps),
    `Steps already marked done: ${input.doneSteps.length ? input.doneSteps.join(", ") : "none"}.`,
    `What went wrong: ${input.reason}`,
    input.recent.length ? `The last calls before it stopped:\n${input.recent.map((c) => `- ${c}`).join("\n")}` : "",
    input.buildOutput ? `The last build output:\n${input.buildOutput}` : "",
    "Look at the files in the directory first, decide what is actually wrong, and take a different approach from the one that got stuck. Finish the plan, run `npm run build` to check, and reply with one plain sentence about the result.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function rescueSystemPrompt(steps: PlanStep[], mode: "build" | "edit"): string {
  return `${mode === "build" ? buildSystemPrompt(steps) : editSystemPrompt(steps)}\n\nA first attempt got stuck and you are the second. You get one try, so be careful and direct.`;
}
