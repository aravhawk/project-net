/**
 * Syntax highlighting for the diff view. Client only and loaded on demand (`import()` from the component), so none of
 * it is in the page's bundle until a diff has code to show. Uses shiki's fine-grained core with the JavaScript regex
 * engine (no WebAssembly) and six grammars, one light and one dark theme.
 */
import type { HighlighterCore } from "shiki/core";
import type { DiffLanguage } from "./diff";

export type HighlightedToken = { text: string; light?: string; dark?: string };

let loading: Promise<HighlighterCore> | null = null;

function loadHighlighter(): Promise<HighlighterCore> {
  loading ??= (async () => {
    const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, ts, tsx, js, json, css, html, light, dark] = await Promise.all([
      import("shiki/core"),
      import("shiki/engine/javascript"),
      import("shiki/langs/typescript.mjs"),
      import("shiki/langs/tsx.mjs"),
      import("shiki/langs/javascript.mjs"),
      import("shiki/langs/json.mjs"),
      import("shiki/langs/css.mjs"),
      import("shiki/langs/html.mjs"),
      import("shiki/themes/github-light.mjs"),
      import("shiki/themes/github-dark.mjs"),
    ]);
    return createHighlighterCore({
      themes: [light.default, dark.default],
      langs: [ts.default, tsx.default, js.default, json.default, css.default, html.default],
      engine: createJavaScriptRegexEngine(),
    });
  })();
  loading.catch(() => {
    loading = null;
  });
  return loading;
}

const LANG_ID: Record<DiffLanguage, string> = { ts: "typescript", tsx: "tsx", js: "javascript", json: "json", css: "css", html: "html" };

/** Tokens per line, each with its light and dark theme color. Rejects when the grammars cannot load. */
export async function highlightLines(code: string, lang: DiffLanguage): Promise<HighlightedToken[][]> {
  const highlighter = await loadHighlighter();
  const lines = highlighter.codeToTokensWithThemes(code, { lang: LANG_ID[lang], themes: { light: "github-light", dark: "github-dark" } });
  return lines.map((line) => line.map((token) => ({ text: token.content, light: token.variants.light?.color, dark: token.variants.dark?.color })));
}
