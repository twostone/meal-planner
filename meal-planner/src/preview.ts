import { MAX_IMAGE_BYTES, type ImageStore } from "./images.ts";
import { FetchError, type FetchFailure } from "./net-guard.ts";
import { logger } from "./log.ts";
import { fetchLimited, type Fetched } from "./safe-fetch.ts";
import { clip } from "./text.ts";
import { PREFIX, suggestTitles } from "./title-suggest.ts";

export type Parsed = { title: string | null; imageUrl: string | null };
// The recipe text found on the page, unchanged (see extractSource). truncated: the caption may be cut off.
export type Source = { text: string; truncated: boolean };
export const MAX_SOURCE_CHARS = 10_000;
// titleSuggestions: best first, the page's own title always among them (empty when there is no title).
export type PreviewResult = {
  title: string | null;
  image: string | null;
  titleSuggestions: string[];
  sourceText: string | null;
  sourceTruncated: boolean;
  reason: FetchFailure | "no_metadata" | null;
};

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", szlig: "ß",
  hellip: "…", ndash: "–", mdash: "—", laquo: "«", raquo: "»",
  eacute: "é", egrave: "è", agrave: "à", ccedil: "ç",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e: string) => {
    if (e.startsWith("#")) {
      const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      // Not the surrogate range: "&#xD83D;" would become half a character (see text.ts). It stays as text.
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : m;
    }
    return NAMED[e] ?? m;
  });
}

// Titles that mean "we were sent to a login or bot-check page", not a dish name.
const GENERIC_TITLE = /^(instagram|log ?in|login\s*[•·|-]\s*instagram|anmelden|just a moment\.{0,3}|access denied|403 forbidden|attention required.*)$/i;

function cleanTitle(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = decodeEntities(s).replace(/\s+/g, " ").trim();
  return t && !GENERIC_TITLE.test(t) ? clip(t, 200) : null;
}

const META_TAG = /<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function attrs(tag: string): Record<string, string> {
  const inner = tag.replace(/^<\w+/, "").replace(/\/?>$/, "");
  const out: Record<string, string> = {};
  for (const m of inner.matchAll(ATTR)) {
    const key = m[1]!.toLowerCase();
    if (!(key in out)) out[key] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return out;
}

function jsonLd(html: string): unknown[] {
  const out: unknown[] = [];
  const re = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  for (const m of html.matchAll(re)) {
    try {
      out.push(JSON.parse(m[1]!));
    } catch {
      // malformed block, ignore
    }
  }
  return out;
}

function findRecipe(node: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 6) return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const r = findRecipe(n, depth + 1);
      if (r) return r;
    }
    return null;
  }
  if (node && typeof node === "object") {
    const o = node as Record<string, unknown>;
    const types = Array.isArray(o["@type"]) ? o["@type"] : [o["@type"]];
    if (types.includes("Recipe")) return o;
    for (const key of ["@graph", "mainEntity", "mainEntityOfPage"]) {
      const r = findRecipe(o[key], depth + 1);
      if (r) return r;
    }
  }
  return null;
}

function firstImage(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(firstImage).find((x) => x !== null) ?? null;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return firstImage(o.url ?? o.contentUrl);
  }
  return null;
}

function stripSiteName(title: string, site: string | undefined): string {
  if (!site?.trim()) return title;
  const s = decodeEntities(site).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripped = decodeEntities(title)
    .replace(new RegExp(`\\s*[|–—·•:-]\\s*${s}\\s*$`, "i"), "")
    .replace(new RegExp(`^\\s*${s}\\s*[|–—·•:-]\\s*`, "i"), "")
    .trim();
  return stripped || title;
}

function resolveImage(raw: string | null | undefined, base: URL): string | null {
  if (!raw) return null;
  try {
    const u = new URL(decodeEntities(raw).trim(), base);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

const oneLine = (s: string) => decodeEntities(s).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

// recipeInstructions is a string, a list of steps, or a list of sections that hold steps.
function recipeSteps(v: unknown, depth = 0): string[] {
  if (depth > 4 || v == null) return [];
  if (typeof v === "string") return v.split(/\r?\n|<br\s*\/?>|<\/p>|<\/li>/i).map(oneLine).filter(Boolean);
  if (Array.isArray(v)) return v.flatMap((x) => recipeSteps(x, depth + 1));
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (o.itemListElement !== undefined) {
      const head = typeof o.name === "string" ? oneLine(o.name) : "";
      return [...(head ? [`${head}:`] : []), ...recipeSteps(o.itemListElement, depth + 1)];
    }
    return recipeSteps(o.text ?? o.name, depth + 1);
  }
  return [];
}

// schema.org has no ingredient groups, so WP Recipe Maker keeps its headings ("Für den Teig:") in the HTML only.
// Returns one entry per group in page order: its heading (null if none) and how many ingredients it holds.
// shortcut: WP Recipe Maker markup only, add other recipe plugins when a page needs them.
const WPRM_INGREDIENTS =
  /class="wprm-recipe-ingredient-group"|class="[^"]*\bwprm-recipe-ingredient-group-name\b[^"]*"[^>]*>([^<]*)<|<li\b[^>]*\bclass="wprm-recipe-ingredient["\s]/g;
function ingredientGroups(html: string): { name: string | null; count: number }[] {
  const groups: { name: string | null; count: number }[] = [];
  for (const m of html.matchAll(WPRM_INGREDIENTS)) {
    if (m[0].startsWith("<li")) {
      if (groups.length === 0) groups.push({ name: null, count: 0 });
      groups.at(-1)!.count++;
    } else if (m[1] === undefined) groups.push({ name: null, count: 0 });
    else if (groups.length > 0) groups.at(-1)!.name = oneLine(m[1]) || null;
  }
  return groups;
}

// The headings go in front of their lines, but only when the groups hold exactly the JSON-LD lines; on any doubt
// (a second recipe on the page, other markup) the list stays flat.
function withGroupHeadings(ingredients: string[], groups: { name: string | null; count: number }[]): string[] {
  if (!groups.some((g) => g.name) || groups.reduce((n, g) => n + g.count, 0) !== ingredients.length) return ingredients;
  let i = 0;
  return groups.flatMap((g) => [...(g.name ? [g.name] : []), ...ingredients.slice(i, (i += g.count))]);
}

// schema.org times as ISO 8601 durations ("PT1H30M", "P1DT2H"). Hand-written: Temporal.Duration is not in Node 24
// without a flag, and a library for one regex is not worth it. Weeks, years and months do not occur in recipes.
const ISO_DURATION = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i;
export function durationMinutes(v: unknown): number | null {
  const m = typeof v === "string" ? ISO_DURATION.exec(v.trim()) : null;
  if (!m) return null;
  const [days, hours, minutes, seconds] = m.slice(1).map((x) => Number(x ?? 0));
  const total = Math.round(days! * 24 * 60 + hours! * 60 + minutes! + seconds! / 60);
  return total > 0 ? total : null;
}

export function formatMinutes(total: number): string {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return [hours ? `${hours} Std.` : "", minutes ? `${minutes} Min.` : ""].filter(Boolean).join(" ");
}

// The times of the page as one line of the source text, so the model finds them there and quotes them (ha-ai.ts).
// The labels are schema.org's: what counts as work time is the model's call, not ours.
const TIME_LABELS = [
  ["prepTime", "Vorbereitungszeit"],
  ["cookTime", "Koch-/Backzeit"],
  ["totalTime", "Gesamtzeit"],
] as const;
function recipeTimes(recipe: Record<string, unknown>): string {
  return TIME_LABELS.flatMap(([key, label]) => {
    const minutes = durationMinutes(recipe[key]);
    return minutes ? [`${label}: ${formatMinutes(minutes)}`] : [];
  }).join(" · ");
}

// The recipe as plain text, so it survives the page: ingredient lines, a blank line, the steps, a blank line, the times.
// Sources: a schema.org recipe, else an Instagram caption (og:title is `<Name> auf Instagram: "<caption>"`,
// the closing quote is missing when Instagram cut the caption). No LLM, nothing is interpreted.
function extractSource(recipe: Record<string, unknown> | null, ogTitle: string | undefined, html: string): Source | null {
  let text = "";
  let truncated = false;
  if (recipe) {
    const raw = recipe.recipeIngredient ?? recipe.recipeIngredients;
    const ingredients = (Array.isArray(raw) ? raw : []).filter((x): x is string => typeof x === "string").map(oneLine).filter(Boolean);
    const steps = recipeSteps(recipe.recipeInstructions);
    text = [withGroupHeadings(ingredients, ingredientGroups(html)).join("\n"), steps.join("\n")].filter(Boolean).join("\n\n");
    if (text) text = [text, recipeTimes(recipe)].filter(Boolean).join("\n\n");
  }
  if (!text && ogTitle) {
    const decoded = decodeEntities(ogTitle).replace(/\r\n?/g, "\n");
    const prefix = PREFIX.exec(decoded)?.[0];
    const rest = prefix ? decoded.slice(prefix.length) : "";
    if (rest.startsWith('"')) {
      truncated = !rest.endsWith('"') || rest.length === 1;
      text = (truncated ? rest.slice(1) : rest.slice(1, -1)).replace(/[ \t]+\n/g, "\n").trim();
      if (!/\p{L}/u.test(text.replace(/#\S+/g, ""))) text = ""; // hashtags only
    }
  }
  if (!text) return null;
  if (text.length > MAX_SOURCE_CHARS) return { text: clip(text, MAX_SOURCE_CHARS), truncated: true };
  return { text, truncated };
}

// The page's own title stays a candidate, whatever else is derived from it.
function withOriginal(candidates: string[], original: string): string[] {
  return candidates.some((c) => c.toLowerCase() === original.toLowerCase()) ? candidates : [...candidates, original];
}

// Title: the schema.org recipe name is the cleanest source (no "| Site" suffix), then og:title, then <title>.
// Only the fallback can be a long social-media caption; for that one, the best shorter candidate is derived as well
// (one only: the sheet shows two heuristic suggestions, the page's own title and this one, next to two from the AI).
// Image: og:image first (usually a landscape photo), then the recipe image.
function analyze(html: string, base: URL): Parsed & { titleSuggestions: string[]; source: Source | null } {
  const meta = new Map<string, string>();
  for (const m of html.matchAll(META_TAG)) {
    const a = attrs(m[0]);
    const key = (a.property ?? a.name ?? "").toLowerCase();
    if (key && a.content !== undefined && !meta.has(key)) meta.set(key, a.content);
  }
  const recipe = findRecipe(jsonLd(html));
  const recipeName = typeof recipe?.name === "string" ? recipe.name : null;
  const pageTitle = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const site = meta.get("og:site_name");
  const fallback = meta.get("og:title") ?? meta.get("twitter:title") ?? pageTitle ?? null;

  const recipeTitle = cleanTitle(recipeName);
  const title = recipeTitle ?? cleanTitle(fallback === null ? null : stripSiteName(fallback, site));
  const titleSuggestions = !title
    ? []
    : recipeTitle
      ? [recipeTitle]
      : withOriginal(suggestTitles(decodeEntities(fallback ?? "")).slice(0, 1), title);
  const imageUrl = resolveImage(
    meta.get("og:image") ??
      meta.get("og:image:secure_url") ??
      meta.get("twitter:image") ??
      meta.get("twitter:image:src") ??
      firstImage(recipe?.image),
    base,
  );
  return { title, imageUrl, titleSuggestions, source: extractSource(recipe, meta.get("og:title"), html) };
}

export function parsePreview(html: string, base: URL): Parsed {
  const { title, imageUrl } = analyze(html, base);
  return { title, imageUrl };
}

function decodeBody(page: Fetched): string {
  const head = page.body.toString("latin1", 0, 2048);
  const label = (page.charset ?? /<meta[^>]+charset=["']?\s*([\w-]+)/i.exec(head)?.[1] ?? "utf-8").trim();
  try {
    return new TextDecoder(label).decode(page.body);
  } catch {
    return new TextDecoder("utf-8").decode(page.body);
  }
}

const HTML_ACCEPT = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5";
const IMAGE_ACCEPT = "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.8";
export const MAX_PAGE_BYTES = 1_500_000;

type Deps = { images: ImageStore; fetcher?: typeof fetchLimited };

const log = logger("preview");

// Never throws: a preview is a convenience, so every failure becomes { title: null, image: null, titleSuggestions: [], reason }.
export function createPreviewService({ images, fetcher = fetchLimited }: Deps) {
  return async function preview(rawUrl: string): Promise<PreviewResult> {
    const host = (() => {
      try {
        return new URL(rawUrl).hostname;
      } catch {
        return "?";
      }
    })();
    const t0 = performance.now();
    const result = await run(rawUrl);
    // Host only: full links can carry tokens.
    log.info("fetched", {
      host,
      title: !!result.title,
      image: !!result.image,
      source: !!result.sourceText,
      reason: result.reason,
      ms: Math.round(performance.now() - t0),
    });
    return result;
  };

  async function run(rawUrl: string): Promise<PreviewResult> {
    let page: Fetched;
    try {
      page = await fetcher(rawUrl, { maxBytes: MAX_PAGE_BYTES, accept: HTML_ACCEPT });
    } catch (e) {
      return { title: null, image: null, titleSuggestions: [], sourceText: null, sourceTruncated: false, reason: e instanceof FetchError ? e.reason : "network" };
    }
    if (!/html|xml/.test(page.contentType)) return { title: null, image: null, titleSuggestions: [], sourceText: null, sourceTruncated: false, reason: "type" };

    const parsed = analyze(decodeBody(page), page.url);
    let image: string | null = null;
    if (parsed.imageUrl) {
      try {
        const img = await fetcher(parsed.imageUrl, { maxBytes: MAX_IMAGE_BYTES, accept: IMAGE_ACCEPT });
        image = await images.save(img.body);
      } catch {
        // title alone is still useful
      }
    }
    return {
      title: parsed.title,
      image,
      titleSuggestions: parsed.titleSuggestions,
      sourceText: parsed.source?.text ?? null,
      sourceTruncated: parsed.source?.truncated ?? false,
      reason: parsed.title || image || parsed.source ? null : "no_metadata",
    };
  }
}

export type PreviewService = ReturnType<typeof createPreviewService>;
