import "server-only";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkRehype from "remark-rehype";
import rehypeSanitize, { defaultSchema, type Options as SanitizeOptions } from "rehype-sanitize";
import rehypeKatex from "rehype-katex";
import rehypeStringify from "rehype-stringify";
import rehypeShikiFromHighlighter from "@shikijs/rehype/core";
import { createHighlighter } from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { UserError } from "@/lib/errors";

export const MAX_MARKDOWN_CHARS = 20_000;
const MAX_MENTIONS = 25;

/** Minimal hast shape; enough for the small plugins below without pulling in extra type packages. */
type HNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HNode[];
};
type VFileLike = { data: Record<string, unknown> };

// ------------------------------------------------------------ sanitize schema
/** GitHub-style schema, extended to keep code language classes and KaTeX hooks, minus remote-loading elements. */
const sanitizeSchema: SanitizeOptions = {
  ...defaultSchema,
  tagNames: (defaultSchema.tagNames ?? []).filter((t) => t !== "picture" && t !== "source"),
  attributes: {
    ...defaultSchema.attributes,
    code: [["className", /^language-./, "math-inline", "math-display"]],
  },
};

// ------------------------------------------------------------ plugins (run after sanitize)
function walk(node: HNode, visit: (n: HNode, parent: HNode | null, index: number) => number | void, parent: HNode | null = null, index = 0) {
  const next = visit(node, parent, index);
  if (next === -1) return;
  if (!node.children) return;
  for (let i = 0; i < node.children.length; i++) {
    const before = node.children.length;
    walk(node.children[i], visit, node, i);
    // A visitor may replace one child with several, or remove it; keep the cursor consistent.
    i += node.children.length - before;
  }
}

const IMAGE_SRC = /^\/media\/[\w-]+(\?v=\w+)?$/;

/** Only images served from our own /media/ route survive. Everything else is removed. */
function rehypeLocalImages() {
  return (tree: HNode) => {
    walk(tree, (node, parent, index) => {
      if (node.type !== "element" || node.tagName !== "img" || !parent?.children) return;
      const src = typeof node.properties?.src === "string" ? node.properties.src : "";
      if (!IMAGE_SRC.test(src)) {
        parent.children.splice(index, 1);
        return -1;
      }
      node.properties = { ...node.properties, loading: "lazy", decoding: "async" };
    });
  };
}

function isExternal(href: string) {
  return /^(https?:)?\/\//i.test(href);
}

/** External links open in a new tab and never pass reputation or the opener. */
function rehypeExternalLinks() {
  return (tree: HNode) => {
    walk(tree, (node) => {
      if (node.type !== "element" || node.tagName !== "a") return;
      const href = typeof node.properties?.href === "string" ? node.properties.href : "";
      if (!isExternal(href)) return;
      node.properties = { ...node.properties, rel: ["nofollow", "noopener", "noreferrer", "ugc"], target: "_blank" };
    });
  };
}

const MENTION = /(^|[^a-zA-Z0-9_/@.])@([a-zA-Z0-9_]{3,24})(?![a-zA-Z0-9_])/g;

/** Turn @handle in prose into profile links and record them. Skips code, pre, and existing links. */
function rehypeMentions() {
  return (tree: HNode, file: VFileLike) => {
    const found = new Set<string>();
    const visit = (node: HNode) => {
      if (!node.children) return;
      if (node.type === "element" && (node.tagName === "code" || node.tagName === "pre" || node.tagName === "a")) return;
      const out: HNode[] = [];
      let changed = false;
      for (const child of node.children) {
        if (child.type !== "text" || !child.value || !child.value.includes("@")) {
          visit(child);
          out.push(child);
          continue;
        }
        const text = child.value;
        const pieces: HNode[] = [];
        let last = 0;
        let match: RegExpExecArray | null;
        MENTION.lastIndex = 0;
        while ((match = MENTION.exec(text))) {
          const handle = match[2].toLowerCase();
          const start = match.index + match[1].length;
          if (start > last) pieces.push({ type: "text", value: text.slice(last, start) });
          pieces.push({
            type: "element",
            tagName: "a",
            properties: { className: ["mention"], href: `/u/${handle}` },
            children: [{ type: "text", value: `@${match[2]}` }],
          });
          found.add(handle);
          last = start + 1 + match[2].length;
        }
        if (pieces.length === 0) {
          out.push(child);
          continue;
        }
        if (last < text.length) pieces.push({ type: "text", value: text.slice(last) });
        out.push(...pieces);
        changed = true;
      }
      if (changed) node.children = out;
    };
    visit(tree);
    file.data.mentions = [...found].slice(0, MAX_MENTIONS);
  };
}

// ------------------------------------------------------------ cached highlighter + processor
type Highlighter = Awaited<ReturnType<typeof createHighlighter>>;
let highlighterPromise: Promise<Highlighter> | null = null;

function getHighlighter() {
  highlighterPromise ??= createHighlighter({
    themes: ["github-light", "github-dark"],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  }).catch((err) => {
    highlighterPromise = null;
    throw err;
  });
  return highlighterPromise;
}

async function buildProcessor() {
  const highlighter = await getHighlighter();
  return unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMath)
    // Raw HTML in markdown is dropped here (allowDangerousHtml stays off); sanitize is defense in depth.
    .use(remarkRehype)
    .use(rehypeSanitize, sanitizeSchema)
    .use(rehypeLocalImages)
    .use(rehypeExternalLinks)
    .use(rehypeMentions)
    // KaTeX runs before shiki so `language-math` blocks are typeset, not highlighted as code.
    .use(rehypeKatex, { strict: "ignore", maxExpand: 200, errorColor: "var(--destructive)" })
    .use(rehypeShikiFromHighlighter, highlighter, {
      themes: { light: "github-light", dark: "github-dark" },
      defaultColor: "light",
      defaultLanguage: "text",
      fallbackLanguage: "text",
      lazy: true,
      onError: () => {},
    })
    .use(rehypeStringify)
    .freeze();
}

let processorPromise: ReturnType<typeof buildProcessor> | null = null;
function getProcessor() {
  processorPromise ??= buildProcessor().catch((err) => {
    processorPromise = null;
    throw err;
  });
  return processorPromise;
}

export type RenderedMarkdown = { html: string; mentions: string[] };

/**
 * Render user markdown to sanitized HTML. Mentions are lowercase handles (unverified: callers resolve them).
 * Raw HTML is never rendered. Images must be our own /media/ uploads.
 */
export async function renderMarkdown(md: string): Promise<RenderedMarkdown> {
  if (md.length > MAX_MARKDOWN_CHARS) {
    throw new UserError(`Text is too long. The limit is ${MAX_MARKDOWN_CHARS.toLocaleString("en")} characters.`, "too_long");
  }
  if (!md.trim()) return { html: "", mentions: [] };
  const processor = await getProcessor();
  const file = await processor.process(md);
  return { html: String(file), mentions: (file.data.mentions as string[] | undefined) ?? [] };
}

// ------------------------------------------------------------ bios (markdown-lite)
const BIO_TAGS = ["p", "br", "strong", "em", "del", "a", "code", "ul", "ol", "li", "blockquote"];

const bioSchema: SanitizeOptions = {
  ...defaultSchema,
  tagNames: BIO_TAGS,
  attributes: { a: ["href"], "*": [] },
  protocols: { href: ["http", "https", "mailto"] },
};

/** Bios are short and flat: headings become paragraphs, images and tables are dropped. */
function rehypeFlattenBio() {
  return (tree: HNode) => {
    walk(tree, (node, parent, index) => {
      if (node.type !== "element" || !node.tagName) return;
      if (/^h[1-6]$/.test(node.tagName)) {
        node.tagName = "p";
        return;
      }
      if (node.tagName === "img" && parent?.children) {
        parent.children.splice(index, 1);
        return -1;
      }
    });
  };
}

let bioProcessor: ReturnType<typeof buildBioProcessor> | null = null;
function buildBioProcessor() {
  return unified()
    .use(remarkParse)
    .use(remarkGfm, { singleTilde: false })
    .use(remarkRehype)
    .use(rehypeFlattenBio)
    .use(rehypeSanitize, bioSchema)
    .use(rehypeExternalLinks)
    .use(rehypeMentions)
    .use(rehypeStringify)
    .freeze();
}

const BIO_CACHE_MAX = 300;
const bioCache = new Map<string, string>();

/**
 * Render a profile bio: bold, italic, strikethrough, inline code, links (nofollow, new tab), lists, quotes and
 * @mentions. No headings, images, tables, code blocks, math or raw HTML. Output is sanitized; results are cached in
 * memory because bios are read far more often than they change.
 */
export async function renderBio(md: string | null | undefined): Promise<string> {
  const source = (md ?? "").trim();
  if (!source) return "";
  const hit = bioCache.get(source);
  if (hit !== undefined) return hit;
  bioProcessor ??= buildBioProcessor();
  const html = String(await bioProcessor.process(source.slice(0, 1000)));
  if (bioCache.size >= BIO_CACHE_MAX) bioCache.delete(bioCache.keys().next().value as string);
  bioCache.set(source, html);
  return html;
}
