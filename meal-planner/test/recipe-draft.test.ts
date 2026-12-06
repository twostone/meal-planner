import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDraft, DraftError, normalizeForCompare } from "../src/recipe-draft.ts";

const SOURCE = `Hähnchen-Reis 🍗
Für 4 Personen

Zutaten:
• 400 g Hähnchenbrust
• 1-2 Zehen Knoblauch
• 1 Zwiebel
• Salz & Pfeffer

Außerdem:
2 EL Olivenöl
1 Bund Petersilie

1️⃣ Zwiebel schneiden
2️⃣ Alles anbraten #food`;

const ing = (over: object = {}) => ({ section: null, amount: 400, amount_max: null, unit: "g", name: "Hähnchenbrust", note: null, raw: "400 g Hähnchenbrust", ...over });
const raw = (over: object = {}) => ({
  servings: 4,
  servings_quote: "Für 4 Personen",
  ingredients: JSON.stringify([ing()]),
  instructions: "Zwiebel schneiden\nAlles anbraten",
  ...over,
});

test("a faithful answer is fully verified; bullets and spacing in the source do not matter", () => {
  const d = buildDraft(
    raw({
      ingredients: JSON.stringify([
        ing({ raw: "• 400 g Hähnchenbrust" }),
        ing({ amount: 1, amount_max: 2, unit: "Zehe", name: "Knoblauch", raw: "1-2 Zehen Knoblauch" }),
        ing({ section: "Außerdem:", section_raw: "Außerdem:", amount: 2, unit: "EL", name: "Olivenöl", raw: "2 EL Olivenöl" }),
      ]),
    }),
    SOURCE,
  );
  assert.deepEqual(d.ingredients.map((i) => i.verified), [true, true, true]);
  assert.equal(d.ingredients[2]!.section, "Außerdem", "colon at the end of a section is removed");
  assert.equal(d.servings, 4);
});

test("invented servings are dropped: no quote, a quote that is not in the text, or no ingredients", () => {
  assert.equal(buildDraft(raw({ servings_quote: "" }), SOURCE).servings, null);
  assert.equal(buildDraft(raw({ servings_quote: "Für 6 Personen" }), SOURCE).servings, null);
  assert.equal(buildDraft(raw({ ingredients: "[]" }), SOURCE).servings, null);
  assert.equal(buildDraft(raw({ servings: 0 }), SOURCE).servings, null);
  assert.equal(buildDraft(raw({ servings: 2.5 }), SOURCE).servings, null);
  assert.equal(buildDraft(raw({ servings: 99 }), SOURCE).servings, null);
});

test("a distorted line or section is marked unverified, the rest stays verified", () => {
  const d = buildDraft(
    raw({ ingredients: JSON.stringify([ing(), ing({ section: "Außerdem", section_raw: "Auflerdin", name: "Olivenöl", raw: "2 EL Olivenöl" }), ing({ raw: "300 g Hähnchenbrust" })]) }),
    SOURCE,
  );
  assert.deepEqual(d.ingredients.map((i) => i.verified), [true, false, false]);
});

test("a translated section is checked by its original heading; without one it is unverified", () => {
  const source = "For the sauce 🍅:\n2 tbsp olive oil 🫒";
  const line = { amount: 2, unit: "tbsp", name: "Olivenöl", raw: "2 tbsp olive oil" };
  const d = buildDraft(
    raw({ servings_quote: "", ingredients: JSON.stringify([ing({ ...line, section: "Für die Soße", section_raw: "For the sauce" }), ing({ ...line, section: "Für die Soße" })]) }),
    source,
  );
  assert.equal(d.ingredients[0]!.section, "Für die Soße", "the German heading is shown");
  assert.deepEqual(d.ingredients.map((i) => i.verified), [true, false]);
});

test("units: only the fixed list (case-insensitive); anything else goes into the note", () => {
  const d = buildDraft(
    raw({ ingredients: JSON.stringify([ing({ unit: "el" }), ing({ unit: "Stück", note: "groß" }), ing({ unit: "Messerspitze", note: null }), ing({ unit: "" })]) }),
    SOURCE,
  );
  assert.deepEqual(d.ingredients.map((i) => [i.unit, i.note]), [["EL", null], [null, "Stück, groß"], [null, "Messerspitze"], [null, null]]);
});

test("amounts: invalid or inconsistent values become null", () => {
  const d = buildDraft(
    raw({ ingredients: JSON.stringify([ing({ amount: "viel" }), ing({ amount: -3 }), ing({ amount: 3, amount_max: 2 }), ing({ amount: null, amount_max: 2 }), ing({ amount: 1, amount_max: 2 })]) }),
    SOURCE,
  );
  assert.deepEqual(d.ingredients.map((i) => [i.amount, i.amount_max]), [[null, null], [null, null], [3, null], [null, null], [1, 2]]);
});

test("entries without a name are dropped, text is limited, at most 60 ingredients", () => {
  const d = buildDraft(raw({ ingredients: JSON.stringify([ing({ name: " " }), "x", null, ing({ name: "n".repeat(200), raw: "r".repeat(500) })]) }), SOURCE);
  assert.equal(d.ingredients.length, 1);
  assert.equal(d.ingredients[0]!.name.length, 80);
  assert.equal(d.ingredients[0]!.raw.length, 200);
  assert.equal(buildDraft(raw({ ingredients: JSON.stringify(Array.from({ length: 80 }, () => ing())) }), SOURCE).ingredients.length, 60);
});

test("steps: numbering, keycap emojis and empty lines are removed", () => {
  const d = buildDraft(raw({ instructions: "1. Zwiebel schneiden\n\n2️⃣ Alles anbraten\n- Servieren\n  \n3) Essen" }), SOURCE);
  assert.equal(d.instructions, "Zwiebel schneiden\nAlles anbraten\nServieren\nEssen");
  // section headings: "## " kept, colon dropped, empty heading dropped, a step number after it still stripped
  const h = buildDraft(raw({ instructions: "##Für den Teig:\n1. Kneten\n##   \n## Glasur\n2) Glasieren" }), SOURCE);
  assert.equal(h.instructions, "## Für den Teig\nKneten\n## Glasur\nGlasieren");
  assert.equal(buildDraft(raw({ instructions: "" }), SOURCE).instructions, null);
  assert.equal(buildDraft(raw({ instructions: undefined }), SOURCE).instructions, null);
});

test("ingredients as a code-fenced string or a real array work; garbage throws DraftError", () => {
  assert.equal(buildDraft(raw({ ingredients: "```json\n" + JSON.stringify([ing()]) + "\n```" }), SOURCE).ingredients.length, 1);
  assert.equal(buildDraft(raw({ ingredients: [ing()] }), SOURCE).ingredients.length, 1);
  assert.equal(buildDraft(raw({ ingredients: "" }), SOURCE).ingredients.length, 0);
  for (const bad of ["not json", '{"a":1}', 5, undefined]) assert.throws(() => buildDraft(raw({ ingredients: bad }), SOURCE), DraftError, String(bad));
});

test("normalizeForCompare keeps letters and case", () => {
  assert.equal(normalizeForCompare("• 2  EL\tÖl:"), "2ELÖl");
  assert.notEqual(normalizeForCompare("Außerdem"), normalizeForCompare("Auflerdin"));
});

test("English units are converted, the preparation is kept apart, other units still go into the note", () => {
  const d = buildDraft(
    raw({
      ingredients: JSON.stringify([
        ing({ amount: 2, unit: "cups", name: "Mehl", raw: "2 cups Mehl" }),
        ing({ amount: 1, unit: "cup", name: "Milch", prep: "warm", raw: "1 cup Milch" }),
        ing({ amount: 1, unit: "Tbsp", name: "Olivenöl", raw: "1 Tbsp Olivenöl" }),
        ing({ amount: 2, unit: null, name: "Zwiebel", note: "rot", prep: "  gewürfelt ", raw: "2 rote Zwiebeln, gewürfelt" }),
        ing({ amount: 1, unit: "Glas", name: "Oliven", raw: "1 Glas Oliven" }),
        ing({ name: "Ei", unit: null, amount: 1, prep: "x".repeat(300), raw: "1 Ei" }),
      ]),
    }),
    SOURCE,
  );
  const view = d.ingredients.map((i) => [i.amount, i.unit, i.name, i.note, i.prep]);
  assert.deepEqual(view.slice(0, 5), [
    [240, "g", "Mehl", null, null],
    [235, "ml", "Milch", null, "warm"],
    [1, "EL", "Olivenöl", null, null],
    [2, null, "Zwiebel", "rot", "gewürfelt"],
    [1, null, "Oliven", "Glas", null],
  ]);
  assert.equal(d.ingredients[5]!.prep!.length, 200);
  assert.equal(d.ingredients[0]!.raw, "2 cups Mehl", "the original line stays");
});

test("plural: taken when it differs from the name, otherwise none", () => {
  const d = buildDraft(
    raw({
      ingredients: JSON.stringify([
        ing({ amount: 1, unit: null, name: "Zwiebel", plural: "Zwiebeln", raw: "1 Zwiebel" }),
        ing({ name: "Mehl", plural: "mehl", raw: "400 g Hähnchenbrust" }),
        ing({ name: "Salz", plural: 3, raw: "Salz & Pfeffer" }),
      ]),
    }),
    SOURCE,
  );
  assert.deepEqual(d.ingredients.map((i) => [i.name, i.plural]), [["Zwiebel", "Zwiebeln"], ["Mehl", null], ["Salz", null]]);
});

// The prompt asks for one ingredient per name: "Salz & Pfeffer" comes back as two, both with the same original line.
test("a collective line split into single ingredients: every part keeps the original line and is verified", () => {
  const d = buildDraft(
    raw({
      ingredients: JSON.stringify([
        ing({ amount: null, unit: null, name: "Salz", raw: "Salz & Pfeffer" }),
        ing({ amount: null, unit: null, name: "Pfeffer", raw: "Salz & Pfeffer" }),
      ]),
    }),
    SOURCE,
  );
  assert.deepEqual(d.ingredients.map((i) => [i.name, i.raw, i.verified]), [
    ["Salz", "Salz & Pfeffer", true],
    ["Pfeffer", "Salz & Pfeffer", true],
  ]);
});

test("times: a quote found in the text means stated, otherwise the draft marks them as estimated", () => {
  const source = `${SOURCE}\n\nGesamtzeit: 45 Min.`;
  const stated = buildDraft(raw({ total_minutes: 45, total_quote: "Gesamtzeit: 45 Min.", work_minutes: 20, work_quote: "" }), source);
  assert.deepEqual(
    [stated.total_minutes, stated.total_estimated, stated.work_minutes, stated.work_estimated],
    [45, false, 20, true],
  );
  // A quote that is not in the text does not make a time stated.
  assert.equal(buildDraft(raw({ total_minutes: 30, total_quote: "30 Minuten" }), SOURCE).total_estimated, true);
  // No time: nothing to mark.
  const none = buildDraft(raw(), SOURCE);
  assert.deepEqual([none.work_minutes, none.work_estimated, none.total_minutes, none.total_estimated], [null, false, null, false]);
});

test("times: out of range or not a number is dropped, fractions rounded, work above total drops the work time", () => {
  const d = (over: object) => buildDraft(raw(over), SOURCE);
  assert.equal(d({ total_minutes: 0 }).total_minutes, null);
  assert.equal(d({ total_minutes: 7 * 24 * 60 + 1 }).total_minutes, null);
  assert.equal(d({ total_minutes: "45" }).total_minutes, null);
  assert.equal(d({ total_minutes: 44.6 }).total_minutes, 45);
  const over = d({ work_minutes: 60, total_minutes: 30 });
  assert.deepEqual([over.work_minutes, over.work_estimated, over.total_minutes], [null, false, 30]);
});
