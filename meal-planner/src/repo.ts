import type { DatabaseSync } from "node:sqlite";
import { transaction } from "./db.ts";
import type { Change } from "./ingredient-normalize.ts";
import { splitLines, suggestParts, type Part } from "./ingredient-split.ts";
import { nameKey } from "./shopping.ts";
import { convert } from "./units.ts";

export type Dish = {
  id: number;
  title: string;
  url: string | null;
  note: string | null;
  image: string | null; // file name in the image store
  created_at: string;
  tags: string[]; // sorted, case-insensitively unique
};
type DishRow = Omit<Dish, "tags">;
export type Plan = {
  id: number;
  start_date: string;
  end_date: string;
  title: string | null; // optional name; null = shown as its date range
  created_at: string;
};
export type Entry = {
  id: number;
  plan_id: number;
  dish_id: number;
  position: number;
  done: boolean;
  note: string | null; // only for this dish in this plan
  dish: Dish;
};

export type DishInput = {
  title: string;
  url?: string | null;
  note?: string | null;
  image?: string | null;
  tags?: string[];
  source_text?: string | null;
  source_truncated?: boolean;
};

// The recipe columns (servings, instructions) are loaded on their own, never with the catalog.
const DISH_COLS = "id, title, url, note, image, created_at";

// Upper limit of a recipe's times: a week covers overnight marinating and long fermentation; more is a typo.
export const MAX_RECIPE_MINUTES = 7 * 24 * 60;

export const UNITS = ["g", "kg", "ml", "l", "EL", "TL", "Prise", "Zehe", "Bund", "Dose", "Packung", "Becher", "Scheibe", "Handvoll"] as const;

export type Ingredient = {
  section: string | null; // heading in the recipe, e.g. "Für den Dip"
  amount: number | null; // null = "etwas", "nach Geschmack"
  amount_max: number | null; // only for ranges ("1-2 Zehen")
  unit: string | null; // one of UNITS; null = counted without unit ("1 Zwiebel") or no amount
  name: string; // base form, singular ("Zwiebel"); shopping and search group by it
  plural: string | null; // "Zwiebeln"; null = same as name or none ("Mehl")
  note: string | null; // variety, relevant for shopping ("rot", "Macadamia", "TK")
  prep: string | null; // preparation, irrelevant for shopping ("gewürfelt", "zimmerwarm")
  raw: string; // original line; built from amount/unit/name when entered by hand
};
export type RecipeInput = {
  servings: number | null;
  work_minutes?: number | null; // active work; missing = none
  total_minutes?: number | null; // including waiting (marinating, resting, baking); missing = none
  instructions: string | null; // one step per line
  ingredients: (Omit<Ingredient, "raw" | "prep" | "plural"> & { prep?: string | null; plural?: string | null; raw?: string | null })[];
};
// source_text: the recipe as found at the link, unchanged; only a fetch from the link writes it, never setRecipe.
export type Recipe = Omit<RecipeInput, "ingredients" | "work_minutes" | "total_minutes"> & {
  work_minutes: number | null;
  total_minutes: number | null;
  ingredients: Ingredient[];
  source_text: string | null;
  source_truncated: boolean; // the caption may have been cut off
};

export type CheckKind = "ingredient" | "step";
export type Checks = { ingredients: number[]; steps: number[] };
export type CookEntry = {
  entry_id: number;
  dish_id: number;
  title: string;
  url: string | null;
  note: string | null; // note of the list entry
  done: boolean;
  recipe: Recipe;
  checks: Checks;
};

// The lines of the instructions: non-empty, trimmed. A line "## Heading" starts a section and is no step.
export const instructionLines = (instructions: string | null): string[] =>
  (instructions ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
export const STEP_HEADING = /^##\s*/;
// The steps without the section headings. The frontend splits the same way, so step numbers (cook mode ticks) agree.
export const stepLines = (instructions: string | null): string[] => instructionLines(instructions).filter((l) => !STEP_HEADING.test(l));

// Plural endings the ingredient search tolerates: "zwiebeln" finds "Zwiebel", "eier" finds "Ei" (-n, -en, -e, -er, -s).
export const MAX_PLURAL_SUFFIX = 2;

// Search rule for ingredient names (both already lower case, toLocaleLowerCase("de")): the needle is part of the name,
// or the name is the start of the needle and at most MAX_PLURAL_SUFFIX letters are missing. Names are stored in the
// singular base form, people search in the plural. Plurals with umlauts ("äpfel") are left to the autocomplete.
export const matchesIngredient = (name: string, needle: string) =>
  name.includes(needle) || (name.length > 0 && needle.startsWith(name) && needle.length - name.length <= MAX_PLURAL_SUFFIX);

// shopping_list_entity: the Home Assistant to-do list the shopping list was last sent to (preselected next time).
export type SettingKey = "shopping_list_entity";

// An entry of the ingredient catalog: a name used in recipes, added by hand, or both. key = nameKey(name).
export type CatalogIngredient = {
  key: string;
  name: string; // the spelling stored in the catalog, else the first spelling in the recipes
  dishes: number; // how many dishes use it; 0 = in no recipe (added by hand or no longer used)
  pantry: boolean; // marked as always at home itself
  category: string | null; // e.g. "Gewürz"; one per ingredient
  category_pantry: boolean; // its category is always at home, so it is too (no exceptions per ingredient)
};
export type IngredientCategory = { key: string; name: string; pantry: boolean; ingredients: number };

// A dish in a share file between two installations (see POST /api/dishes/export and /import).
export type SharedDish = {
  title: string;
  url: string | null;
  note: string | null;
  tags: string[];
  source_text: string | null;
  source_truncated: boolean;
  recipe: RecipeInput | null;
};
// "new" may carry another title (the file's one is taken); "replace" updates the dish with the file's title.
export type ImportItem = { dish: SharedDish; action: "new" | "replace"; title?: string };
// needs_image: dishes with a link and no image; the import sheet fetches their pictures afterwards.
export type ImportResult = { created: number; replaced: number; needs_image: { id: number; url: string }[] };

// Query parameters that only track who shared a link; they must not make the same page look like another one.
const TRACKING_PARAMS = new Set(["igsh", "igshid", "fbclid", "gclid", "si"]);
const TRACKING_PREFIX = "utm_";

// The form two links are compared in: no fragment, no trailing slash, no tracking parameters, the rest sorted (the
// host is lower case already by URL). Other parameters count: some sites keep the recipe id in the query.
export function linkKey(url: string): string {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return url.trim();
  }
  const params = [...u.searchParams].filter(([k]) => !TRACKING_PARAMS.has(k.toLowerCase()) && !k.toLowerCase().startsWith(TRACKING_PREFIX));
  params.sort(([a, x], [b, y]) => (a === b ? x.localeCompare(y) : a.localeCompare(b)));
  const query = new URLSearchParams(params).toString();
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}${query ? `?${query}` : ""}`;
}

export class NotFoundError extends Error {}
export class ConflictError extends Error {}
// A request the data model cannot carry out as asked (answered with 400), e.g. renaming to the same name.
export class InvalidInputError extends Error {}

export type RenameInput = { name: string; plural: string | null; note: string | null; pantry: boolean };
export type RenamePreview = {
  source: { name: string; plural: string | null; pantry: boolean };
  target: { name: string; plural: string | null; pantry: boolean; dishes: number } | null; // null = plain rename
  dishes: { id: number; title: string }[];
  notes: string[]; // varieties the lines already have (they keep them)
};

export function createRepo(db: DatabaseSync) {
  const one = <T>(sql: string, ...p: any[]) => db.prepare(sql).get(...p) as T | undefined;
  const all = <T>(sql: string, ...p: any[]) => db.prepare(sql).all(...p) as T[];
  // True if another plan (not `excludeId`) shares at least one day with start..end (bounds inclusive).
  const overlapsOther = (excludeId: number | null, start: string, end: string) =>
    !!one("SELECT 1 FROM plan WHERE id IS NOT ? AND start_date <= ? AND ? <= end_date", excludeId, end, start);

  // Tags of all dishes in one query (the catalog of a household is small).
  function tagMap(): Map<number, string[]> {
    const m = new Map<number, string[]>();
    for (const r of all<{ dish_id: number; tag: string }>("SELECT dish_id, tag FROM dish_tag ORDER BY tag COLLATE NOCASE")) {
      const list = m.get(r.dish_id);
      if (list) list.push(r.tag);
      else m.set(r.dish_id, [r.tag]);
    }
    return m;
  }

  function withTags(rows: DishRow[]): Dish[] {
    const tags = tagMap();
    return rows.map((d) => ({ ...d, tags: tags.get(d.id) ?? [] }));
  }

  // Ingredient names used in recipes, grouped by nameKey (the first spelling wins): how many lines and dishes use each.
  function usedIngredientNames(): Map<string, { name: string; lines: number; dishes: Set<number> }> {
    const used = new Map<string, { name: string; lines: number; dishes: Set<number> }>();
    for (const { dish_id, name } of all<{ dish_id: number; name: string }>("SELECT dish_id, name FROM dish_ingredient ORDER BY dish_id, pos")) {
      const key = nameKey(name);
      const u = used.get(key);
      if (u) {
        u.lines++;
        u.dishes.add(dish_id);
      } else used.set(key, { name, lines: 1, dishes: new Set([dish_id]) });
    }
    return used;
  }

  type CatalogRow = { key: string; name: string; pantry: number; category: string | null };
  const CATALOG_COLS = "key, name, pantry, category";
  const catalogRows = () => new Map(all<CatalogRow>(`SELECT ${CATALOG_COLS} FROM ingredient`).map((r) => [r.key, r]));
  // Keys (nameKey) of the categories marked as always at home.
  const pantryCategories = () => new Set(all<{ key: string }>("SELECT key FROM ingredient_category WHERE pantry = 1").map((r) => r.key));

  function catalogIngredient(key: string, row: CatalogRow | undefined, dishes: number, usedName: string | undefined, pantryCats: Set<string>): CatalogIngredient {
    const category = row?.category ?? null;
    return {
      key,
      name: row?.name ?? usedName!,
      dishes,
      pantry: !!row?.pantry,
      category,
      category_pantry: category !== null && pantryCats.has(nameKey(category)),
    };
  }

  // The catalog entry of a key, or null if the name is neither used in a recipe nor in the catalog.
  function findIngredient(key: string): CatalogIngredient | null {
    const row = one<CatalogRow>(`SELECT ${CATALOG_COLS} FROM ingredient WHERE key = ?`, key);
    const used = usedIngredientNames().get(key);
    if (!row && !used) return null;
    return catalogIngredient(key, row, used?.dishes.size ?? 0, used?.name, pantryCategories());
  }

  // Categories in use, by nameKey: the first spelling (alphabetically by ingredient) and how many ingredients have it.
  function usedCategories(): Map<string, { name: string; ingredients: number }> {
    const categories = new Map<string, { name: string; ingredients: number }>();
    for (const { category } of all<{ category: string }>("SELECT category FROM ingredient WHERE category IS NOT NULL ORDER BY key")) {
      const key = nameKey(category);
      const c = categories.get(key);
      if (c) c.ingredients++;
      else categories.set(key, { name: category, ingredients: 1 });
    }
    return categories;
  }

  // A category disappears with its last ingredient, and with it its pantry mark (like dish tags).
  function pruneCategories(): void {
    const used = usedCategories();
    for (const { key } of all<{ key: string }>("SELECT key FROM ingredient_category")) {
      if (!used.has(key)) db.prepare("DELETE FROM ingredient_category WHERE key = ?").run(key);
    }
  }

  function getIngredient(key: string): CatalogIngredient {
    const found = findIngredient(key);
    if (!found) throw new NotFoundError("ingredient");
    return found;
  }

  // Titles are unique regardless of case (ASCII only: SQLite's NOCASE).
  const findDishByTitle = (title: string) => one<DishRow>(`SELECT ${DISH_COLS} FROM dish WHERE title = ? COLLATE NOCASE`, title.trim());

  // An imported dish is the same as one in the catalog when it has the same link (compared by linkKey), or, without a
  // link, the same title. Titles alone say little: two households may call different recipes "Curry".
  function findMatch(dish: { title: string; url: string | null }): DishRow | undefined {
    if (!dish.url) return findDishByTitle(dish.title);
    const key = linkKey(dish.url);
    return all<DishRow>(`SELECT ${DISH_COLS} FROM dish WHERE url IS NOT NULL ORDER BY id`).find((d) => linkKey(d.url!) === key);
  }

  function getDish(id: number): Dish {
    const d = one<DishRow>(`SELECT ${DISH_COLS} FROM dish WHERE id = ?`, id);
    if (!d) throw new NotFoundError("dish");
    return withTags([d])[0]!;
  }

  // Replaces the tags of a dish. A tag that already exists (in any case) keeps its existing spelling,
  // so "snack" and "Snack" never end up as two different filters.
  function setTags(dishId: number, tags: string[]): void {
    db.prepare("DELETE FROM dish_tag WHERE dish_id = ?").run(dishId);
    for (const raw of tags) {
      const t = raw.trim().replace(/\s+/g, " ");
      if (!t) continue;
      const known = one<{ tag: string }>("SELECT tag FROM dish_tag WHERE tag = ? LIMIT 1", t)?.tag ?? t;
      db.prepare("INSERT OR IGNORE INTO dish_tag (dish_id, tag) VALUES (?, ?)").run(dishId, known);
    }
  }

  // Ticks of all entries of a plan, sorted by number.
  function checkMap(planId: number): Map<number, Checks> {
    const m = new Map<number, Checks>();
    for (const r of all<{ entry_id: number; kind: CheckKind; idx: number }>(
      `SELECT c.entry_id, c.kind, c.idx FROM cook_check c JOIN plan_entry e ON e.id = c.entry_id
       WHERE e.plan_id = ? ORDER BY c.idx`,
      planId,
    )) {
      let c = m.get(r.entry_id);
      if (!c) m.set(r.entry_id, (c = { ingredients: [], steps: [] }));
      (r.kind === "ingredient" ? c.ingredients : c.steps).push(r.idx);
    }
    return m;
  }

  function getEntry(id: number): Entry {
    const r = one<any>(
      `SELECT e.id, e.plan_id, e.dish_id, e.position, e.done, e.note FROM plan_entry e WHERE e.id = ?`,
      id,
    );
    if (!r) throw new NotFoundError("entry");
    return { ...r, done: !!r.done, dish: getDish(r.dish_id) };
  }

  // No transaction of its own: also used inside addEntry's.
  function insertDish(input: DishInput): Dish {
    let id: number;
    try {
      const r = db
        .prepare("INSERT INTO dish (title, url, note, image, source_text, source_truncated) VALUES (?, ?, ?, ?, ?, ?)")
        .run(
          input.title.trim(),
          input.url ?? null,
          input.note ?? null,
          input.image ?? null,
          input.source_text ?? null,
          input.source_text && input.source_truncated ? 1 : 0,
        );
      id = Number(r.lastInsertRowid);
    } catch (e: any) {
      if (String(e?.message).includes("UNIQUE")) throw new ConflictError("dish title exists");
      throw e;
    }
    if (input.tags?.length) setTags(id, input.tags);
    return getDish(id);
  }

  const num = (n: number) => String(n).replace(".", ",");
  const rawLine = (i: Pick<Ingredient, "amount" | "amount_max" | "unit" | "name">) =>
    [i.amount === null ? "" : num(i.amount) + (i.amount_max === null ? "" : `-${num(i.amount_max)}`), i.unit, i.name]
      .filter(Boolean)
      .join(" ");

  // No transaction of its own: also used inside createDish's.
  function writeRecipe(dishId: number, recipe: RecipeInput): void {
    // The ticks of cook mode point at ingredient/step numbers, which change with the recipe.
    db.prepare("DELETE FROM cook_check WHERE entry_id IN (SELECT id FROM plan_entry WHERE dish_id = ?)").run(dishId);
    db.prepare("UPDATE dish SET servings = ?, work_minutes = ?, total_minutes = ?, instructions = ? WHERE id = ?").run(
      recipe.servings,
      recipe.work_minutes ?? null,
      recipe.total_minutes ?? null,
      recipe.instructions,
      dishId,
    );
    writeIngredients(dishId, recipe.ingredients);
  }

  // Replaces the ingredient lines of a dish; positions follow the order given. No transaction of its own.
  function writeIngredients(dishId: number, ingredients: RecipeInput["ingredients"]): void {
    db.prepare("DELETE FROM dish_ingredient WHERE dish_id = ?").run(dishId);
    const ins = db.prepare(
      "INSERT INTO dish_ingredient (dish_id, pos, section, amount, amount_max, unit, name, plural, note, prep, raw) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    ingredients.forEach((i, pos) =>
      ins.run(dishId, pos, i.section, i.amount, i.amount_max, i.unit, i.name, i.plural ?? null, i.note, i.prep ?? null, i.raw?.trim() || rawLine(i)),
    );
  }

  // Ids and values of all ingredient lines named `key` (nameKey is computed in JS: SQLite folds case for ASCII only).
  function linesNamed(key: string): { id: number; dish_id: number; plural: string | null; note: string | null }[] {
    return all<{ id: number; dish_id: number; name: string; plural: string | null; note: string | null }>(
      "SELECT id, dish_id, name, plural, note FROM dish_ingredient ORDER BY dish_id, pos",
    ).filter((l) => nameKey(l.name) === key);
  }
  const firstPlural = (lines: { plural: string | null }[]) => lines.find((l) => l.plural)?.plural ?? null;

  // Dishes whose recipe has a line with this ingredient name (nameKey), by title.
  function dishesWithIngredient(key: string): { id: number; title: string }[] {
    const ids = new Set(all<{ dish_id: number; name: string }>("SELECT dish_id, name FROM dish_ingredient").filter((r) => nameKey(r.name) === key).map((r) => r.dish_id));
    return all<{ id: number; title: string }>("SELECT id, title FROM dish ORDER BY title").filter((d) => ids.has(d.id));
  }

  const self = {
    getRecipe(dishId: number): Recipe {
      const d = one<{
        servings: number | null;
        work_minutes: number | null;
        total_minutes: number | null;
        instructions: string | null;
        source_text: string | null;
        source_truncated: number;
      }>("SELECT servings, work_minutes, total_minutes, instructions, source_text, source_truncated FROM dish WHERE id = ?",
        dishId,
      );
      if (!d) throw new NotFoundError("dish");
      const ingredients = all<Ingredient>(
        "SELECT section, amount, amount_max, unit, name, plural, note, prep, raw FROM dish_ingredient WHERE dish_id = ? ORDER BY pos",
        dishId,
      );
      return {
        servings: d.servings,
        work_minutes: d.work_minutes,
        total_minutes: d.total_minutes,
        instructions: d.instructions,
        ingredients,
        source_text: d.source_text,
        source_truncated: !!d.source_text && !!d.source_truncated,
      };
    },

    // Replaces the text found at the link (null removes it). Does not touch the structured recipe.
    setSource(dishId: number, text: string | null, truncated: boolean): void {
      const r = db
        .prepare("UPDATE dish SET source_text = ?, source_truncated = ? WHERE id = ?")
        .run(text, text && truncated ? 1 : 0, dishId);
      if (r.changes === 0) throw new NotFoundError("dish");
    },

    // Replaces the whole recipe (like setTags). An empty recipe removes it.
    setRecipe(dishId: number, recipe: RecipeInput): Recipe {
      return transaction(db, () => {
        getDish(dishId);
        writeRecipe(dishId, recipe);
        return self.getRecipe(dishId);
      });
    },

    // q: substring of the title. ingredient: substring of the name of an ingredient of the dish's recipe.
    // Both given -> both must match. Ingredient names are compared in JS: SQLite's LIKE only folds ASCII,
    // and "Möhre" must find "möhre" (the catalog of a household is small).
    listDishes(q?: string, ingredient?: string): Dish[] {
      const needle = ingredient?.trim().toLocaleLowerCase("de");
      let rows: DishRow[];
      if (!q?.trim()) {
        rows = all<DishRow>(`SELECT ${DISH_COLS} FROM dish ORDER BY title COLLATE NOCASE`);
      } else {
        const like = `%${q.trim().replace(/[\\%_]/g, "\\$&")}%`;
        rows = all<DishRow>(`SELECT ${DISH_COLS} FROM dish WHERE title LIKE ? ESCAPE '\\' ORDER BY title COLLATE NOCASE`, like);
      }
      if (needle) {
        const ids = new Set(
          all<{ dish_id: number; name: string; plural: string | null }>("SELECT DISTINCT dish_id, name, plural FROM dish_ingredient")
            .filter((r) => matchesIngredient(r.name.toLocaleLowerCase("de"), needle) || !!r.plural?.toLocaleLowerCase("de").includes(needle))
            .map((r) => r.dish_id),
        );
        rows = rows.filter((d) => ids.has(d.id));
      }
      return withTags(rows);
    },

    // Ingredient names in use, each once (same nameKey = same name), most frequent first, then the names added to the
    // catalog by hand. The catalog spelling wins. For the recipe prompt (reuse names) and the autocomplete of the search box.
    listIngredientNames(limit: number): string[] {
      const catalog = catalogRows();
      const used = usedIngredientNames();
      const fromRecipes = [...used.entries()]
        .sort(([, a], [, b]) => b.lines - a.lines || a.name.localeCompare(b.name, "de"))
        .map(([key, u]) => catalog.get(key)?.name ?? u.name);
      const byHand = [...catalog.values()].filter((r) => !used.has(r.key)).map((r) => r.name).sort((a, b) => a.localeCompare(b, "de"));
      return [...fromRecipes, ...byHand].slice(0, limit);
    },

    // The ingredient catalog: every name used in a recipe plus every name stored in the catalog, sorted by name.
    listIngredients(): CatalogIngredient[] {
      const catalog = catalogRows();
      const used = usedIngredientNames();
      const keys = new Set([...used.keys(), ...catalog.keys()]);
      const pantryCats = pantryCategories();
      return [...keys]
        .map((key) => {
          const u = used.get(key);
          return catalogIngredient(key, catalog.get(key), u?.dishes.size ?? 0, u?.name, pantryCats);
        })
        .sort((a, b) => a.name.localeCompare(b.name, "de"));
    },

    // Adds a name by hand, e.g. to mark it as pantry before any recipe uses it. A known name (same nameKey) is a conflict.
    createIngredient(name: string): CatalogIngredient {
      const key = nameKey(name);
      if (findIngredient(key)) throw new ConflictError("ingredient exists");
      db.prepare("INSERT INTO ingredient (key, name) VALUES (?, ?)").run(key, name.replace(/\s+/g, " ").trim());
      return getIngredient(key);
    },

    // pantry and category: missing = unchanged, category null = none. A category spelled like one in use (any case)
    // takes that spelling, so "gewürz" joins "Gewürz".
    setIngredient(key: string, input: { pantry?: boolean; category?: string | null }): CatalogIngredient {
      return transaction(db, () => {
        const current = getIngredient(key);
        const pantry = input.pantry ?? current.pantry;
        let category = input.category === undefined ? current.category : input.category;
        if (category !== null) category = usedCategories().get(nameKey(category))?.name ?? category.replace(/\s+/g, " ").trim();
        db.prepare(
          "INSERT INTO ingredient (key, name, pantry, category) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET pantry = excluded.pantry, category = excluded.category",
        ).run(key, current.name, pantry ? 1 : 0, category);
        pruneCategories();
        return getIngredient(key);
      });
    },

    // Categories in use, sorted by name, with their pantry mark.
    listIngredientCategories(): IngredientCategory[] {
      const pantryCats = pantryCategories();
      return [...usedCategories()]
        .map(([key, c]) => ({ key, name: c.name, pantry: pantryCats.has(key), ingredients: c.ingredients }))
        .sort((a, b) => a.name.localeCompare(b.name, "de"));
    },

    // Marks a whole category as always at home (or not). Only categories in use.
    setCategoryPantry(key: string, pantry: boolean): IngredientCategory {
      if (!usedCategories().has(key)) throw new NotFoundError("category");
      if (pantry) db.prepare("INSERT INTO ingredient_category (key, pantry) VALUES (?, 1) ON CONFLICT (key) DO UPDATE SET pantry = 1").run(key);
      else db.prepare("DELETE FROM ingredient_category WHERE key = ?").run(key);
      return self.listIngredientCategories().find((c) => c.key === key)!;
    },

    // Back to the defaults. A name used in recipes loses its catalog row (the recipes keep it in the list); a name
    // added by hand keeps its row, deleting it is a separate step.
    resetIngredient(key: string): CatalogIngredient {
      const current = getIngredient(key);
      if (current.dishes > 0) db.prepare("DELETE FROM ingredient WHERE key = ?").run(key);
      else db.prepare("UPDATE ingredient SET pantry = 0, category = NULL WHERE key = ?").run(key);
      pruneCategories();
      return getIngredient(key);
    },

    // Only names in no recipe can be deleted: a used name would come back with the next list.
    deleteIngredient(key: string): void {
      if (getIngredient(key).dishes > 0) throw new ConflictError("ingredient in use");
      db.prepare("DELETE FROM ingredient WHERE key = ?").run(key);
      pruneCategories();
    },

    // What splitting a collective line would touch, and the suggested parts ("Salz & Pfeffer" -> Salz, Pfeffer).
    previewSplit(key: string): { name: string; dishes: { id: number; title: string }[]; parts: string[] } {
      const ingredient = getIngredient(key);
      return { name: ingredient.name, dishes: dishesWithIngredient(key), parts: suggestParts(ingredient.name) };
    },

    // Splits the line in every recipe that has it (see splitLines), in one transaction. Positions after it move, so the
    // ingredient ticks of cook mode for these dishes go; step ticks stay. The collective name leaves the catalog.
    splitIngredient(key: string, parts: Part[]): number {
      return transaction(db, () => {
        getIngredient(key);
        const dishes = dishesWithIngredient(key);
        const lines = db.prepare(
          "SELECT section, amount, amount_max, unit, name, plural, note, prep, raw FROM dish_ingredient WHERE dish_id = ? ORDER BY pos",
        );
        for (const { id } of dishes) {
          db.prepare("DELETE FROM cook_check WHERE kind = 'ingredient' AND entry_id IN (SELECT id FROM plan_entry WHERE dish_id = ?)").run(id);
          writeIngredients(id, splitLines(lines.all(id) as Ingredient[], key, parts));
        }
        db.prepare("DELETE FROM ingredient WHERE key = ?").run(key);
        pruneCategories();
        return dishes.length;
      });
    },

    // What renaming `key` to `name` would touch. With a known target the two are merged; the sheet asks about plural and
    // pantry when they differ.
    previewRename(key: string, name: string): RenamePreview {
      const source = getIngredient(key);
      const targetKey = nameKey(name);
      const target = targetKey === key ? null : findIngredient(targetKey);
      const sourceLines = linesNamed(key);
      return {
        source: { name: source.name, plural: firstPlural(sourceLines), pantry: source.pantry },
        target: target && { name: target.name, plural: firstPlural(linesNamed(targetKey)), pantry: target.pantry, dishes: target.dishes },
        dishes: dishesWithIngredient(key),
        notes: [...new Set(sourceLines.map((l) => l.note).filter((n): n is string => !!n))].sort((a, b) => a.localeCompare(b, "de")),
      };
    },

    // Renames an ingredient in every recipe, merging it into an existing one of that name, in one transaction. Lines keep
    // their position, amount and preparation (cook ticks stay valid); a variety is only set where a line has none. The
    // lines of the target get the chosen plural too, so the merged ingredient reads the same everywhere.
    renameIngredient(key: string, input: RenameInput): number {
      return transaction(db, () => {
        const source = getIngredient(key);
        if (input.name === source.name) throw new InvalidInputError("name unchanged");
        const targetKey = nameKey(input.name);
        const lines = targetKey === key ? linesNamed(key) : [...linesNamed(key), ...linesNamed(targetKey)];
        const update = db.prepare("UPDATE dish_ingredient SET name = ?, plural = ?, note = COALESCE(note, ?) WHERE id = ?");
        const sourceIds = new Set(linesNamed(key).map((l) => l.id));
        for (const line of lines) update.run(input.name, input.plural, sourceIds.has(line.id) ? input.note : null, line.id);
        db.prepare("DELETE FROM ingredient WHERE key = ?").run(key);
        // The category goes along unless the target already has one.
        db.prepare(
          `INSERT INTO ingredient (key, name, pantry, category) VALUES (?, ?, ?, ?)
           ON CONFLICT (key) DO UPDATE SET name = excluded.name, pantry = excluded.pantry, category = COALESCE(ingredient.category, excluded.category)`,
        ).run(targetKey, input.name, input.pantry ? 1 : 0, source.category);
        pruneCategories();
        return new Set(lines.map((l) => l.dish_id)).size;
      });
    },

    // The dishes whose recipe uses this ingredient, sorted by title, each with its matching lines as written ("2 EL
    // Olivenöl"), in recipe order. For jumping from the catalog to the recipes.
    ingredientDishes(key: string): { id: number; title: string; lines: string[] }[] {
      getIngredient(key);
      const lines = new Map<number, string[]>();
      for (const l of all<{ dish_id: number; name: string; raw: string }>("SELECT dish_id, name, raw FROM dish_ingredient ORDER BY dish_id, pos")) {
        if (nameKey(l.name) !== key) continue;
        const list = lines.get(l.dish_id);
        if (list) list.push(l.raw);
        else lines.set(l.dish_id, [l.raw]);
      }
      return all<{ id: number; title: string }>("SELECT id, title FROM dish")
        .filter((d) => lines.has(d.id))
        .map((d) => ({ id: d.id, title: d.title, lines: lines.get(d.id)! }))
        .sort((a, b) => a.title.localeCompare(b.title, "de"));
    },

    // Keys (nameKey) of the ingredients that are always at home: marked themselves or through their category.
    pantryKeys(): Set<string> {
      const pantryCats = pantryCategories();
      return new Set(
        [...catalogRows().values()].filter((r) => r.pantry || (r.category !== null && pantryCats.has(nameKey(r.category)))).map((r) => r.key),
      );
    },

    // Applies reviewed changes to the lines of one recipe in one transaction and returns the number of changed lines.
    // A line only changes while it still has the old name and note (an outdated preview changes nothing). Unlike
    // setRecipe this keeps pos, raw and the ticks of cook mode: the lines stay where they are.
    normalizeRecipe(dishId: number, changes: Change[]): number {
      return transaction(db, () => {
        getDish(dishId);
        const line = db.prepare(
          "SELECT id, amount, amount_max, unit FROM dish_ingredient WHERE dish_id = ? AND pos = ? AND name = ? AND note IS ?",
        );
        const update = db.prepare(
          "UPDATE dish_ingredient SET name = ?, plural = ?, note = ?, prep = ?, amount = ?, amount_max = ?, unit = ? WHERE id = ?",
        );
        let changed = 0;
        for (const { pos, from, to, unit } of changes) {
          const r = line.get(dishId, pos, from.name, from.note) as { id: number; amount: number | null; amount_max: number | null; unit: string | null } | undefined;
          if (!r) continue;
          // A unit taken from the note only applies to a line without a unit of its own.
          const q = unit && r.unit === null ? convert(r.amount, r.amount_max, unit, to.name) : r;
          update.run(to.name, to.plural, to.note, to.prep, q.amount, q.amount_max, q.unit, r.id);
          changed++;
        }
        return changed;
      });
    },

    getDish,
    getEntry,

    findDishByTitle,
    findMatch,

    // Dishes as written to a share file: everything but the image (another instance has no use for a file name).
    exportDishes(ids: number[], withNotes: boolean): SharedDish[] {
      return ids.map((id) => {
        const d = getDish(id);
        const r = self.getRecipe(id);
        const hasRecipe = r.servings !== null || r.work_minutes !== null || r.total_minutes !== null || !!r.instructions || r.ingredients.length > 0;
        return {
          title: d.title,
          url: d.url,
          note: withNotes ? d.note : null,
          tags: d.tags,
          source_text: r.source_text,
          source_truncated: r.source_truncated,
          recipe: hasRecipe
            ? { servings: r.servings, work_minutes: r.work_minutes, total_minutes: r.total_minutes, instructions: r.instructions, ingredients: r.ingredients }
            : null,
        };
      });
    },

    // All or nothing in one transaction. "replace" updates the dish findMatch finds; it keeps its own title, link and
    // image, and an own note, source text or recipe where the file has none; tags are merged.
    // A title that exists for "new" -> ConflictError, nothing written.
    importDishes(items: ImportItem[], withTags: boolean): ImportResult {
      return transaction(db, () => {
        const result: ImportResult = { created: 0, replaced: 0, needs_image: [] };
        for (const { dish, action, title } of items) {
          const tags = withTags ? dish.tags : [];
          if (action === "new") {
            const created = insertDish({ ...dish, title: title ?? dish.title, tags });
            if (dish.recipe) writeRecipe(created.id, dish.recipe);
            if (created.url) result.needs_image.push({ id: created.id, url: created.url });
            result.created++;
            continue;
          }
          const existing = findMatch(dish);
          if (!existing) throw new NotFoundError("dish");
          if (dish.note) db.prepare("UPDATE dish SET note = ? WHERE id = ?").run(dish.note, existing.id);
          if (dish.source_text) self.setSource(existing.id, dish.source_text, dish.source_truncated);
          if (tags.length) setTags(existing.id, [...getDish(existing.id).tags, ...tags]);
          if (dish.recipe) writeRecipe(existing.id, dish.recipe);
          const now = getDish(existing.id);
          if (!now.image && now.url) result.needs_image.push({ id: now.id, url: now.url });
          result.replaced++;
        }
        return result;
      });
    },

    // With a recipe both are written in one transaction: a recipe that fails leaves no dish behind.
    createDish(input: DishInput, recipe?: RecipeInput): Dish {
      return transaction(db, () => {
        const dish = insertDish(input);
        if (recipe) writeRecipe(dish.id, recipe);
        return dish;
      });
    },

    updateDish(id: number, patch: Partial<DishInput>): Dish {
      return transaction(db, () => {
        const cur = getDish(id);
        const next = {
          title: patch.title?.trim() ?? cur.title,
          url: patch.url === undefined ? cur.url : patch.url,
          note: patch.note === undefined ? cur.note : patch.note,
          image: patch.image === undefined ? cur.image : patch.image,
        };
        if (patch.source_text !== undefined) self.setSource(id, patch.source_text, patch.source_truncated ?? false);
        try {
          db.prepare("UPDATE dish SET title = ?, url = ?, note = ?, image = ? WHERE id = ?").run(
            next.title,
            next.url,
            next.note,
            next.image,
            id,
          );
        } catch (e: any) {
          if (String(e?.message).includes("UNIQUE")) throw new ConflictError("dish title exists");
          throw e;
        }
        if (patch.tags !== undefined) setTags(id, patch.tags);
        return getDish(id);
      });
    },

    // Image files any dish still points to (everything else in the store is garbage).
    listImages(): string[] {
      return all<{ image: string }>("SELECT DISTINCT image FROM dish WHERE image IS NOT NULL").map((r) => r.image);
    },

    deleteDish(id: number): void {
      getDish(id);
      try {
        db.prepare("DELETE FROM dish WHERE id = ?").run(id);
      } catch (e: any) {
        if (String(e?.message).includes("FOREIGN KEY")) throw new ConflictError("dish is used in a plan");
        throw e;
      }
    },

    listPlans(): (Plan & { entry_count: number; done_count: number })[] {
      return all(
        `SELECT p.*, COUNT(e.id) AS entry_count, COALESCE(SUM(e.done), 0) AS done_count
         FROM plan p LEFT JOIN plan_entry e ON e.plan_id = p.id
         GROUP BY p.id ORDER BY p.start_date DESC, p.id DESC`,
      );
    },

    // A new plan must not overlap another one (inclusive dates), same rule as in updatePlan.
    createPlan(input: { start_date: string; end_date: string }): Plan {
      return transaction(db, () => {
        if (overlapsOther(null, input.start_date, input.end_date)) throw new ConflictError("plan overlaps");
        const r = db.prepare("INSERT INTO plan (start_date, end_date) VALUES (?, ?)").run(input.start_date, input.end_date);
        return one<Plan>("SELECT * FROM plan WHERE id = ?", Number(r.lastInsertRowid))!;
      });
    },

    // Changes name and/or period of a plan. `before` is returned so the caller can tell what changed.
    // A new period must not overlap another plan (inclusive dates). The check only runs when the dates
    // change, so a plan that already overlaps (created before createPlan checked) can still be renamed.
    updatePlan(
      id: number,
      patch: { title?: string | null; start_date?: string; end_date?: string },
    ): { before: Plan; plan: Plan } {
      return transaction(db, () => {
        const before = one<Plan>("SELECT * FROM plan WHERE id = ?", id);
        if (!before) throw new NotFoundError("plan");
        const next = {
          title: patch.title === undefined ? before.title : patch.title,
          start_date: patch.start_date ?? before.start_date,
          end_date: patch.end_date ?? before.end_date,
        };
        if (next.start_date !== before.start_date || next.end_date !== before.end_date) {
          if (overlapsOther(id, next.start_date, next.end_date)) throw new ConflictError("plan overlaps");
        }
        db.prepare("UPDATE plan SET title = ?, start_date = ?, end_date = ? WHERE id = ?").run(
          next.title,
          next.start_date,
          next.end_date,
          id,
        );
        return { before, plan: one<Plan>("SELECT * FROM plan WHERE id = ?", id)! };
      });
    },

    getPlan(id: number): Plan & { entries: Entry[] } {
      const p = one<Plan>("SELECT * FROM plan WHERE id = ?", id);
      if (!p) throw new NotFoundError("plan");
      const rows = all<any>(
        `SELECT e.id, e.plan_id, e.dish_id, e.position, e.done, e.note,
                d.title AS d_title, d.url AS d_url, d.note AS d_note, d.image AS d_image, d.created_at AS d_created
         FROM plan_entry e JOIN dish d ON d.id = e.dish_id
         WHERE e.plan_id = ? ORDER BY e.position`,
        id,
      );
      const tags = tagMap();
      const entries: Entry[] = rows.map((r) => ({
        id: r.id,
        plan_id: r.plan_id,
        dish_id: r.dish_id,
        position: r.position,
        done: !!r.done,
        note: r.note,
        dish: {
          id: r.dish_id,
          title: r.d_title,
          url: r.d_url,
          note: r.d_note,
          image: r.d_image,
          created_at: r.d_created,
          tags: tags.get(r.dish_id) ?? [],
        },
      }));
      return { ...p, entries };
    },

    // The ingredients of every entry of a plan in list order (for the shopping list). Entries without a recipe have none.
    getPlanIngredients(planId: number): { entry_id: number; title: string; done: boolean; ingredients: Pick<Ingredient, "amount" | "amount_max" | "unit" | "name" | "plural" | "note">[] }[] {
      const entries = self.getPlan(planId).entries;
      const stmt = db.prepare("SELECT amount, amount_max, unit, name, plural, note FROM dish_ingredient WHERE dish_id = ? ORDER BY pos");
      return entries.map((e) => ({
        entry_id: e.id,
        title: e.dish.title,
        done: e.done,
        ingredients: stmt.all(e.dish_id) as Pick<Ingredient, "amount" | "amount_max" | "unit" | "name" | "plural" | "note">[],
      }));
    },

    getSetting(key: SettingKey): string | null {
      return one<{ value: string }>("SELECT value FROM setting WHERE key = ?", key)?.value ?? null;
    },
    setSetting(key: SettingKey, value: string): void {
      db.prepare("INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
    },

    // Everything cook mode needs in one go: the entries of the plan in list order, each with its recipe and ticks.
    getCook(planId: number): { plan_id: number; entries: CookEntry[] } {
      const plan = self.getPlan(planId);
      const ticks = checkMap(planId);
      return {
        plan_id: planId,
        entries: plan.entries.map((e) => ({
          entry_id: e.id,
          dish_id: e.dish_id,
          title: e.dish.title,
          url: e.dish.url,
          note: e.note,
          done: e.done,
          recipe: self.getRecipe(e.dish_id),
          checks: ticks.get(e.id) ?? { ingredients: [], steps: [] },
        })),
      };
    },

    // The part of cook mode that changes while cooking (polled by every phone): done flag and ticks per entry.
    getChecks(planId: number): { entries: { entry_id: number; done: boolean; checks: Checks }[] } {
      if (!one("SELECT 1 FROM plan WHERE id = ?", planId)) throw new NotFoundError("plan");
      const ticks = checkMap(planId);
      return {
        entries: all<{ id: number; done: number }>("SELECT id, done FROM plan_entry WHERE plan_id = ? ORDER BY position", planId).map((e) => ({
          entry_id: e.id,
          done: !!e.done,
          checks: ticks.get(e.id) ?? { ingredients: [], steps: [] },
        })),
      };
    },

    // Sets (checked) or removes a tick; idempotent, so two phones never undo each other. A new tick must point at
    // an existing ingredient/step.
    setCheck(entryId: number, kind: CheckKind, idx: number, checked: boolean): Checks {
      return transaction(db, () => {
        const entry = getEntry(entryId);
        if (checked) {
          const count =
            kind === "ingredient"
              ? one<{ n: number }>("SELECT COUNT(*) AS n FROM dish_ingredient WHERE dish_id = ?", entry.dish_id)!.n
              : stepLines(one<{ instructions: string | null }>("SELECT instructions FROM dish WHERE id = ?", entry.dish_id)!.instructions).length;
          if (idx >= count) throw new RangeError(`${kind} ${idx} does not exist`);
          db.prepare("INSERT OR IGNORE INTO cook_check (entry_id, kind, idx) VALUES (?, ?, ?)").run(entryId, kind, idx);
        } else {
          db.prepare("DELETE FROM cook_check WHERE entry_id = ? AND kind = ? AND idx = ?").run(entryId, kind, idx);
        }
        return checkMap(entry.plan_id).get(entryId) ?? { ingredients: [], steps: [] };
      });
    },

    deletePlan(id: number): void {
      if (db.prepare("DELETE FROM plan WHERE id = ?").run(id).changes === 0) throw new NotFoundError("plan");
    },

    // The plan containing `today` (YYYY-MM-DD), else null. Unlike the frontend's pickInitial there is no
    // fallback: in a gap between plans nothing is "current" (used for the Home Assistant state).
    getPlanOn(today: string): (Plan & { entries: Entry[] }) | null {
      const p = one<Plan>(
        "SELECT * FROM plan WHERE start_date <= ? AND ? <= end_date ORDER BY start_date DESC, id DESC LIMIT 1",
        today,
        today,
      );
      return p ? self.getPlan(p.id) : null;
    },

    // The earliest plan starting after `today`, else null.
    getNextPlan(today: string): (Plan & { entries: Entry[] }) | null {
      const p = one<Plan>("SELECT * FROM plan WHERE start_date > ? ORDER BY start_date, id LIMIT 1", today);
      return p ? self.getPlan(p.id) : null;
    },

    // Adds a dish to a plan. Either an existing dish_id, or a title (reuses a
    // dish with the same title, case-insensitive, otherwise creates it).
    addEntry(
      planId: number,
      input: { dish_id: number } | DishInput,
    ): Entry {
      return transaction(db, () => {
        if (!one("SELECT 1 FROM plan WHERE id = ?", planId)) throw new NotFoundError("plan");
        let dishId: number;
        if ("dish_id" in input) {
          dishId = getDish(input.dish_id).id;
        } else {
          const existing = findDishByTitle(input.title);
          if (existing) {
            dishId = existing.id;
            // Fill in a link/note if the catalog entry has none yet.
            if ((input.url && !existing.url) || (input.note && !existing.note)) {
              db.prepare("UPDATE dish SET url = COALESCE(url, ?), note = COALESCE(note, ?) WHERE id = ?").run(
                input.url ?? null,
                input.note ?? null,
                existing.id,
              );
            }
          } else {
            dishId = insertDish(input).id;
          }
        }
        if (one("SELECT 1 FROM plan_entry WHERE plan_id = ? AND dish_id = ?", planId, dishId))
          throw new ConflictError("dish already in plan");
        const pos = one<{ m: number }>("SELECT COALESCE(MAX(position), -1) + 1 AS m FROM plan_entry WHERE plan_id = ?", planId)!.m;
        const r = db
          .prepare("INSERT INTO plan_entry (plan_id, dish_id, position) VALUES (?, ?, ?)")
          .run(planId, dishId, pos);
        return getEntry(Number(r.lastInsertRowid));
      });
    },

    updateEntry(id: number, patch: { done?: boolean; position?: number; note?: string | null }): Entry {
      return transaction(db, () => {
        const cur = getEntry(id);
        if (patch.done !== undefined) db.prepare("UPDATE plan_entry SET done = ? WHERE id = ?").run(patch.done ? 1 : 0, id);
        if (patch.note !== undefined) db.prepare("UPDATE plan_entry SET note = ? WHERE id = ?").run(patch.note, id);
        if (patch.position !== undefined) {
          const ids = all<{ id: number }>("SELECT id FROM plan_entry WHERE plan_id = ? ORDER BY position", cur.plan_id).map((r) => r.id);
          ids.splice(ids.indexOf(id), 1);
          ids.splice(Math.min(Math.max(patch.position, 0), ids.length), 0, id);
          const upd = db.prepare("UPDATE plan_entry SET position = ? WHERE id = ?");
          ids.forEach((eid, i) => upd.run(i, eid));
        }
        return getEntry(id);
      });
    },

    // Moves entries to the end of another plan, in one transaction. The cook mode ticks stay behind: they belong to
    // cooking in the old plan. A dish the target already has is merged: the old entry goes, its note only fills an
    // empty one. Returns the entries as they were before (for the events) and whether each was merged.
    moveEntries(entryIds: number[], targetPlanId: number): { before: Entry; merged: boolean }[] {
      return transaction(db, () =>
        entryIds.map((id) => {
          const before = getEntry(id);
          db.prepare("DELETE FROM cook_check WHERE entry_id = ?").run(id);
          const existing = one<{ id: number; note: string | null }>(
            "SELECT id, note FROM plan_entry WHERE plan_id = ? AND dish_id = ?",
            targetPlanId,
            before.dish_id,
          );
          if (existing) {
            if (existing.note === null) db.prepare("UPDATE plan_entry SET note = ? WHERE id = ?").run(before.note, existing.id);
            db.prepare("DELETE FROM plan_entry WHERE id = ?").run(id);
            return { before, merged: true };
          }
          const pos = one<{ m: number }>("SELECT COALESCE(MAX(position), -1) + 1 AS m FROM plan_entry WHERE plan_id = ?", targetPlanId)!.m;
          db.prepare("UPDATE plan_entry SET plan_id = ?, position = ? WHERE id = ?").run(targetPlanId, pos, id);
          return { before, merged: false };
        }),
      );
    },

    deleteEntry(id: number): void {
      if (db.prepare("DELETE FROM plan_entry WHERE id = ?").run(id).changes === 0) throw new NotFoundError("entry");
    },
  };
  return self;
}

export type Repo = ReturnType<typeof createRepo>;
