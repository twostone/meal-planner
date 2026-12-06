import { MAX_RECIPE_MINUTES, STEP_HEADING, UNITS } from "./repo.ts";
import { clip } from "./text.ts";
import { convert, foreignUnit } from "./units.ts";

// What the LLM returns (ha-ai.ts) is untrusted input: this module turns it into a draft the user reviews,
// never into stored data. Nothing here talks to the network.

export type DraftIngredient = {
  section: string | null;
  amount: number | null;
  amount_max: number | null;
  unit: string | null;
  name: string;
  plural: string | null;
  note: string | null;
  prep: string | null;
  raw: string;
  // raw and the original section heading are found word for word in the source text. false = the model changed or
  // made up the line.
  verified: boolean;
};
// A time without a quote found in the source text is the model's estimate (`*_estimated`); the user sees that before saving.
export type RecipeDraft = {
  servings: number | null;
  work_minutes: number | null;
  work_estimated: boolean;
  total_minutes: number | null;
  total_estimated: boolean;
  instructions: string | null;
  ingredients: DraftIngredient[];
};
// The fields of the ai_task structure (see ha-ai.ts). `ingredients` is a JSON array as text.
export type RawDraft = {
  servings?: unknown;
  servings_quote?: unknown;
  work_minutes?: unknown;
  work_quote?: unknown;
  total_minutes?: unknown;
  total_quote?: unknown;
  ingredients?: unknown;
  instructions?: unknown;
};

export class DraftError extends Error {}

export const MAX_INGREDIENTS = 60;
const MAX_INSTRUCTIONS = 10_000;

// Comparison form: no whitespace, bullets, list dashes, emojis, colons. So "• 2 Eier" matches "2 Eier",
// but a changed letter ("Auflerdin") does not match. Case stays: it is a word-for-word check.
const IGNORED = /[\s​‍️⃣•·●▪◦‣⁃*✓✔→\-–—:]|\p{Extended_Pictographic}/gu;
export const normalizeForCompare = (s: string) => s.normalize("NFC").replace(IGNORED, "");

// The plural only when it differs from the name: "Mehl"/"Mehl" means there is none.
export function pluralOf(name: string, v: unknown): string | null {
  const plural = str(v, 80);
  return plural && plural.toLocaleLowerCase("de") !== name.toLocaleLowerCase("de") ? plural : null;
}

export const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? clip(t, max) : null;
};
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100000 ? v : null);

const UNIT_BY_LOWER = new Map(UNITS.map((u) => [u.toLowerCase(), u]));

// "1. Zwiebel schneiden", "1️⃣ Zwiebel", "- Zwiebel" -> "Zwiebel schneiden"
const STEP_PREFIX = /^\s*(?:\d{1,2}\s*[.)]|\d️?⃣|[•\-–*])\s*/u;

// "##Für den Teig:" -> "## Für den Teig"; a heading without text is dropped.
const heading = (l: string) => {
  const name = l.replace(STEP_HEADING, "").replace(/:\s*$/, "").trim();
  return name ? `## ${name}` : "";
};

function cleanInstructions(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const lines = v
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .map((l) => (STEP_HEADING.test(l) ? heading(l) : l.replace(STEP_PREFIX, "").trim()))
    .filter(Boolean);
  const text = clip(lines.join("\n"), MAX_INSTRUCTIONS).trim();
  return text || null;
}

// A JSON array the model returns as text (ai_task structures are flat). `field` names it in the error.
export function parseJsonArray(v: unknown, field: string): unknown[] {
  if (Array.isArray(v)) return v;
  if (typeof v !== "string") throw new DraftError(`${field} missing`);
  // The model sometimes wraps JSON in a code fence.
  const t = v.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  if (!t) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(t);
  } catch {
    throw new DraftError(`${field} are not JSON`);
  }
  if (!Array.isArray(parsed)) throw new DraftError(`${field} are not a list`);
  return parsed;
}

// Cleans the model's answer and checks it against the source text it was given.
export function buildDraft(raw: RawDraft, source: string): RecipeDraft {
  const src = normalizeForCompare(source);
  const found = (s: string | null) => !!s && normalizeForCompare(s).length > 0 && src.includes(normalizeForCompare(s));

  const ingredients: DraftIngredient[] = [];
  for (const item of parseJsonArray(raw.ingredients, "ingredients")) {
    if (ingredients.length >= MAX_INGREDIENTS) break;
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const name = str(o.name, 80);
    if (!name) continue;
    const section = str(typeof o.section === "string" ? o.section.replace(/:\s*$/, "") : o.section, 80);
    // `section` is translated to German; the check needs the heading as it stands in the source.
    const sectionRaw = str(o.section_raw, 200);
    const rawLine = str(o.raw, 200) ?? name;
    let amount = num(o.amount);
    let amountMax = num(o.amount_max);
    if (amount === null || (amountMax !== null && amountMax < amount)) amountMax = null;
    if (amount === null) amountMax = null;
    // Units from the fixed list; English ones (cup, oz) are converted. Any other unit goes into the note so the
    // information is not lost.
    let unit: string | null = null;
    let note = str(o.note, 200);
    const givenUnit = typeof o.unit === "string" ? o.unit.trim() : "";
    if (givenUnit) {
      unit = UNIT_BY_LOWER.get(givenUnit.toLowerCase()) ?? null;
      const foreign = unit ? null : foreignUnit(givenUnit);
      if (foreign) ({ amount, amount_max: amountMax, unit } = convert(amount, amountMax, foreign, name));
      else if (!unit) note = str([givenUnit, note].filter(Boolean).join(", "), 200);
    }
    ingredients.push({
      section,
      amount,
      amount_max: amountMax,
      unit,
      name,
      plural: pluralOf(name, o.plural),
      note,
      prep: str(o.prep, 200),
      raw: rawLine,
      verified: found(rawLine) && (section === null || found(sectionRaw)),
    });
  }

  // Portions only with a quote that is really in the text; the model otherwise invents "4".
  let servings: number | null = null;
  const quote = str(raw.servings_quote, 200);
  if (ingredients.length > 0 && typeof raw.servings === "number" && Number.isInteger(raw.servings) && raw.servings >= 1 && raw.servings <= 50 && found(quote)) {
    servings = raw.servings;
  }

  const work = draftTime(raw.work_minutes, raw.work_quote, found);
  const total = draftTime(raw.total_minutes, raw.total_quote, found);
  // The API refuses more work than total time; the work time is the less reliable of the two.
  if (work.minutes !== null && total.minutes !== null && work.minutes > total.minutes) work.minutes = null;

  return {
    servings,
    work_minutes: work.minutes,
    work_estimated: work.minutes !== null && work.estimated,
    total_minutes: total.minutes,
    total_estimated: total.minutes !== null && total.estimated,
    instructions: cleanInstructions(raw.instructions),
    ingredients,
  };
}

// Unlike servings, a time is wanted even when the text has none: then the model estimates it, and the draft says so.
function draftTime(value: unknown, quote: unknown, found: (s: string | null) => boolean): { minutes: number | null; estimated: boolean } {
  const ok = typeof value === "number" && Number.isFinite(value) && value >= 1 && value <= MAX_RECIPE_MINUTES;
  return { minutes: ok ? Math.round(value) : null, estimated: !found(str(quote, 200)) };
}
