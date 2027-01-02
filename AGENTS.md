# AGENTS.md

Anleitung für Coding-Agents und Mitwirkende. Kurz halten, bei Änderungen an Architektur oder Regeln mitpflegen.

## Projekt

Essensplanung für einen Haushalt als Home-Assistant-Add-on (Ingress). Eine gemeinsame Liste pro Zeitraum (z. B. Sa–Fr),
ein Katalog aller bisherigen Gerichte mit Rezept-Link, Autocomplete beim Eintragen. Aus einem Link holt der Server Titel
und Vorschaubild. Grundsatz: **KISS und YAGNI**. Nichts bauen, was nicht ausdrücklich gebraucht wird. Dazu Clean-Code-Regeln und der Vorrang
etablierter Bibliotheken (beides unter „Regeln beim Ändern“).

## Layout

```
repository.yaml          HA-Add-on-Repository
README.md                Installation, Updates, Entwicklung (das Repository ist öffentlich)
LICENSE                  Apache-2.0
AGENTS.md                diese Datei
release-please-config.json, .release-please-manifest.json   Release-Automatik (Version, Changelog)
.github/workflows/       ci.yml (→ hassio-workflows app-ci), release.yml (Release Please, Image + Dispatch an hassio-apps)
renovate.json            Renovate: Preset aus hassio-workflows + Python-Gruppe
scripts/smoke.sh         Smoke-Test des Images (von der CI aufgerufen)
custom_components/meal_planner/   HA-Integration + Lovelace-Karte (Details unter „HA-Integration und Lovelace-Karte“)
tests/, pyproject.toml, uv.lock   Python-Tests der Integration (uv)
hacs.json                         HACS-Metadaten, wird ins Mirror-Repo kopiert
.github/integration-mirror/       README und Workflows, die ins Mirror-Repo kopiert werden
meal-planner/            das Add-on (Docker-Build-Kontext)
  config.yaml            Add-on-Konfiguration (Version pflegt Release Please)
  translations/          de.yaml, en.yaml: Namen und Beschreibungen der App-Optionen
  icon.png               Icon im App-Store (128×128 PNG, aus web/public/favicon.svg erzeugt)
  CHANGELOG.md           entsteht und wächst durch Release Please, nicht von Hand ändern
  Dockerfile             zweistufig, node:24-alpine
  src/                   Backend: Hono + node:sqlite
    db.ts, repo.ts         Datenbank (Migrationen) und Zugriff
    app.ts, server.ts      API, Ingress-Sperre, Start
    static.ts              Frontend aus dist/: index.html mit `no-cache`, gehashte assets/* `immutable` (sonst hält der
                           Browser nach einem Update die alte index.html und lädt nicht mehr)
    net-guard.ts           Adress-Sperre (SSRF)
    safe-fetch.ts          der einzige Weg, fremde URLs abzurufen
    preview.ts             Titel und Bild aus HTML (og:-Tags, schema.org-Rezept, Zutatengruppen von WP Recipe Maker)
    title-suggest.ts       Titelvorschläge aus Captions (Regeln) und Bereinigung der KI-Titel
    images.ts              Bildspeicher (/data/images, Dateiname = Hash), MAX_IMAGE_BYTES
    ha-api.ts, ha-state.ts  Zweiter Listener (Token) und Zustand für die HA-Integration
    ha-notify.ts            Bus-Events an Home Assistant (über den Supervisor)
    ha-core.ts              gemeinsamer Aufruf der Core-API über den Supervisor (ha-ai.ts, ha-todo.ts)
    ha-ai.ts                ai_task.generate_data/generate_image über den Supervisor (Zutaten, Titel, Bild)
    ha-todo.ts              Todo-Listen von HA (z. B. Bring): Listen, offene Artikel, Artikel hinzufügen
    shopping.ts             Einkaufsliste aus den Rezepten zusammenfassen (rein, ohne Netz und DB)
    recipe-draft.ts         prüft und bereinigt die LLM-Antwort, gleicht sie mit dem Originaltext ab
    units.ts                englische Einheiten (cup, oz, …) in g/ml/EL/TL umrechnen, Dichte je Zutat (rein)
    ingredient-normalize.ts Rezept vereinheitlichen: KI-Antwort prüfen, Einheit aus der Notiz lösen (rein)
    ingredient-split.ts     Sammelzeile („Salz & Pfeffer“) in einzelne Zutaten aufteilen: Vorschlag und Zeilen (rein)
    text.ts                 clip (Kürzen ohne halbes Zeichen), toJson (JSON für Home Assistant), stripEmoji (vor der KI)
    options.ts              App-Optionen aus /data/options.json lesen (log_level, ai_entity_*)
    log.ts                  Logger: eine logfmt-Zeile pro Ereignis, Stufe aus der App-Option `log_level`
    ha-discovery.ts         Meldung von Host, Port und Token per Supervisor-Discovery
    mcp.ts                  MCP-Server: Tools über repo.ts (Schemas aus app.ts, Events wie die UI), zustandslos je Anfrage
    mcp-listener.ts         dritter Listener (MCP_PORT, 8101): nur /mcp mit HA-Token und die OAuth-Metadaten
    auth/                   ha-token.ts (HA-Token per WebSocket auth/current_user prüfen), ha-url.ts (externe URL von HA),
                            resource-metadata.ts (RFC 9728); alles wie in garmin-insights
  web/                   Frontend: Svelte 5 + Vite (Runes, TypeScript)
    src/IngredientsView.svelte  Reiter „Zutaten“ (Zutatenkatalog, Vorrat)
    src/IngredientSplitSheet.svelte, src/IngredientRenameSheet.svelte  Blätter „Zutat aufteilen“ und „Zutat umbenennen“
    src/ImportSheet.svelte  Blatt „Gerichte importieren“ (Vorschau, Konflikte, danach Bilder von den Links)
    src/RecipeEditor.svelte, src/recipe-form.ts   Rezept-Editor (nur Felder) und seine Prüfung, genutzt von
                           RecipeSheet und vom Anlegen im DishSheet
    public/favicon.svg     Favicon der App, Vorlage für icon.png
  scripts/export-schema.ts  schreibt docs/dish-export.schema.json aus dem zod-Schema `shareFile` (npm run schema)
  scripts/screenshot.ts  Screenshot-Werkzeug (playwright-core + installiertes Google Chrome oder `CHROME_PATH`, Beispieldaten, Wegwerf-DB)
  test/                  Tests (node:test)
```

Der Ordner heißt `meal-planner/`, der **Slug** des Add-ons in `config.yaml` ist weiterhin `essensplanung`. Home Assistant
identifiziert das Add-on über den Slug, nicht über den Ordnernamen. Den Slug nicht ändern, sonst gilt es als neues Add-on
und die Daten in `/data` gehen für die neue Installation verloren.

## Befehle (in `meal-planner/`)

```
npm ci
npm test                          # alle Tests
npx tsc --noEmit                  # Typprüfung Backend
npm run check                     # svelte-check Frontend
npm run build                     # Frontend nach dist/ (wird vom Server ausgeliefert)
npm run schema                    # docs/dish-export.schema.json neu erzeugen (nach Änderungen am Teilen-Format)
DB_PATH=./data/dev.db PORT=8099 npm start
npm run dev:web                   # Vite-Dev-Server, /api geht per Proxy an :8099
npm run screenshot [-- [--dark] list periods catalog ingredients ingredient-dishes ingredient-category ingredient-split ingredient-rename dish dish-new dish-new-ai dish-new-ai-edit dish-move catalog-select import periods-move recipe cook shopping shopping-sending shopping-pantry shopping-dishes toast-error] # nach npm run build: PNGs bei 390 px nach screenshots/
```

Vor jedem Commit: Tests, `tsc`, `check` und `build` müssen sauber durchlaufen (genau das prüft auch die CI). Bei Änderungen an
`custom_components/` zusätzlich im Repo-Root `uv run pytest tests -q`.

## Architektur und bewusste Entscheidungen

- **Datenmodell:** `dish` (Katalog, mit `url`, `note`, `image`), `dish_tag` (Kategorien), `plan` (Zeitraum, Start/Ende,
  optional `title`), `plan_entry` (Gericht in Zeitraum, `done`, `note`), `setting` (Schlüssel/Wert, Schlüssel nur aus
  `SettingKey` in `repo.ts`), `ingredient` und `ingredient_category` (Zutatenkatalog, siehe dort). Bewusst **keine Tageszuordnung** und keine manuelle
  Reihenfolge per Drag.
- **Zeitraum-Blatt:** oben „Neuer Zeitraum“, darunter die Listen (neueste zuerst). Sichtbar sind künftige, die aktuelle,
  die letzten `RECENT_PAST_PLANS` (2) vergangenen und immer die gewählte Liste; ältere stehen eingeklappt unter
  „Ältere Listen (n)“ (`splitPlans` in `web/src/util.ts`). Darunter Verschieben und Darstellung.
  „Neuer Zeitraum“ schlägt den Tag nach dem Ende der letzten Liste (größtes `end_date`) vor, frühestens heute, und
  7 Tage Dauer; ohne Listen den nächsten Samstag (`nextPlanStart` in `web/src/dates.ts`). Nur ein Vorschlag im Formular.
- **Liste bearbeiten:** Name und Zeitraum einer Liste ändert `PATCH /api/plans/:id` (`updatePlan` in `repo.ts`), im UI per
  Stift-Symbol im Zeitraum-Blatt. `title`: höchstens 100 Zeichen, `""`/`null` löscht den Namen, fehlt es, bleibt er. Ohne
  Namen gilt der Datumsbereich als Anzeigename. `start_date` und `end_date` gibt es nur zusammen (sonst 400), Ende nicht vor
  Start. Überschneidet der neue Zeitraum eine andere Liste (Grenzen inklusive), antwortet die API mit 409 `plan overlaps`
  und ändert nichts. Die Prüfung läuft nur, wenn sich die Daten ändern: eine schon überlappende Liste bleibt umbenennbar.
  `POST /api/plans` prüft dieselbe Regel (`overlapsOther` in `repo.ts`): Überschneidung -> 409 `plan overlaps`, es wird
  nichts angelegt und kein Event gesendet. Berühren ohne gemeinsamen Tag ist erlaubt. Bereits überlappende Altdaten
  bleiben unverändert bestehen.
- **Verschieben** (Entscheidungen vom 22.11.2026): Nicht gekochte (offene) Gerichte wandern in eine andere Liste, einzeln
  per `POST /api/entries/:id/move {plan_id}` (abgehakt -> 409 `entry is done`) oder alle offenen einer Liste per
  `POST /api/plans/:id/move-open {plan_id}`; Antwort `{moved, merged}`. Ziel muss eine andere Liste sein (sonst 400
  `same plan`), die heute noch nicht vorbei ist (`end_date >= heute`, lokales Datum, sonst 400 `plan is over`).
  `moveEntries` in `repo.ts` arbeitet in einer Transaktion: der Eintrag behält seine ID und kommt ans Ende der Zielliste,
  die Listen-Notiz geht mit, die Kochmodus-Haken (`cook_check`) werden gelöscht. Steht das Gericht schon in der Zielliste,
  wird **zusammengeführt**: der alte Eintrag fällt weg, seine Notiz füllt nur eine leere. Verschieben heißt **entfernen**,
  die alte Liste zeigt danach nur noch, was gekocht wurde. HA sieht es als `entry_removed` (alte Liste) plus `entry_added`
  (neue, nicht beim Zusammenführen); kein eigenes Event, kein MCP-Tool (dort gehen `remove_from_plan` + `add_to_plan`).
  UI: `MovePanel.svelte` (Zielliste als `<select>`, die früheste ist vorgewählt; ohne Ziel der Hinweis, erst eine Liste
  anzulegen), im Bearbeiten-Blatt „In andere Liste verschieben“ (nur offene Einträge aus der Liste) und im Zeitraum-Blatt
  „Offene Gerichte verschieben (n)“ für die angezeigte Liste, mit den Titeln vor dem Bestätigen. Bewusst nicht:
  automatisches Verschieben, einzelne Gerichte beim Sammelverschieben abwählen, neue Liste beim Verschieben anlegen.
- **Rezept** (Plan: `docs/plan-rezepte.md`, Stufe 1 bis 3, 5 und 7 gebaut): gehört zum Gericht, nicht zum Listeneintrag. `dish.servings`
  (1–50) und `dish.instructions` (ein Schritt pro Zeile, eine Zeile `## Überschrift` beginnt einen Abschnitt und zählt nicht als Schritt, höchstens 10 000 Zeichen) plus `dish_ingredient` (Reihenfolge `pos`,
  `section`, `amount`/`amount_max`, `unit`, `name`, `plural`, `note`, `prep`, `raw`). `name` ist die Grundform (Singular),
  `plural` die Mehrzahl (höchstens 80 Zeichen, fehlt im PUT = keine). `note` ist die **Sorte** (kaufrelevant: rot,
  TK, Macadamia), `prep` die **Zubereitung** (gewürfelt, zimmerwarm, für den Einkauf egal); beide höchstens 200 Zeichen,
  `prep` fehlt im PUT = keine (ältere Clients). **Zubereitungszeit** (Migration v14): `dish.work_minutes` (aktive Arbeit)
  und `dish.total_minutes` (Beginn bis Servieren inklusive Wartezeit), je 1 bis `MAX_RECIPE_MINUTES` (eine Woche, `repo.ts`),
  Arbeitszeit nicht über Gesamtzeit (sonst 400), fehlt im PUT = keine. Die Wartezeit wird nur angezeigt (Gesamt minus
  Arbeit, `RecipeSheet`), nicht gespeichert. Bewusst nicht: Filter nach Zeit, Startzeit-Berechnung (es gibt keine
  Tageszuordnung), Zeiten im Kochmodus und in der Lovelace-Karte. `GET/PUT /api/dishes/:id/recipe`: PUT ersetzt alles in einer
  Transaktion (wie `setTags`), ein leeres Rezept löscht es. Höchstens 60 Zutaten. `unit` nur aus `UNITS` in `repo.ts`
  (wie `UNITS` in `web/src/types.ts`), **kein „Stück“**: Gezähltes hat `unit = null`. `raw` ist die Originalzeile und bleibt
  immer erhalten, bei Handeingabe wird sie aus Menge/Einheit/Name gebildet. Die Rezeptspalten kommen nie mit dem Katalog
  (`DISH_COLS` in `repo.ts`, kein `SELECT *` auf `dish`). Im UI ist `RecipeSheet.svelte` die
  **Gericht-Ansicht** (Lesen zuerst): Ein Tipp auf ein Gericht in Liste oder Katalog öffnet sie (`openRecipe(dishId, entryId)`),
  nicht mehr das Bearbeiten-Blatt. Sie zeigt Bild, Portionen, Kategorien, Link, Listen-Notiz, Notiz, Zutaten und Zubereitung,
  unten „Jetzt kochen“ (nur wenn das Gericht in der aktuellen Liste steht, `openCook(entryId)` startet bei ihm),
  „Gericht bearbeiten“ (`DishSheet`) und „Rezept bearbeiten“ (Editor im selben Blatt). Rezept aus Link holen, Zutaten
  erkennen und vereinheitlichen stehen nur im Editor; ohne Rezept bietet die Ansicht „Rezept aus Link holen“ an.
  **Rezept beim Anlegen:** `POST /api/dishes` nimmt optional `recipe` (`recipeBody`, nur dort: nicht in `PATCH` und nicht
  beim Listeneintrag, dort fällt das Feld weg). `createDish` schreibt Gericht und Rezept in **einer** Transaktion
  (`writeRecipe` ohne eigene Transaktion, wie `insertDish`): ein ungültiges Rezept oder ein vergebener Titel hinterlässt
  nichts. Im Anlegen-Blatt steht der Editor (`RecipeEditor.svelte`, Felder ohne `<form>`; Prüfung in `collectRecipe`,
  `recipe-form.ts`, dieselbe wie im Rezept-Blatt) eingeklappt unter „Rezept (optional)“; ein Eingabefehler blockiert das
  Speichern und klappt ihn auf. Gespeicherte Gerichte bearbeitet man weiter nur über das Rezept-Blatt.
  **Entwurf im Anlegen-Blatt:** aus dem Text der Vorschau (`sourceText`), bevor es ein Gericht gibt, nur auf Knopfdruck
  „Zutaten erkennen“ (nie automatisch nach der Vorschau); vorhandene Eingaben ersetzt ein Entwurf erst nach zweitem Tippen.
  **Originaltext (Stufe 2):** `dish.source_text` (höchstens 10 000 Zeichen) und `source_truncated` sichern das Rezept so, wie es
  am Link steht, ohne LLM und ohne Deutung. Die Vorschau (`extractSource` in `preview.ts`, `sourceText`/`sourceTruncated` in
  `POST /api/preview`) liefert schema.org-Zutatenzeilen, Leerzeile, Schritte, Leerzeile, die Zeiten der Seite als eine Zeile
  („Vorbereitungszeit: 20 Min. · Koch-/Backzeit: … · Gesamtzeit: …“, Bezeichnungen von schema.org `prepTime`/`cookTime`/
  `totalTime`, ISO-8601-Dauer per `durationMinutes`, nur mit Zutaten oder Schritten), sonst die Instagram-Caption. Die
  Zeile steht im Text, damit die KI die Zeiten mit Textstelle übernimmt statt sie zu schätzen. Ein neues Gericht
  aus dem Link nimmt den Text mit (`source_text` in `POST /api/dishes`), bei einem gespeicherten Gericht holt ihn nur
  `POST /api/dishes/:id/source` (Link neu abrufen; ohne Fund `{reason}` und nichts ändert sich; im UI „Rezept aus Link holen“
  mit zweiter Bestätigung, wenn schon ein Text da ist). Er kommt mit `GET /api/dishes/:id/recipe`, nie mit dem Katalog, und
  `PUT …/recipe` lässt ihn unberührt.
  **Zutaten erkennen (Stufe 3):** `POST /api/recipe/draft {text}` (1–10 000 Zeichen) schickt den Text über `ha-ai.ts` an die
  bevorzugte AI-Task-Entität von HA und liefert einen **Entwurf** (wird nie gespeichert). Den Text schickt das Blatt (Anlegen-
  und Rezept-Blatt gleich): den Originaltext, den man unter „Text vor dem Erkennen bearbeiten“ nur für diesen Aufruf ändern
  kann (`aiText`, ein überschreibbares `$derived`, nie gespeichert; abgeglichen wird gegen den gesendeten Text). Die frühere
  Route am Gericht (`/api/dishes/:id/recipe/draft`) ist dafür entfallen. Die LLM-Antwort gilt als Nutzereingabe
  (`buildDraft` in `recipe-draft.ts`): Schema, Grenzen, Einheitenliste (Unbekanntes -> `unit` null, Rest in `note`),
  Aufräumen (Nummerierung der Schritte, `:` am Abschnittsende; Zwischenüberschriften der Zubereitung gibt das Modell als
  `## Überschrift` zurück, `buildDraft` streicht den Doppelpunkt). Das MCP-Tool liefert und nimmt die Überschriften als
  Einträge `## …` in `steps`, damit `get_recipe` -> `set_recipe` sie behält. Abgleich mit der Quelle (ohne Leerzeichen, Aufzählungszeichen,
  Emojis, Doppelpunkte, Groß-/Kleinschreibung bleibt): `raw` und `section_raw` (die Zwischenüberschrift im Original, `section` ist übersetzt) müssen wörtlich im Text stehen, sonst
  `verified: false` (im Editor rot markiert, bis man die Zeile ändert); `servings` gilt nur mit `servings_quote`, die im Text
  steht, und mit mindestens einer Zutat. **Zeiten** (06.12.2026) sind die bewusste Ausnahme von „nichts erfinden“: Fehlen
  sie im Text, schätzt das Modell `work_minutes`/`total_minutes`. Mit `work_quote`/`total_quote`, die im Text steht, gilt
  die Zeit als genannt, sonst setzt `buildDraft` `work_estimated`/`total_estimated` (eine Regel im Code, kein Urteil des
  Modells über sich selbst); Arbeitszeit über Gesamtzeit verwirft die Arbeitszeit. Der Editor zeigt „≈ von der KI
  geschätzt“, solange das Feld den Schätzwert enthält; gespeichert wird keine Markierung (am 06.12.2026 so entschieden). Weggelassene Zeilen lassen sich nicht automatisch prüfen: Der Editor zeigt den
  Originaltext im Entwurf aufgeklappt. `GET /api/recipe/status` (`{ai, reason}`: `disabled`, `no_entity`, `unreachable`)
  steuert, ob die UI den Knopf zeigt. Ohne Token ist `ai` nicht gesetzt: die Entwurfsroute gibt es dann nicht. Ablauf: 45 s
  Zeitlimit, kein Wiederholen, höchstens 2 parallele Entwürfe, Fehler -> 502 `ai failed` und im UI „Von Hand eintragen“.
  Das LLM hat keine Tools. Der Text geht an den in HA eingerichteten (evtl. Cloud-)Dienst: im README vermerkt.
  **Entität je Aufgabe:** Die HA-Voreinstellung gilt für alle `generate_data`-Aufrufe, nicht pro `task_name`. Die optionalen
  App-Optionen `ai_entity_recipe`, `ai_entity_titles` und `ai_entity_image` (Schema `match(^ai_task\.…)?`, bewusst nicht unter `options`,
  damit sie ungesetzt bleiben; `aiEntities` in `options.ts`) setzen `entity_id` für die jeweilige Aufgabe (`ai_entity_recipe` gilt auch für „Zutaten vereinheitlichen“), leer = keine
  `entity_id`. `status()` verlangt, dass jede gesetzte Entität existiert und nicht `unavailable` ist, sonst `no_entity` und
  eine Warnzeile `configured_entity_missing` mit dem Optionsnamen; ein Status für die ganze UI (ein Tippfehler schaltet alle
  KI-Funktionen ab, bewusst). Für Bilder hat HA eine eigene Voreinstellung (`gen_image_entity_id`). Optionen für künftige KI-Funktionen kommen erst mit dem jeweiligen Feature.
  **Zutaten vereinheitlichen** (Plan: `docs/plan-zutaten.md`): Der Prompt verlangt `name` in der **Grundform Singular**
  ohne Sorte und Zubereitung, dazu `plural` („2 rote Zwiebeln, gewürfelt“ -> Zwiebel / `plural` Zwiebeln / `note` rot /
  `prep` gewürfelt; `plural` null, wenn es keine Mehrzahl gibt, `pluralOf` verwirft eine gleichlautende) und hängt die schon
  verwendeten Namen an (`listIngredientNames` in `repo.ts`, gleiche `nameKey`-Form = ein Name, häufigste zuerst, höchstens
  `MAX_KNOWN_NAMES` = 300, mit `clip` begrenzt). **Anzeige** (`displayName` in `web/src/recipe.ts`): Plural bei Menge über
  1, bei Spanne und nach einer Einheit („3 Zwiebeln“, „200 g Zwiebeln“), sonst Singular („1 Zwiebel“, „Salz“); ohne
  `plural` immer `name`. Erlaubt sind zusätzlich die englischen Einheiten `FOREIGN_UNITS` (`units.ts`), die das Modell nicht
  selbst umrechnet: `buildDraft` rechnet sie per `convert` um (cup = US 236,588 ml; mit Eintrag in `CUP_GRAMS` nach g, sonst
  ml; tbsp/tsp -> EL/TL; oz/lb -> g; unter 20 ganzzahlig, darüber auf 5 gerundet). `raw` bleibt die Originalzeile, im
  Entwurf steht sie unter jeder Zeile („Original: …“). Die Einkaufsliste rät weiterhin nicht (keine Synonyme): gruppiert
  wird nach dem Singular, der Artikel heißt nach dem ersten vorhandenen Plural (`ShoppingItem.name`, `base` = Singular; ein
  offener Todo-Eintrag zählt mit beiden Formen, `isOnList`).
  **Pro Rezept vereinheitlichen:** Knopf „Zutaten vereinheitlichen“ in der Rezeptansicht (nur bei `ai: true` und
  vorhandenen Zutaten). `POST /api/dishes/:id/recipe/normalize` (schreibt nichts, höchstens 2 gleichzeitig, sonst 429; ohne
  Zutaten 400; Fehler 502) schickt die Zeilen des Rezepts (`aiItems`: `{i, name, plural, note, prep}`, `i` = Position) und
  die bekannten Namen an den KI-Task `meal_planner_normalize` (`normalize` in `ha-ai.ts`, Entität `ai_entity_recipe`,
  45 s). `buildChanges` (`ingredient-normalize.ts`) prüft die Antwort wie Nutzereingabe (Längen, Typen, unbekannte/doppelte
  `i` fallen weg, unveränderte Zeilen entfallen, eine weggelassene Zubereitung bleibt). Eine englische Einheit am Anfang der
  Notiz (so hat `buildDraft` sie früher gespeichert: „cups, gesiebt“, `splitUnitNote`) wird vorher abgetrennt und ist allein
  schon eine Änderung (`unit`). Das Rezeptblatt zeigt je Zeile „nachher“ und „vorher“, abwählbar, „übernehmen“ zweistufig.
  `POST /api/dishes/:id/recipe/normalize/apply` (höchstens 60 Änderungen) ändert in einer Transaktion nur Zeilen, die an
  ihrer Position noch die alten Werte haben (`normalizeRecipe` in `repo.ts`), rechnet die Einheit je Zeile ohne eigene
  Einheit um und lässt `pos`, `raw` und die Kochmodus-Haken unberührt (nicht über `setRecipe`); Antwort ist das Rezept.
  Kein Sammel-Umbau aller Rezepte per KI (am 23.10.2026 verworfen: zu unübersichtlich), kein Rückgängig. Bewusst erlaubt
  ist dagegen das Aufteilen einer Sammelzeile pro Name im Zutatenkatalog (ohne KI, mit Vorschau, siehe dort).
  **Sammelzeilen:** Bis v0.18.2 verlangte `PROMPT` „Jede Zutatenzeile übernehmen, auch "Salz & Pfeffer"“, so landeten
  Sammelzeilen als eine Zutat im Katalog. Jetzt gibt das Modell jede Zutat einzeln an, alle mit derselben Originalzeile
  als `raw` (der Abgleich mit dem Text bleibt dadurch gültig), ohne Menge, außer sie gehört eindeutig zu einer Zutat;
  „oder“ (Alternativen) wird nicht aufgeteilt. Nur gegen eine Fake-KI getestet. „Zutaten vereinheitlichen“ bleibt
  1 Zeile -> 1 Zeile.
  **Zutatensuche (Stufe 5):** `GET /api/dishes?ingredient=zucchini` liefert Gerichte, in deren Rezept eine Zutat (`dish_ingredient.name`)
  den Text enthält. Der Vergleich läuft in JS (`toLocaleLowerCase("de")`), weil SQLite-`LIKE` nur ASCII ohne Beachtung der
  Schreibweise vergleicht; `q` und `ingredient` zusammen verlangen beides. Der Katalog fragt ab zwei Zeichen (250 ms Pause) nach und zeigt Gerichte, deren
  Titel **oder** Zutat passt; schlägt die Anfrage fehl, bleibt die Titelsuche. Gesucht wird nur im strukturierten Rezept, nicht in `source_text`.
  Plural: `matchesIngredient` trifft auch, wenn der Name der Anfang der Suche ist und höchstens `MAX_PLURAL_SUFFIX` (2)
  Zeichen fehlen („zwiebeln“ -> Zwiebel, „eier“ -> Ei; hingenommen: „eis“ -> Ei). Gespeicherte Plurale werden als Teilstring
  mitdurchsucht („äpfel“ -> Apfel mit `plural` Äpfel). Für Zeilen ohne Plural hilft das Autocomplete: `GET /api/ingredients/names` füllt ein natives `<datalist>` am Suchfeld (einmal beim Öffnen des
  Katalogs geladen, Fehler still). Keine Fuzzy-Suche, keine Stemming-Bibliothek.
- **Kochmodus** (Stufe 7): Knopf „Kochen“ in der Kopfzeile der Liste öffnet `CookView.svelte`, eine Vollbild-Ansicht (kein Blatt) über der
  Shell mit **allen Einträgen der Liste** als Reiter (offene zuerst, fertige hinten, einmal beim Öffnen sortiert).
  Sie belegt einen History-Eintrag wie ein Blatt (`openCook` in `store.svelte.ts`, Sheet-Art `cook`; „Zurück“ verlässt den
  Kochmodus). Keine größere Schrift, kein Sammelreiter, keine Timer. `GET /api/plans/:id/cook` liefert beim Öffnen alle Rezepte
  samt Haken und Listen-Notiz in einem Abruf (Wechsel zwischen Reitern lädt nichts). **Haken sind zwischen Handys geteilt:**
  Tabelle `cook_check` (`entry_id`, `kind` `ingredient`/`step`, `idx`), gehört zum Listeneintrag, also beginnt jede Liste bei
  null; Index = Position der Zutat bzw. Nummer des Schritts (nicht leere Zeilen ohne `## `-Überschriften, `stepLines` in
  `repo.ts` und `recipe.ts`, beide müssen gleich zählen; angezeigt wird je Abschnitt ab 1). `PUT /api/entries/:id/checks {kind, idx, checked}` **setzt oder entfernt** (kein Umschalten:
  zwei Handys heben sich so nicht gegenseitig auf; idempotent); ein neuer Haken muss auf eine vorhandene Zutat/einen Schritt
  zeigen (sonst 400), kein HA-Event. `PUT …/recipe` löscht die Haken aller Einträge des Gerichts (die Indizes passten sonst
  nicht mehr). **Abgleich durch Abfragen:** solange der Kochmodus offen und die Seite sichtbar ist, holt jedes Handy alle
  4 s `GET /api/plans/:id/checks` (nur `done` und Haken pro Eintrag); Haken mit laufender Anfrage werden dabei nicht
  überschrieben, ein verpasster Abruf bleibt still. Bewusst nicht SSE/WebSocket: ob HA-Ingress lange Verbindungen
  zuverlässig durchreicht, ist ungeprüft. „Fertig“ (zweistufig) hakt den Eintrag über das bestehende `PATCH …/entries/:id`
  ab (löst `entry_done` aus), die Haken bleiben. Wake Lock (`navigator.wakeLock`) wird gehalten, wenn der Browser ihn kennt,
  sonst still ohne; nach dem Zurückkehren in die Seite neu angefordert. **Nicht am echten System geprüft:** Wake Lock in der
  Companion-App im Ingress-iframe und der Abgleich zwischen zwei echten Handys.
- **Einkaufsliste** (Entscheidungen vom 13.10.2026): Einkaufswagen-Knopf in der Kopfzeile (nur wenn
  `GET /api/shopping/status` mindestens eine Todo-Liste meldet) öffnet `ShoppingSheet.svelte` (`openShopping`, Sheet-Art
  `shopping`). Ziel ist eine **HA-Todo-Entität** (Bring über die HA-Integration, keine Bring-Zugangsdaten in der App), über
  `ha-todo.ts` und den Supervisor. Als Listen gelten `todo.*`-Entitäten, die nicht `unavailable` sind und `CREATE_TODO_ITEM`
  (1) können; `SET_DESCRIPTION_ON_ITEM` (64) entscheidet, ob die Menge als `description` (Bring: Spezifikation) oder als
  „Name (Menge)“ geht (HA lehnt `description` sonst ab, auch leer). Die zuletzt genutzte Liste merkt `setting`
  (`shopping_list_entity`), für alle Handys gleich. `GET /api/plans/:id/shopping?entries=1,2&list=todo.x` liefert die Einträge
  (`selected`, `has_recipe`), die Artikel und `list_error`; ohne `entries` gelten die offenen Einträge, `entries=` ist keiner.
  **Zusammenfassen** (`buildShoppingList` in `shopping.ts`): ein Eintrag pro **Name und Hinweis** (`dish_ingredient.note`;
  `nameKey`: Leerraum zusammengezogen, `toLocaleLowerCase("de")`), erste Schreibweise gilt; Mengen je Einheit addiert, kg->g
  und l->ml, ab 1000 wieder kg/l; Spannen addieren die Obergrenze (sonst `amount`); andere Einheiten mit „ + “; ohne Menge
  kein Mengenteil. Keine Synonyme. **Der Hinweis steht in der Beschreibung** („Macadamia, 50 g“, der Artikelname bleibt
  „Nüsse“) und **trennt Einträge**: Nüsse (Macadamia) und Nüsse (Walnuss) sind zwei Einträge mit gleichem Namen (die
  Todo-Liste erlaubt das) und werden nicht addiert, sonst wüsste man bei „100 g Nüsse“ nicht, wie viel von welcher Sorte.
  Einkaufs- und Zubereitungshinweise („fein gehackt“) lassen sich nicht trennen, deshalb zählen alle. Der Name allein ist
  nicht eindeutig, die UI nutzt `key` (Name + Hinweis). Die Beschreibung ist auf `MAX_SPEC_LENGTH` (200) gekürzt (`clip`),
  dieselbe Grenze gilt beim Senden.
  **Schon auf der Liste:** `todo.get_items` (`needs_action`, mit Beschreibung) vorher lesen; gleiche Namen sind `on_list` und im UI
  abgewählt, bei Einträgen **mit Hinweis** nur, wenn die Beschreibung eines gleichnamigen offenen Eintrags den Hinweis enthält
  (`isOnList` in `app.ts`, die Menge wird nicht verglichen, sie ändert sich mit der Liste);
  vorhandene Artikel werden nie geändert (Bring würde die Spezifikation überschreiben). Schlägt das Lesen fehl, gibt es die
  Liste trotzdem (`list_error`). `POST /api/shopping/send {list, items}` (höchstens 200, `name` ≤ 80, `spec` ≤ 200) prüft die
  Liste gegen HA, sendet nacheinander je ein `todo.add_item` und **bricht beim ersten Fehler ab** (`{added, failed, reason}`);
  höchstens ein Senden gleichzeitig (sonst 429). Es wird nicht gespeichert, was gesendet wurde, und kein HA-Event gefeuert.
  **Fortschritt:** `GET /api/shopping/progress` (`{progress: {added, total} | null}`, nur im Speicher) sagt, wie weit das
  laufende Senden ist; das Blatt fragt alle 500 ms und zeigt statt des Knopfs einen Balken, auch wenn es erst während des
  Sendens geöffnet wird (der Server sendet nach dem Schließen weiter). Bewusst kein Streaming: der HA-Ingress komprimiert
  gestreamte Text-Antworten, kleine Meldungen kämen vermutlich verspätet an.
  Fehler-Bodies von `add_item` kommen nicht ins Log (Bring wiederholt darin den Artikelnamen).
  **Vorrat:** Jeder Artikel hat `pantry` (aus dem Zutatenkatalog, über `nameKey(base)`, die Sorte zählt nicht). Das Blatt
  zeigt diese Artikel eingeklappt unter „Haben wir immer (N)“, nicht angehakt; `on_list` bleibt als Hinweis. `buildShoppingList`
  bleibt rein, `pantry` setzt die Route.
- **Zutatenkatalog** (Entscheidungen vom 20./21.11.2026: Vorrat, Kategorien, Aufteilen, Umbenennen gebaut;
  Synonyme verworfen, Umbenennen/Zusammenführen ersetzt sie): Eine
  Zutat ist ein `nameKey`, die Notiz (Sorte) gehört nicht dazu. Tabelle `ingredient` (`key` = `nameKey`, `name`, `pantry`):
  eine Zeile nur für Namen, die von Hand angelegt wurden oder eine Angabe haben; Namen, die nur in Rezepten stehen, haben
  keine. `listIngredients` (`repo.ts`) vereinigt beides (`dishes` = Zahl der Gerichte, 0 = in keinem Rezept), die
  Katalog-Schreibweise gewinnt. `GET/POST/PATCH /api/ingredients` (Key im Body, Namen haben Leerzeichen und Umlaute),
  `POST /api/ingredients/reset` (verwendete Zutat: Zeile weg; von Hand angelegte: Angaben aus, Zeile bleibt),
  `POST /api/ingredients/delete` (nur ohne Rezept, sonst 409 `ingredient in use`; Anlegen eines bekannten Namens 409
  `ingredient exists`). Von Hand angelegte Namen gehen mit an die KI (`listIngredientNames`, hinter den verwendeten).
  Im UI ein dritter Reiter „Zutaten“ (`IngredientsView.svelte`): Suche (Enter oder „„X“ als Zutat anlegen“), Filter
  „Haben wir immer“, Haken je Zeile setzt den Vorrat sofort (bei Fehler zurück), Tippen auf den Namen zeigt „Löschen“ bzw.
  „Angaben zurücksetzen“ (zweistufig). Markiert wird nur dort, nicht in der Einkaufsliste.
  **Gerichte einer Zutat** (21.11.2026): Beim Aufklappen einer verwendeten Zutat lädt der Reiter
  `POST /api/ingredients/dishes {key}` (`ingredientDishes`: Gerichte mit genau diesem `nameKey`, nach Titel, je Gericht
  die passenden Zeilen als `raw`) und zeigt sie unter „Verwendet in“ als Karten wie die Rezept-Karte (`.row-card`);
  ein Tipp öffnet das Rezept-Blatt (`openRecipe`). Bewusst nicht die Katalog-Textsuche (die findet bei „Salz“ auch
  „Meersalz“). Neu geladen wird beim nächsten Aufklappen, nicht nach dem Schließen des Rezepts.
  **Kategorien** (Migration v13): `ingredient.category`, eine je Zutat, frei getippt (höchstens 30 Zeichen wie die
  Kategorien der Gerichte); eine andere Schreibweise einer verwendeten Kategorie übernimmt deren Schreibweise
  („gewürz“ -> „Gewürz“). Die Kategorienliste ist die Menge der verwendeten Werte (`listIngredientCategories`,
  `GET /api/ingredient-categories`). Eine ganze Kategorie kann Vorrat sein: Tabelle `ingredient_category` (`key` =
  `nameKey` der Kategorie, `pantry`), `PATCH /api/ingredient-categories {key, pantry}` (nur verwendete, sonst 404).
  **Vorrat gilt, wenn die Zutat selbst oder ihre Kategorie markiert ist** (`pantryKeys`, damit auch in der Einkaufsliste);
  einzelne Zutaten lassen sich bewusst nicht aus einer Vorrat-Kategorie herausnehmen (`category_pantry`, im UI ist der
  Haken dann fest). Verschwindet die letzte Zutat einer Kategorie, verschwindet auch ihre Vorrat-Markierung
  (`pruneCategories` nach jeder Änderung). `PATCH /api/ingredients {key, pantry?, category?}`: fehlt = unverändert,
  `""`/`null` entfernt die Kategorie, beides fehlt -> 400. Zurücksetzen löscht auch die Kategorie; Umbenennen nimmt sie
  mit, wenn das Ziel keine hat; Aufteilen lässt die Teile ohne Kategorie. Im Reiter: Kategorie-Chips hinter „Haben wir
  immer“ filtern, bei gewählter Kategorie ein Schalter „Alles aus „X“ haben wir immer“; das Kategoriefeld (mit
  `<datalist>`) steht im aufgeklappten Bereich jeder Zutat und speichert bei `change`.
  **Aufteilen** (Entscheidungen vom 21.11.2026): Jede verwendete Zutat hat „Aufteilen …“ (Blatt `IngredientSplitSheet`,
  Sheet-Art `split`, `openSplit`). `POST /api/ingredients/split/preview {key}` liefert Name, betroffene Gerichte und
  `suggestParts` (`ingredient-split.ts`: getrennt an „,“ „&“ „+“ „und“, nicht an „oder“); im Blatt sind die Teile
  editierbar, je Teil Name und optionale Sorte. `POST /api/ingredients/split {key, parts}` (2–10 Teile, keiner mit dem
  Namen der Zeile, sonst 400) ersetzt in **allen** Rezepten mit diesem `nameKey` die Zeile an Ort und Stelle
  (`splitLines`): Teile ohne Menge, Einheit, Mehrzahl und Zubereitung, `section` und `raw` von der Zeile; ein Teil
  entfällt, wenn das Rezept schon eine Zeile mit gleichem Namen, gleicher Sorte und gleichem Abschnitt hat. Eine
  Transaktion (`splitIngredient`, schreibt nur die Zutatenzeilen über `writeIngredients`), löscht die Zutaten-Haken des
  Kochmodus der betroffenen Gerichte (Positionen verschieben sich, Schritt-Haken bleiben) und die Katalogzeile der
  Sammelzutat. „Aufteilen“ zweistufig, kein Rückgängig. Danach lädt der Reiter neu (`app.ingredientsRevision`).
  **Umbenennen/Zusammenführen** (21.11.2026): „Umbenennen …“ (Blatt `IngredientRenameSheet`, Sheet-Art `rename`,
  `openRename`). `POST /api/ingredients/rename/preview {key, name}` liefert Quelle (Name, erste Mehrzahl, Vorrat), Ziel
  (eine bekannte Zutat mit dem `nameKey` des neuen Namens, sonst `null` = reines Umbenennen), betroffene Gerichte und die
  vorhandenen Sorten; das Blatt fragt sie nach jeder Tipppause neu ab und füllt Mehrzahl und Vorrat nur vor, wenn sich das
  Ziel ändert (Vorrat: Ziel oder Quelle markiert), Unterschiede stehen als Hinweis dabei. `POST /api/ingredients/rename
  {key, name, plural, note, pantry}` ändert in einer Transaktion (`renameIngredient`) alle Zeilen der Quelle **und** des
  Ziels: Name und Mehrzahl; die Sorte nur in Quellzeilen ohne Sorte (`COALESCE`); Position, Menge, Zubereitung und `raw`
  bleiben, Kochmodus-Haken auch. Katalog: Quellzeile weg, Zielzeile mit Schreibweise und Vorrat gesetzt. Gleiche
  Schreibweise -> 400 `name unchanged` (`InvalidInputError`), andere Schreibweise desselben Namens ist erlaubt. Doppelte
  Zeilen nach dem Zusammenführen (Knoblauchzehe und Knoblauch im selben Rezept) bleiben: Mengen könnten verschieden sein.
- **Rezepte teilen** (Entscheidungen vom 27.11.2026): Austausch zwischen zwei Installationen **per Datei**, keine
  Verbindung zwischen den Instanzen und kein neuer Port. Es ist ein Kopieren, kein gemeinsamer Katalog.
  **Format** `{format: "essensplanung-dishes", version: 1, exported_at, dishes: [{title, url, note, tags, source_text,
  source_truncated, recipe}]}`; `recipe` wie `recipeBody` oder `null`, **kein Bild** (ein Dateiname nützt der anderen
  Instanz nichts). Geprüft mit `shareFile` in `app.ts` (aus `dishBody`/`recipeBody`, also dieselben Grenzen und die
  `http(s)`-Regel), höchstens `MAX_SHARED_DISHES` (500), Body höchstens `MAX_SHARE_BYTES` (25 MB, sonst 413). Die Datei
  kommt von fremden Instanzen: Vertrauensgrenze. Anderes `format` oder andere `version` -> 400 `unsupported file`
  (UI: „Bitte die App aktualisieren“), sonst 400 `invalid file`. Das Format nur abwärtskompatibel erweitern.
  `docs/dish-export.schema.json` ist **erzeugt** (`npm run schema`, `z.toJSONSchema(shareFile, {io: "input"})`), nie von
  Hand ändern; `dish-share-schema.test.ts` schlägt fehl, wenn die Datei nicht zum Code passt. Regeln, die zod nur in Code
  prüft (`http(s)`, `amount_max >= amount`), stehen nicht im Schema.
  **Routen:** `POST /api/dishes/export {ids, notes}` (`notes: false` -> `note: null`), `POST /api/dishes/import/preview`
  (Body = Datei, schreibt nichts; je Gericht `exists` und `title_taken`), `POST
  /api/dishes/import {file, tags, actions: [{index, action: "new"|"replace", title?}]}`; Gerichte ohne Aktion werden
  übersprungen. **Abgleich über den Link** (28.11.2026: gleiche Titel bedeuten zwischen zwei Haushalten oft verschiedene
  Rezepte): `findMatch` (`repo.ts`) sucht ein Gericht mit gleichem `linkKey` (ohne `#Anker`, `/` am Ende und
  Tracking-Parameter `TRACKING_PARAMS`/`utm_*`, übrige Parameter sortiert; Vergleich in JS, erstes nach ID), nur ohne Link
  über den Titel (`findDishByTitle`, ohne Groß-/Kleinschreibung). Kein Treffer, aber der Titel ist vergeben ->
  `title_taken`: das Blatt legt es neu an, vorbelegt als „<Titel> (n)“ (die Titel bleiben in der DB eindeutig).
  `importDishes` (`repo.ts`) ist **eine Transaktion**: ein vergebener Titel bei `new` -> 409, nichts
  geschrieben. **Ersetzen** trifft das Gericht aus `findMatch` (kein Treffer -> 404) und behält dessen Titel und Link;
  Notiz, Originaltext und Rezept übernimmt es nur, wenn die Datei sie hat (Leeres löscht nichts), **vereinigt** die Kategorien (nur mit `tags: true`), behält das Bild; `writeRecipe` löscht wie immer die
  Kochmodus-Haken. Antwort `{created, replaced, skipped, needs_image: [{id, url}]}`: Gerichte mit Link und ohne Bild.
  Kein HA-Event (Katalog-Änderungen feuern nichts), kein MCP-Tool, Zutatennamen 1:1 (Aufräumen über Umbenennen).
  **UI:** Im Katalog „Teilen …“ (Auswahlmodus: Haken je Zeile, „Alle (n)“ wählt die angezeigten, also Suche und
  Kategorie-Chip; Schalter „Notizen mitschicken“, an) und „Importieren …“ (verstecktes `<input type="file">`, `JSON.parse`
  im Browser, dann `ImportSheet`, Sheet-Art `import`, `openImport`). Teilen: `navigator.share({files})`, wenn
  `navigator.canShare` die Datei nimmt, sonst Download per Blob-URL. Das Blatt zeigt je Gericht ohne Konflikt einen Haken
  (an), mit Konflikt Überspringen (Standard) / Ersetzen / Unter anderem Titel (vorbelegt „<Titel> (n)“, n = nächste freie
  Zahl), dazu „Kategorien übernehmen“ (an); mit Ersetzen ist „Importieren“ zweistufig. **Danach holt das Blatt die Bilder**
  für `needs_image` nacheinander über die vorhandenen Routen `POST api/preview` und `PATCH api/dishes/:id`, Fehler werden
  übersprungen, Schließen des Blatts beendet das (keine Warteschlange im Server). Bewusst nicht: Synchronisation, Bilder in
  der Datei, Zutatenkatalog (Vorrat, Kategorien der Zutaten), Herkunfts-Kategorie, Abgleich der Zutatennamen.
- Ein Gericht kann pro Zeitraum nur einmal vorkommen. Der Titel ist im Katalog eindeutig (ohne Groß-/Kleinschreibung).
  Ein Eintrag per Titel (API) legt das Gericht an oder verwendet ein vorhandenes wieder.
- **Neues Gericht anlegen:** In der Hinzufügen-Leiste der Liste öffnen ein neuer Name („„X“ neu anlegen …“, Enter) und ein
  Link das Anlegen-Blatt; nur ein exakter Katalogtreffer (Enter) oder ein Vorschlag kommt direkt in die Liste. Im Blatt
  entscheidet der Schalter „In diese Liste aufnehmen“ (über „Speichern“, nur wenn eine Liste gewählt ist), Startwert an
  aus der Liste, aus aus dem Katalog („Neues Gericht“). Ziel ist die gewählte Liste. Ohne Listeneintrag zeigt die
  Listen-Ansicht danach die Info „„X“ im Katalog gespeichert“. Löschen eines Gerichts, das noch
  in einer Liste steht, ist absichtlich gesperrt (409).
- **Zwei Notizen, bewusst getrennt:** `dish.note` gilt für das Gericht überall (im Bearbeiten-Blatt, dort „Notiz zum
  Gericht (gilt überall)“), `plan_entry.note` nur für dieses Gericht in genau dieser Liste. Die Listen-Notiz hat ein eigenes
  Feld „Notiz für diese Liste“ im Bearbeiten-Blatt (nur wenn das Blatt aus der Liste geöffnet wurde, nicht aus dem Katalog)
  und steht in der Liste unter dem Titel, auf zwei Zeilen gekürzt. Sie wird nicht in andere Listen übernommen und
  verschwindet mit dem Eintrag. Setzen/Löschen per `PATCH /api/entries/:id` (`note`: Text, `""` oder `null` löscht, fehlt =
  unverändert); das Blatt schickt das nur, wenn sich die Notiz geändert hat.
- **Aufbau der Oberfläche:** Kopfzeile mit Listenname (öffnet das Zeitraum-Blatt) und „Kochen“, darunter eine Fortschrittszeile
  mit Ring (`ListView`); „Liste | Katalog | Zutaten“ ist eine Tab-Leiste mit Symbolen am unteren Rand (Schwebeknopf und Hinzufügen-Leiste sitzen darüber).
  Das Bearbeiten-Blatt ist in Gruppen gegliedert (Titel/Link, Rezept-Karte, Notizen, Kategorien), „Speichern“ klebt unten,
  Entfernen/Löschen stehen als leise Textknöpfe darunter. Im Kochmodus klebt „Fertig“ unten; Zutaten und Schritte stehen dort
  je in einer Karte mit Trennlinien, ebenso die Artikel der Einkaufsliste (eine Karte statt einer pro Artikel).
  Die Gerichte der Einkaufsliste wählt man in einem zweiten `<dialog>` über dem Blatt (Knopf „Gerichte“ mit „N von M“), nicht
  mit Chips in einer Zeile: die ließ sich mit der Maus nicht seitwärts scrollen. Teile eines Blatts schrumpfen nicht
  (`.sheet > *`), sonst quetscht ein Teil mit `overflow: hidden` seine Zeilen weg und das Blatt scrollt nicht.
  **Meldungen** sind ein Toast oben (`Toast.svelte`, `app.toast` mit `showError`/`showInfo`/`clearToast` in
  `store.svelte.ts`, nie `app.toast` direkt setzen): Fehler bleiben bis „OK“, Infos verschwinden nach `INFO_TOAST_MS`.
  Oben, weil unten Hinzufügen-Leiste, klebendes „Speichern“ und die Tastatur liegen. Ein offenes Blatt ist ein modales
  `<dialog>` im Top Layer und würde den Toast der Shell verdecken, deshalb zeigt `Sheet.svelte` ihn selbst; die Shell
  nur ohne Blatt und im Kochmodus (kein Dialog, Toast liegt per `z-index` darüber). Keine Popover-API (in der
  Companion-App ungeprüft). Eingabeprobleme eines Formulars bleiben inline über „Speichern“.
- **Zeilen in der Liste bleiben schlank** (auf 360 px Breite ist es sonst zu eng): Vorschaubild (56 px), Titel mit Notiz und
  Kategorien als Pills darunter, dann ein Link-Symbol ohne Domainnamen und am Ende der runde Abhak-Kreis (Daumennähe).
  Zeilen und Formulargruppen sind Karten mit `--card-shadow` statt Rahmen. Keine weiteren Buttons in der Zeile, Bearbeiten läuft
  über Tippen auf den Titel (Gericht-Ansicht, darin „Gericht bearbeiten“). Lange Wörter im Titel brechen um (`overflow-wrap: anywhere`).
- **Kategorien** sind frei wählbare Tags pro Gericht (beliebig viele, seit 27.11.2026 ohne Obergrenze, damit das
  Zusammenführen beim Import nie scheitert; je höchstens 30 Zeichen). Es gibt keine Tag-Tabelle: Die
  Liste der Kategorien ist die Menge der verwendeten Werte, eine Kategorie verschwindet mit ihrem letzten Gericht. Groß-/
  Kleinschreibung ist egal, die zuerst verwendete Schreibweise gilt (`setTags` in `repo.ts`). Ein Update ersetzt die Tags,
  fehlt `tags`, bleiben sie unverändert. Im Katalog filtern Chips nach genau einer Kategorie, ein neues Gericht übernimmt
  die aktive. Snacks sind normale Einträge (Kategorie „Snack“), keine eigene Art. Umbenennen/Zusammenführen von
  Kategorien gibt es bewusst nicht.
- SQLite `NOCASE` gilt nur für ASCII. Für die Anzeige-Sortierung (Umlaute) wird im Frontend `localeCompare("de")` genutzt.
  A–Z-Listen (Katalog, Zutaten) gruppieren über `groupByInitial` (`web/src/util.ts`): Umlaute zählen zum Grundbuchstaben
  („Öl“ unter O). Nach dem rohen ersten Zeichen ergab „Obst, Öl, Orange“ die Gruppen O, Ö, O, also doppelte Schlüssel im
  `{#each}`, und Svelte bricht im Production-Build das Rendern ab (Liste leer, kein Toast; v0.18.1).
- `createDish` und `updateDish` sind je eine Transaktion. `addEntry` legt Gerichte über `insertDish` (ohne eigene
  Transaktion) an, weil es selbst in einer läuft: SQLite kennt keine verschachtelten `BEGIN`.
- Optionale Textfelder in der API: `""` und `null` löschen das Feld (`optional()` in `app.ts`, der Zweig für `""` muss
  vor dem String-Schema stehen, sonst wird `""` selbst akzeptiert).
- **Anmeldung:** die App nur über HA-Ingress. Keine eigene Nutzerverwaltung, keine installierbare PWA und kein
  Web Share Target (beides bräuchte einen eigenen Origin, Ingress läuft im iframe unter dem HA-Origin). Einzige Ausnahme
  ist der optionale MCP-Server (OAuth über HA, siehe „MCP-Server“).
  Der HA-Nutzer (`X-Remote-User-*`) ist rein informativ (`/api/me`), die Liste ist gemeinsam.
- **Links:** nur `http(s)` (Server prüft, sonst 400).
- **Link-Vorschau:** `POST api/preview {url}` ruft die Seite serverseitig ab und liefert `{title, image, reason}`. Der Titel
  kommt aus dem schema.org-Rezept (sauberster Name), sonst `og:title` (ohne Seitennamen-Suffix), sonst `<title>`. Das Bild
  kommt aus `og:image`, sonst aus dem Rezept. Login- und Bot-Prüfseiten („Login • Instagram“, „Just a moment...“) ergeben
  keinen Titel. Eine Vorschau darf nie etwas blockieren: jeder Fehler wird zu `{title: null, image: null, reason}`,
  der Nutzer trägt den Titel dann selbst ein. Ein getippter Titel wird nie überschrieben.
- **Titelvorschläge** (`titleSuggestions` der Vorschau plus KI): Die Vorschau liefert höchstens **zwei Regelvorschläge**, den
  besten aus `suggestTitles` (`title-suggest.ts`, erste sinnvolle Caption-Zeile; der Link-Slug zählt nur, wenn es keine
  erste Zeile gibt) und immer den Originaltitel. Dazu kommen höchstens **zwei KI-Titel**: Das Bearbeiten-Blatt ruft nach
  **jeder** Vorschau (Einfügen, Linkänderung, Knopf) `POST /api/title-suggestions {title, text, lang}` auf, nie vorher und
  nie blockierend. `text` ist `sourceText`, sonst der Titel; `lang` ist `navigator.language`. Solange die Antwort aussteht,
  zeigt das Blatt zwei Platzhalter mit „KI“-Kennzeichen, bei Fehler oder Zeitüberschreitung verschwinden sie still. Der
  Titel im Feld wird dadurch nie ersetzt, man tippt einen Chip an. Die Platzhalter gibt es nur, wenn
  `GET /api/recipe/status` `ai: true` meldet; ohne AI-Task-Entität (oder ohne Token) gibt es die Route nicht.
  `titles()` in `ha-ai.ts` (eigener `task_name` `meal_planner_title`, 15 s Zeitlimit, ein Textfeld, ein Titel pro Zeile) wie
  beim Rezept über den Supervisor, ohne Tools. Die Antwort gilt als Nutzereingabe (`cleanAiTitles`): Nummerierung, Anführungs-
  zeichen, Emojis und Hashtags weg, höchstens 80 Zeichen und 2 Titel, Duplikate ohne Groß-/Kleinschreibung weg, Zeilen
  ohne Buchstaben oder nur mit Link fallen heraus. Anders als bei den Zutaten gibt es **keinen Abgleich mit dem Quelltext**: Ein
  guter Titel verdichtet, er steht selten wörtlich im Text. Geschützt ist man dadurch, dass der Titel nur als Chip erscheint und
  man ihn selbst wählt. **Sprache:** nur der von `languageName()` (`Intl.DisplayNames`) erzeugte Name gelangt in den Prompt, nie
  der Code vom Client; als `lang` gilt nur ein schlichter Sprachcode, sonst Deutsch. Die Titel folgen der Browsersprache, nicht
  der HA-Sprache (`/api/config` liefert laut Doku kein `language`-Feld, nicht am System geprüft). Die Rezepterkennung liefert
  Zutaten, Abschnitte und Schritte auf Deutsch (englische Quellen werden übersetzt); nur `raw` und `section_raw` bleiben im
  Original, weil der Abgleich sie braucht. Vor dem Senden entfernt `stripEmoji` (`text.ts`) Emojis aus Text und Titel: auf
  Verdacht, weil ein Cloud-Modell bei Emoji-reichen Captions abbrach, die Ursache ist ohne Log nicht belegt. Höchstens 2 parallele
  Anfragen (sonst 429). **Datenschutz:** Anders als „Zutaten erkennen“ läuft das automatisch: Jede Vorschau schickt Seitentitel
  und Text (höchstens 10 000 Zeichen) an den in HA eingerichteten (evtl. Cloud-)Dienst: im README vermerkt.
- **Bilder** lädt der Server einmal herunter und speichert sie unter `/data/images/<hash>.<ext>` (max. 3 MB, kein SVG,
  Typ nach den Datei-Bytes). Nie fremde Bild-URLs im Frontend einbinden (Adressen, besonders bei Instagram, laufen ab,
  und der Browser würde Drittserver anfragen). Nicht mehr verwendete Dateien räumt `ImageStore.sweep` auf (Dateien unter
  einer Stunde bleiben, damit Vorschauen vor dem Speichern nicht verschwinden).
  **Eigene Bilder:** `POST /api/images` nimmt ein Foto als rohen Body (höchstens `MAX_IMAGE_BYTES` per `bodyLimit` aus Hono,
  sonst 413; Typ nach den Bytes, sonst 400) und speichert nur die Datei, das Gericht bekommt sie beim Speichern über sein
  `image`-Feld (unbenutzt räumt `sweep` sie weg). Das Frontend verkleinert vorher im Browser (`shrinkImage` in
  `web/src/image-resize.ts`, Canvas ohne Bibliothek, längste Seite `MAX_IMAGE_EDGE` = 1600 px, JPEG; kleine JPEG/PNG/WebP
  gehen unverändert). Der Server verkleinert nie. Im Bearbeiten-Blatt „Foto wählen“ (verstecktes `<input type="file">`).
  **KI-Bild:** `POST /api/images/generate {title, dish_id?}` (nur mit AI und Bildspeicher; Titel aus dem Blatt, damit es
  auch für neue Gerichte geht; mit `dish_id` die Zutatennamen des gespeicherten Rezepts) ruft `image()` in `ha-ai.ts`:
  `ai_task.generate_image` (`task_name` `meal_planner_image`, `IMAGE_PROMPT`, 60 s für Erzeugen und Laden zusammen,
  höchstens 1 gleichzeitig, sonst 429; Fehler 502). HA antwortet mit einem signierten Pfad (`/ai_task/image/…?authSig=…`,
  eine Stunde gültig), der nicht unter `/api/` liegt: der Supervisor-Proxy reicht ihn nicht durch, deshalb lädt `ha-ai.ts`
  ihn direkt von Core (`CORE_DIRECT_URL` = `http://homeassistant:8123` in `ha-core.ts`), ohne Token (die Signatur
  autorisiert). Nur ein relativer Pfad wird akzeptiert (nie ein fremder Host), höchstens `MAX_GENERATED_IMAGE_BYTES`
  (10 MB, weil KI-PNGs groß sind und der Server nicht verkleinert). `status()` meldet `image`, wenn die gesetzte (sonst
  irgendeine) `ai_task`-Entität `GENERATE_IMAGE` (Bit 4 in `supported_features`) kann; nur dann zeigt das Blatt
  „Bild erzeugen“. Ein vorhandenes Bild wird erst nach zweitem Tippen ersetzt.
- **MCP-Server** (optional, Entscheidungen vom 08.11.2026, Vorbild garmin-insights): eigener Listener auf `MCP_PORT`
  (8101, `mcp-listener.ts`), **der Port bestimmt den Modus**, nie Header. Er startet nur mit der App-Option `mcp_app_url`
  (öffentliche Adresse hinter dem TLS-Reverse-Proxy des Nutzers) und einer HA-Adresse (`mcp_ha_url`, sonst `external_url`
  aus `GET /api/config` über den Supervisor, `auth/ha-url.ts`); sonst Warnzeile `mcp_disabled`. In `config.yaml` steht
  `8101/tcp: null` (Host-Port zu, bis der Nutzer ihn setzt). Dort gibt es nur `POST/GET /mcp` und
  `/.well-known/oauth-protected-resource[/mcp]` (RFC 9728, `authorization_servers` = HA, CORS offen), alles andere ist 404:
  keine `/api`, kein Frontend, keine Bilder, `X-Remote-User-*` wird nie gelesen.
  **Nur HA-OAuth, keine eigenen Tokens:** HA ist Authorization Server, die App nur Resource Server (stellt nichts aus,
  speichert nichts). `requireBearerAuth` aus dem SDK prüft das Bearer-Token über `auth/ha-token.ts` (WebSocket
  `auth/current_user` an `ws://homeassistant:8123/api/websocket`, Cache nach `sha256(token)` ≤ 60 s und ≤ `exp`, abgelaufene
  ohne Anfrage abgelehnt); 401 trägt `resource_metadata`. **Jedes gültige Token eines echten Nutzers gilt** (HA-Tokens haben
  keine Audience, im README offen benannt), System-User nicht; HA nicht erreichbar = 5xx, nie anonym. Kein Drosseln
  falscher Tokens (hinter einem Reverse-Proxy hätten alle Clients dieselbe Adresse). Mindestversion HA 2026.10.1
  (`homeassistant:` in `config.yaml`: PKCE, Client-ID-Metadaten, Loopback-Weiterleitungen), gilt für das ganze Add-on.
  **Tools** (`mcp.ts`, englisch, `outputSchema` + `structuredContent` + gleicher JSON-Text): lesen `list_plans`, `get_plan`
  (ohne ID aktuelle, sonst nächste Liste), `search_dishes` (Titel, Zutat, Kategorie), `get_recipe` (`source_text` nur mit
  `include_source`), `list_ingredients` (Zutatenkatalog mit Kategorie, `pantry` inklusive Kategorie, `pantry_only`;
  Pflege nur in der App); schreiben `create_plan`, `update_plan`, `add_to_plan`, `update_plan_entry`, `remove_from_plan`,
  `create_dish`, `update_dish`, `set_recipe` (ersetzt alles wie `PUT …/recipe`, Schritte als Liste). Eingaben sind schlicht
  und beschrieben, danach prüfen dieselben zod-Schemas wie die API (`dishBody`, `planPatch`, `recipeBody` … aus `app.ts`), Grenzen
  stehen also nur dort. `NotFoundError`/`ConflictError`/zod-Fehler werden zu `isError` mit Text. Änderungen feuern dieselben
  HA-Events wie die UI (`entryEvent`/`planUpdatedEvent` in `ha-notify.ts`, beide Wege nutzen sie), `user` aus dem Token
  (`display_name` = HA-`name`, `name` null: `current_user` kennt keinen Login-Namen). Bewusst nicht: Liste/Gericht löschen,
  Bilder, KI-Funktionen, Einkaufsliste, Prompts/Ressourcen. Neue Tools brauchen ein Ausgabe-Schema und beschriebene Eingaben
  (ein Test prüft das) und den passenden `readOnlyHint`. **Das MCP-SDK ist exakt gepinnt** (`@modelcontextprotocol/server`,
  Dev: `client`, 2.4.0, wie garmin-insights); Updates bewusst und einzeln.
- **Instagram:** Der Abruf ist der allgemeine (`fetchLimited`) mit dem Bot-User-Agent `EssensplanungBot`, **nicht in einen
  Browser-User-Agent ändern**: nur damit liefert Instagram eine vorgerenderte Seite mit der vollständigen Caption in `og:title`
  (`<Name> auf Instagram: "<Caption>"`); mit Browser-UA kommt nur eine JavaScript-Hülle. Das ist undokumentiertes Verhalten,
  getestet bis 1 490 Zeichen. Fehlt das schließende `"`, gilt die Caption als gekürzt (`source_truncated`). Die Caption wird
  als `source_text` gespeichert (Nutzungsbedingungen: für einen privaten Haushalt bewusst akzeptiert). Die oEmbed-Schnittstelle (seit 15.06.2026 ohne Token) ist
  nicht eingebaut: das Antwortformat ohne Token ist ungeprüft, und Metas Bedingungen verbieten das Speichern der
  Metadaten. Vor einem Einbau am echten Gerät testen und die Bedingungen erneut lesen.
- **Keine externen Anfragen aus dem Browser:** Schriften sind lokal eingebunden (`@fontsource-variable`), Bilder kommen
  vom eigenen Server. Extern ruft nur der Server ab, und nur Links, die der Nutzer eingegeben hat.
- **Home-Assistant-Anbindung** (für die HA-Integration/Lovelace-Karte im selben Repo, per HACS über das Mirror-Repo installierbar; zwei Kanäle):
  - **Daten (Abruf):** Ein zweiter Listener (`HA_API_PORT`, im Dockerfile 8100, `ha-api.ts`) hat genau eine Route,
    `GET /ha/state` mit Bearer-Token, Antwort `{current, next, generated_at}` (Form `HaPlan` mit `title`, `ha-state.ts`).
    „Aktuell“ ist die Liste, die heute enthält, sonst `null` (`repo.getPlanOn`), „nächste“ die früheste mit Start nach heute
    (`getNextPlan`). Beides wird bei jedem Abruf aus dem Datum abgeleitet, ohne Zeitgeber. „Heute“ ist das lokale Datum
    (`TZ`), nicht UTC. Das Token entsteht beim ersten Start und liegt in `/data/ha-token` (Rotation: Datei löschen, App neu
    starten). Alles andere ist 404, der Listener liest keine `X-Remote-User-*`-Header und feuert keine Events.
  - **Events (Push):** `ha-notify.ts` postet `meal_planner_<typ>` an `http://supervisor/core/api/events/` (`homeassistant_api: true`,
    `SUPERVISOR_TOKEN`). Typen: `plan_created`, `plan_updated` (nur bei echter Änderung von Name oder Zeitraum), `entry_added`,
    `entry_removed`, `entry_done`, `entry_undone` (nur wenn sich `done` ändert). Daten: `plan {id,start_date,end_date}`
    (bei `plan_updated` zusätzlich `title`), `previous {start_date,end_date,title}` (nur `plan_updated`, die Werte davor),
    `entry {id,dish_id,title}` (nur bei den `entry_*`-Events) und `user {id,name,display_name}` oder `null` (aus den
    Ingress-Headern, `haUser()` in `app.ts`). Kein Snapshot im Event. Liste löschen und Katalog-Änderungen feuern bewusst
    nichts. Fire-and-forget wie `sweep()`: Fehler werden geloggt, ein verlorenes Event wird nicht nachgeholt (der Zustand
    kommt beim nächsten Abruf).
  - **Einrichtung:** Beim Start postet `ha-discovery.ts` `{service: "meal_planner", config: {host, port, token}}` an
    `http://supervisor/discovery` (`discovery: [meal_planner]`), mit Wiederholung, nie fatal. Der Dienstname muss der
    Domain der Integration entsprechen. Ohne `SUPERVISOR_TOKEN` (Entwicklung, Tests) sind Events und Discovery aus.

## HA-Integration und Lovelace-Karte

Begleitende Integration (`custom_components/meal_planner/`, Domain `meal_planner`) für das Add-on: bildet die aktuelle und
nächste Liste als Entitäten ab, beschreibt die Events im Logbuch und liefert die Lovelace-Karte mit aus. Sie lebt im selben
Repo, damit Add-on-Seite (`ha-api.ts`, `ha-notify.ts`, `ha-discovery.ts`) und Integration in einem PR geändert werden. Für
HACS wird sie bei jedem Integrations-Release in das Mirror-Repo [twostone/ha-meal-planner](https://github.com/twostone/ha-meal-planner)
kopiert (siehe „CI und Releases“); dort nie von Hand ändern, Issues und PRs gehören hierher. Python-Werkzeuge liegen im
Repo-Root (`pyproject.toml`, `uv.lock`, `tests/`), `uv run pytest tests -q` prüft die Integration.

### Architektur (Integration)

- **Abruf mit Push-Anstoß (`local_polling`):** Das Add-on bietet auf einem zweiten Port (8100) genau eine Route,
  `GET /ha/state` mit Bearer-Token, Antwort `{current, next, generated_at}`. `coordinator.py` holt sie alle
  5 Minuten (`UPDATE_INTERVAL`, nur Sicherheitsnetz für Datumswechsel und Neustarts) und sofort, wenn das Add-on
  eines seiner Bus-Events feuert. „Aktuell“/„nächste“ bestimmt das Add-on bei jedem Abruf aus dem Datum. Diese
  Integration schreibt nie ins Add-on zurück. Die Add-on-Seite (Token, Events, Discovery, warum `fetch`
  statt `fetchLimited`) steht oben unter „Home-Assistant-Anbindung“.
- **Einrichtung per Supervisor-Discovery:** Das Add-on meldet `{host, port, token}` unter dem Dienstnamen
  `meal_planner` (= Domain dieser Integration, das ist Voraussetzung: Core startet den Flow mit `service` als
  Handler). `async_step_hassio` fragt nur nach Bestätigung und speichert zusätzlich `discovery_info.slug` (Slug der App, nicht Teil
  der Add-on-Payload): daraus entsteht der Sidebar-Pfad `/<slug>` der App als Sensor-Attribut `app_url` (für den
  „App öffnen“-Link der Karte) und als `configuration_url` (`homeassistant://<slug>`) des Geräts. Gibt es schon einen Eintrag (auch einen manuell
  angelegten), wird er aktualisiert (Host, Port, Token, `unique_id` = neue Discovery-UUID) statt einen zweiten
  anzulegen; `reload_even_if_entry_is_unchanged=False`, weil die Meldung bei jedem Start des Add-ons kommt.
  Fallback: Schritt `user` mit Host, Port, Token und Verbindungstest. Ein abgelehntes Token (401) startet Reauth.
- **Events:** Das Add-on feuert sie über die Core-API des Supervisors, diese Integration feuert nichts selbst.
  `meal_planner_plan_created|plan_updated|entry_added|entry_removed|entry_done|entry_undone` (`EVENT_TYPES` in
  `const.py`, jeder löst einen sofortigen Refresh aus). Daten: `plan`, `previous` (nur `plan_updated`: Name und
  Zeitraum davor, `plan` trägt dort die neuen Werte samt `title`), `entry` (nur bei den `entry_*`-Events),
  `user {id, name, display_name}` oder `null`. `logbook.py` beschreibt sie
  („Anna hat „Pasta“ abgehakt“, Rückfall auf Benutzername, dann „Jemand“; bei `plan_updated` sagt es, ob Name, Zeitraum
  oder beides geändert wurde, mit alten und neuen Daten). Ein verlorenes Event wird nicht nachgeholt, der Zustand
  kommt beim nächsten Abruf.
- **Listenname:** Das Attribut `title` der beiden Listen-Sensoren kommt aus `/ha/state` (`plan.title`, `None` ohne Namen).
  Ein älteres Add-on sendet das Feld nicht, deshalb `plan.get("title")`. Die Karte zeigt den Namen vor dem Zeitraum.
- **Karte wird als Lovelace-Resource geladen (Storage-Modus), nicht nur per `add_extra_js_url`:** Letzteres
  lädt parallel zum Dashboard; die Companion App rendert die Karte dann teils vor der Definition von
  `meal-planner-card` („Konfigurationsfehler“ nach jedem Neuladen, am echten System bestätigt: mit manueller
  Resource weg). `__init__.py` legt die Resource selbst an bzw. zieht eine bestehende (auch manuelle) auf die
  aktuelle `?v=` nach. Im YAML-Modus (Resources nutzergepflegt) bleibt `add_extra_js_url` als Rückfall.
- **Karte ohne Bilder, bewusst:** `entry.image` ist nur ein Dateiname, den das Add-on hinter seiner
  Ingress-only-API ausliefert (`api/images/<name>`). Der Browser, der die Lovelace-Karte zeigt, läuft
  im HA-Frontend, nicht im Ingress-Iframe des Add-ons, und kann diese API nicht erreichen. Ein Weg
  über die `hassio`-Ingress-Session wäre denkbar, ist aber ungeklärt (Supervisor-Token, den eine
  gewöhnliche Custom-Integration nicht hat) – siehe Karte vorerst ohne Bilder.
- **Bewusst nicht gebaut:** Bild-Anzeige in der Karte (s. o.), Schreibzugriff aus HA zurück ins
  Add-on (abhaken etc. – es gibt keinen authentifizierten Schreib-Endpunkt am Add-on), mehrere Instanzen
  (ein Haushalt, ein Add-on, eine Integration), Migration alter Webhook-Einträge (nie am echten System betrieben).
- **Nicht am echten System geprüft:** Discovery, Erreichbarkeit des Add-on-Ports von Core aus und der Event-Weg
  (siehe `docs/umbauplan-ha-integration.md`, Phase 0).

### Layout (Integration)

```
custom_components/meal_planner/
  __init__.py       Einrichtung, Event-Anstoß für den Coordinator, Karten-Resource-Registrierung
  api.py            Abruf von /ha/state (CannotConnect, InvalidAuth)
  coordinator.py    DataUpdateCoordinator (Intervall + Refresh bei Events)
  config_flow.py    Discovery (hassio), manuell (user), Reauth
  logbook.py        Beschreibung der Events im Logbuch
  const.py
  sensor.py         Vier Entitäten (aktuelle/nächste Liste, offen, erledigt), CoordinatorEntity
  manifest.json
  strings.json / translations/
  www/meal-planner-card.js   Lovelace-Karte (reine Anzeige) mit visuellem Editor und Picker-Vorschau; Variante „Liste“
                             (Standard) und `compact: true`, Farben nur aus den HA-Theme-Variablen
  brand/              icon.png (256×256) und icon@2x.png (512×512): Icon der Integration. Quelle ist
                      meal-planner/web/public/favicon.svg, die PNGs sind daraus abgeleitet. HA ab 2026.3
                      nutzt sie lokal, die HACS-Validierung („brands") verlangt sie
tests/                pytest + pytest-homeassistant-custom-component (im Repo-Root, nicht unter meal-planner/)
```

### Entwickeln und Testen

```
uv run pytest tests -q
```

Stolpersteine, gegen die die Tests schon mal gelaufen sind (bei Änderungen im Hinterkopf behalten):

- `pyproject.toml` braucht `[tool.pytest.ini_options] asyncio_mode = "auto"` und
  `pythonpath = ["."]` – ohne Letzteres findet ein bloßes `pytest` (anders als `python -m pytest`)
  `custom_components` in CI nicht.
- Komponenten, die `__init__.py` per `hass.http` nutzt, müssen in `manifest.json` unter `dependencies`
  stehen (`http`), sonst registriert HA die Route in Produktion nie – hassfest prüft das.
- `manifest.json`-Schlüssel müssen alphabetisch sortiert sein (nach `domain`, `name`), sonst
  schlägt hassfest fehl.
- HACS verlangt am Repository gesetzte Topics und entweder einen Eintrag in
  [home-assistant/brands](https://github.com/home-assistant/brands) oder lokale Assets unter
  `custom_components/meal_planner/brand/icon.png`.
- `add_extra_js_url`/`hass.http.async_register_static_paths` in Tests: `hass`-Fixture lädt weder
  `http` noch `frontend` von selbst. `http` kommt inzwischen über die deklarierte Dependency mit;
  für `frontend` reicht es, `hass.data[DATA_EXTRA_MODULE_URL]` direkt zu seeden, statt die (schwere,
  separate) `home-assistant-frontend`-Paketabhängigkeit für Tests zu installieren.

### APIs prüfen

Wie beim Add-on: HA-APIs vor Nutzung gegen aktuelle Doku/Quellcode prüfen, nicht aus dem Training
raten (`async_update_reload_and_abort`, `HassioServiceInfo`, `StaticPathConfig`, `add_extra_js_url`, Entity-Naming/
`has_entity_name` ändern sich zwischen HA-Versionen).

## Sicherheit

- Der Server nimmt im Add-on nur Verbindungen von `172.30.32.2` (Supervisor-Ingress) an (`INGRESS_ONLY_IP`, im
  Dockerfile gesetzt). Ohne Verbindungsinfo wird abgelehnt (fail closed). Ohne die Sperre wären die `X-Remote-User-*`-Header
  fälschbar. Nicht lockern und nicht entfernen.
- **SSRF:** Der Server steht im Heimnetz neben Home Assistant, Router und anderen Add-ons. Fremde URLs werden
  **ausschließlich über `fetchLimited` (`src/safe-fetch.ts`)** abgerufen, nie direkt mit `fetch`/`http.get`. Das erzwingt:
  nur `http(s)`, nur Port 80/443, keine Zugangsdaten in der URL, keine privaten/internen Adressen (`net-guard.ts`), die
  Prüfung beim Verbinden (gegen DNS-Rebinding) und bei jeder Weiterleitung, höchstens 4 Weiterleitungen, 8 s Gesamtzeit,
  Größenlimit nach dem Entpacken (gegen Zip-Bomben). Nicht lockern.
- `allowPrivate` in `fetchLimited` ist **nur für Tests** (lokaler Testserver auf 127.0.0.1). Nie im Produktivcode setzen,
  nie über eine Umgebungsvariable oder Konfiguration erreichbar machen.
- **`ha-notify.ts` ist bewusst die eine Ausnahme von der SSRF-Regel oben (ebenso `ha-core.ts` mit `ha-ai.ts` und `ha-todo.ts`):** Es nutzt einfaches `fetch`,
  nicht `fetchLimited`. Das Ziel (`http://supervisor`, `ha-discovery.ts` und `ha-ai.ts` ebenso; für das KI-Bild
  `http://homeassistant:8123` mit einem Pfad aus der HA-Antwort, nie mit fremdem Host) ist im Code festgelegt, kein Nutzer-Input, und
  liegt im internen Netz – genau die Adressen, die `net-guard.ts` für Rezept-Links zu Recht sperrt. Diese Pfade
  nicht vermischen.
- Änderungen an `net-guard.ts` mit Vorsicht: Node prüft IPv4-Adressen als IPv4-gemappte IPv6-Adressen, eine Regel für
  `::ffff:0:0/96` würde daher **jede** IPv4-Adresse sperren (der Test `isPublicIp` fängt das).
- Bildnamen kommen nur aus dem Bildspeicher (Hash + Endung, geprüft per `IMAGE_NAME`), nie Pfade vom Client.
  Ausgeliefert wird mit `nosniff` und `Content-Security-Policy: default-src 'none'`.
- Neue Ports oder `host_network` nicht ohne Rückfrage freigeben. Bewusste Ausnahmen: Port 8100 (`ha-api.ts`), nur
  `GET /ha/state`, Token-Vergleich zeitkonstant, kein `ports:`-Mapping (nur im Supervisor-Netz erreichbar); Port 8101
  (`mcp-listener.ts`), nur mit `mcp_app_url`, Host-Port standardmäßig `null`, nur `/mcp` mit HA-Token und die
  OAuth-Metadaten. Die Ingress-Sperre auf 8099 bleibt davon unberührt; nichts aus `/api` auf 8101 einhängen.
- Die Token-Prüfung (`auth/ha-token.ts`) spricht per WebSocket direkt mit Core (`ws://homeassistant:8123`), wie
  `ha-core.ts` fest im Code, nie mit Nutzereingaben; nicht über `fetchLimited`.
- **Das Repository ist öffentlich:** keine Zugangsdaten, Tokens, privaten Hostnamen oder Adressen aus dem Heimnetz
  einchecken (auch nicht in Tests, Kommentaren oder Beispielen).
- Workflows: keine eigenen Secrets, mit zwei Ausnahmen: `INTEGRATION_MIRROR_DEPLOY_KEY` (Deploy-Key mit Schreibrecht nur auf
  `twostone/ha-meal-planner`), nur im Job `mirror-integration`, und `RELEASE_PLEASE_TOKEN` (fine-grained PAT nur für dieses Repo: Contents, Pull requests und Issues lesen/schreiben), nur im
  Job `release-please`. Veröffentlicht wird sonst nur mit dem `GITHUB_TOKEN` (Job `publish` nach einem Add-on-Release).

## CI und Releases

- **Commits nach Conventional Commits:** `typ(bereich): Beschreibung`, deutscher Text. Nur `feat` (Minor), `fix` und `perf`
  (Patch) sowie `feat!:`/`BREAKING CHANGE:` lösen einen Release aus. `docs`, `ci`, `chore`, `refactor`, `test`, `build`
  erscheinen nicht im Changelog und lösen nichts aus. Vor 1.0 erhöht ein Breaking Change nur die Minor-Version.
- **Release Please** (`release.yml`) sammelt die Commits seit dem letzten Release in einem Release-PR
  („chore(main): release x.y.z“). Der PR ändert `meal-planner/config.yaml` (Zeile mit `# x-release-please-version`),
  `package.json`, `package-lock.json` und `CHANGELOG.md`. **Mergen des PR ist der Release:** Tag `vX.Y.Z`, GitHub-Release,
  dann im selben Workflow-Lauf Tests und Bau des Images. Version, Tag und Changelog nie von Hand ändern, die Annotation
  in `config.yaml` nicht entfernen.
- **Zwei Release-Ströme, Zuordnung nach Pfad:** Release Please ordnet Commits dem Paket zu, dessen Dateien sie ändern.
  `meal-planner/` = Add-on (Tag `vX.Y.Z`, Image), `custom_components/meal_planner/` = Integration (Tag
  `integration-vX.Y.Z`, eigener Release-PR, ändert `manifest.json`, `const.py` und
  `custom_components/meal_planner/CHANGELOG.md`). Commit-Bereich `integration` für Integrationsänderungen
  (`feat(integration): …`). Nur Änderungen an `tests/`, `pyproject.toml` oder `uv.lock` lösen keinen Integrations-Release
  aus. `publish` läuft nur nach einem Add-on-Release. Release Please legt dabei `custom_components/meal_planner/version.txt`
  an (Eigenheit des Typs `simple`), sie wird nicht ins Mirror kopiert.
  `separate-pull-requests` ist gesetzt, jedes Paket bekommt seinen eigenen Release-PR. Ein gemeinsamer PR (Standard) schlug fehl,
  sobald er nur das Add-on enthielt: Release Please verglich den Branch `release-please--branches--main` (ohne Komponente) mit der
  Komponente `meal-planner` und legte weder Tag noch Release an (Log: „PR component: undefined does not match configured
  component“). Der PR blieb mit `autorelease: pending` stehen und blockierte alle weiteren Release-PRs.
- **HACS-Mirror:** HACS installiert aus dem neuesten GitHub-Release eines Repos, Add-on- und Integrations-Releases würden sich
  dort mischen. Nach einem Integrations-Release ersetzt der Job `mirror-integration` (`release.yml`) den gesamten Inhalt des Mirrors (außer `.git`) durch `custom_components/`,
  `hacs.json`, `LICENSE`, `.github/integration-mirror/README.md` (wird dort zur `README.md`) und
  `.github/integration-mirror/workflows/` per Deploy-Key nach `twostone/ha-meal-planner`, pusht auf `main` und setzt dort den
  annotierten Tag `vX.Y.Z` (Nachricht = Release-Notes); `release-on-tag.yml` im Mirror macht daraus das Release. Das Mirror
  bekommt nie Handarbeit. Neu einrichten: Deploy-Key (Schreibrecht) im Mirror, privater Schlüssel als Secret
  `INTEGRATION_MIRROR_DEPLOY_KEY` hier.
- **Token und Checks:** Release Please läuft mit `RELEASE_PLEASE_TOKEN`, nicht mit dem `GITHUB_TOKEN`. Was mit dem
  `GITHUB_TOKEN` entsteht, löst keine weiteren Workflows aus; mit dem PAT bekommt der Release-PR die üblichen Checks (CI,
  PR-Titel, Integration). Autor des Release-PR ist damit der Besitzer des PAT. Läuft der PAT ab, scheitert der Job
  `release-please`, bis das Secret erneuert ist.
- **Warum `ci` und `publish` trotzdem in `release.yml`:** Nach einem Release testet `ci` den Release-Commit im selben Lauf
  noch einmal, erst danach baut `publish` das Image. So kommt das Image immer von einem getesteten Commit.
  Release Please baut den Branch des Release-PR nur neu, wenn sich der Release-Inhalt ändert (`chore`/`docs` auf `main`
  zählen nicht). Ist die CI dort wegen eines inzwischen behobenen Fehlers rot, den Branch mit `main` aktualisieren.
- **Integration prüfen** (`validate-integration.yml`): hassfest, HACS-Validierung (ohne Topics/Beschreibung, die gehören zum
  Mirror) und `uv run --locked pytest tests -q`.
- **CI** (`ci.yml`, bei Push auf `main`, bei Pull Requests und vor jedem Release) ruft den gemeinsamen Workflow
  `app-ci.yml` aus [twostone/hassio-workflows](https://github.com/twostone/hassio-workflows) auf: App-Linter, Hadolint,
  `npm ci`, `tsc`, `svelte-check`, Tests, Build, Docker-Build für amd64 mit **Smoke-Test** (`scripts/smoke.sh <image>`:
  Frontend und API antworten, SQLite funktioniert, ohne Ingress-Sperre; mit Standard-Konfiguration antwortet der Server
  Fremden mit 403) und ein Build für amd64 + arm64. Projektspezifisches gehört in `scripts/smoke.sh`, Gemeinsames nach
  `hassio-workflows` (neuer Tag, Pin hier per Renovate).
- **Veröffentlichen** (`publish` → `app-publish.yml`): Image bauen und pushen, danach `repository_dispatch` an
  [twostone/hassio-apps](https://github.com/twostone/hassio-apps) (Secret `DISPATCH_TOKEN`). Dort holt der
  `repository-updater` die **neueste GitHub-Release dieses Repos, die keine Prerelease ist**, und schreibt `config.yaml`,
  Icon, Übersetzungen und Changelog ins Verzeichnis `essensplanung/`. Deshalb markiert der Job `integration-prerelease`
  jede `integration-v*`-Release sofort als Prerelease (Release Please tut das nur vor 1.0). HACS ist davon nicht
  betroffen, es liest die Releases des Mirrors. `repository.yaml` hier bleibt nur bis zur Umstellung aller Installationen.
- **Image:** `ghcr.io/twostone/meal-planner:<version>` und `:latest`, Tag = Version aus `config.yaml`. Das Paket muss
  **öffentlich** sein (Package settings → Change visibility), sonst kann Home Assistant es nicht ohne Zugangsdaten laden.
  Provenance und SBOM sind aus (KISS).
- **Renovate** (`renovate.json`): erbt das Preset `github>twostone/hassio-workflows` (npm ohne Major, GitHub Actions,
  Docker-Basisimages, Node.js je gruppiert); hier nur Python (`uv.lock`) als eigene Gruppe. Majors einzeln. TypeScript bleibt per `allowedVersions: "<7"` unter 7 (siehe „Regeln beim Ändern“). Config prüfen mit
  `npx --package renovate -- renovate-config-validator renovate.json`.
- **Actions nur mit vollem Commit-SHA pinnen** (Kommentar mit der Version), Renovate aktualisiert sie (`helpers:pinGitHubActionDigests`, alle Actions in einem PR).
  Rechte in den Workflows so klein wie möglich lassen (`packages: write` nur im Job `publish`).
- **`image:` in `config.yaml`** steht ohne Tag (`ghcr.io/twostone/meal-planner`), Home Assistant hängt `version` als Tag an.
  Nie einen Tag oder `latest` eintragen. Nach dem Merge eines Release-PR steht die neue Version sofort in `config.yaml`,
  das Image gibt es aber erst nach dem grünen Publish-Job: erst dann Updates in Home Assistant einspielen.

## Regeln beim Ändern

- **Frontend-URLs immer relativ** (`api/plans`, `api/images/...`, Vite `base: "./"`), nie `/api/...`. Die App läuft unter
  einem wechselnden Ingress-Präfix. Ausnahme: Dateien aus `web/public/` (Favicon) werden in `index.html` mit `/name` verlinkt,
  Vite schreibt das beim Build auf `./name` um.
- **App-Icon:** `web/public/favicon.svg` ist die Quelle. `meal-planner/icon.png` (128×128, Dateiname von Home Assistant
  vorgegeben) ist daraus abgeleitet und muss bei jeder Änderung am SVG neu erzeugt und mit eingecheckt werden. Ein `logo.png`
  ist optional und bewusst nicht vorhanden.
- **Die Version nicht von Hand erhöhen:** sie kommt aus dem Release-PR (siehe „CI und Releases“). Ohne Commit mit `feat`/`fix`/`perf`
  gibt es keinen Release und HA zeigt kein Update.
- **Datenbank nur über Migrationen ändern:** in `src/db.ts` einen Eintrag an `MIGRATIONS` **anhängen**, nie ändern oder
  umsortieren (`PRAGMA user_version` zählt sie). Neue Migrationen mit einem Test gegen eine Datenbank im alten Stand.
  Die Tests, die die Schema-Version prüfen (`dish-image`, `tags`, `entry-note`, `plan-edit`, `recipe`, `recipe-source`, `cook`,
  `shopping-api`, `ingredients`), bei jeder neuen Migration mit anheben. Tests, die eine volle DB auf eine alte Version zurücksetzen
  (`cook`, `recipe`, `recipe-source`, `shopping-api`, `ingredients`), müssen die Tabellen neuerer Migrationen vorher löschen.
- **Add-on-Build:** Kein `build.yaml`, kein `BUILD_FROM` (beides gilt seit Supervisor 2026.04 nicht mehr). HA baut nicht
  selbst, es lädt das Image aus `image:`. Das Dockerfile ist zweistufig: Das Frontend wird auf der Architektur des Builders
  gebaut (`--platform=$BUILDPLATFORM`, sonst dauert arm64 unter Emulation sehr lange), die Laufzeit-Stufe je Zielarchitektur.
- `node:sqlite` ist unter Node 22 noch experimentell. Der gesamte DB-Zugriff bleibt in `src/db.ts` und `src/repo.ts`,
  damit ein Wechsel (z. B. `better-sqlite3`) klein bleibt.
- **TypeScript 6 ist gepinnt**, weil `svelte-check` TypeScript 7 noch nicht unterstützt. Erst umstellen, wenn es geht.
- `tsx` ist absichtlich eine Runtime-Dependency (der Server läuft im Container per `node --import tsx`).
- **Das Rad nicht neu erfinden:** Bevor eine Funktion selbst entsteht, erst prüfen, ob es eine etablierte, gepflegte Bibliothek
  (oder einen Node-/Hono-Baustein) dafür gibt, und das Ergebnis kurz im PR festhalten. Selbst schreiben nur, wenn nichts passt
  oder die Bibliothek mehr kostet als sie spart. Dann steht der Grund dabei (Beispiel: `log.ts` ist selbst geschrieben, weil weder
  winston, pino noch consola logfmt mit Ortszeit samt Offset und Stufe aus der HA-Option liefern, geprüft am 11.10.2026).
- Neue Abhängigkeiten nur mit Grund: jede ändert `package-lock.json` und damit den Image-Build.
  Die Link-Vorschau kommt bewusst ohne HTML-Parser-Bibliothek und ohne Bildverarbeitung (`sharp`) aus.
- **Clean Code** gilt zusätzlich zu KISS und YAGNI:
  - Sprechende Namen statt Abkürzungen; Funktionen klein halten, jede mit einer Aufgabe.
  - Keine Magic Numbers: Grenzen und Zeitlimits als benannte Konstanten (z. B. `SLOW_REQUEST_MS`).
  - Doppelten Code zusammenführen, aber erst bei der zweiten echten Wiederholung und ohne Abstraktion auf Vorrat (YAGNI).
  - Kommentare erklären das Warum, nicht das Was; veraltete Kommentare mit dem Code ändern.
  - Fehler nie still verschlucken: behandeln, loggen oder bewusst begründet ignorieren.
  - Ein Ort pro Zuständigkeit (Datenzugriff in `repo.ts`, Abruf fremder URLs in `safe-fetch.ts`), keine Querzugriffe.
  - Beim Anfassen von Code die Umgebung ein Stück sauberer hinterlassen, aber keine fremden Umbauten im selben PR.
- Sheets nutzen das native `<dialog>`. Kein `alert()`/`confirm()` (in der HA-Companion-App unzuverlässig), stattdessen
  zweistufige Bestätigung im UI.
- **Zurück-Taste:** Ein offenes Blatt belegt einen History-Eintrag (`pushSheetEntry`/`closeSheet` in `store.svelte.ts`), damit
  „Zurück“ das Blatt schließt statt die App zu verlassen. Blätter nur über `openDishSheet`/`openRecipe`/`openPeriods`/`openCook`/`openSplit`/`openRename`/`openImport` öffnen
  und über `closeSheet` schließen, nie `app.sheet` direkt setzen. Getestet im Browser mit der App in einem iframe, in der
  HA-Companion-App auf dem Handy noch nicht.
- **APIs und Schnittstellen vor der Nutzung gegen die aktuelle Dokumentation prüfen** (HA-Add-on-Konfiguration, Hono,
  Svelte, Vite, Node). HA nennt Add-ons inzwischen „Apps“.
- Neue Backend-Logik bekommt Tests in `test/` (`app.request(...)` mit `node:test`). Für Netzwerkcode gilt: gegen einen
  lokalen Testserver testen, nie gegen das Internet. Bei UI-Änderungen zusätzlich bei 390 px Breite prüfen: `npm run build && npm run screenshot` (braucht Google Chrome), die
  PNGs in `meal-planner/screenshots/` (nicht eingecheckt) mit dem Read-Tool ansehen. Neue Ansicht oder neues Blatt -> einen Eintrag in
  `SHOTS` in `scripts/screenshot.ts` ergänzen. `playwright-core` ist bewusst gewählt: lädt keinen Browser, `puppeteer` schon.
- **Text kürzen und an Home Assistant senden:** Texte aus fremden Seiten mit `clip()` aus `text.ts` kürzen, nie mit `.slice`
  (JavaScript zählt UTF-16-Einheiten, ein Schnitt mitten in einem Emoji lässt ein halbes Zeichen übrig). Was an Home Assistant
  geht, wird mit `toJson()` statt `JSON.stringify` serialisiert (`ha-ai.ts`): HA liest den Body mit orjson und antwortet auf ein
  einzelnes Surrogat mit 400 „Data should be valid JSON“. `ha-notify.ts` braucht das nicht (seine Texte laufen vorher durch
  SQLite, das sie in UTF-8 wandelt). Fehler von HA loggt `ha-ai.ts` mit dem Body (auf 300 Zeichen gekürzt).
- **Logging** (`log.ts`): Im Backend kein `console.*`, sondern `const log = logger("modul")` und `log.info("ereignis", { feld: wert })`.
  Eine Zeile je Ereignis: `<Zeit mit Offset> <STUFE> <modul> <ereignis> key=value …` (logfmt), Ereignisnamen in `snake_case`,
  Werte mit Leerzeichen, Anführungszeichen oder Zeilenumbruch werden als JSON-Text gequotet (die Zeile bleibt eine Zeile).
  Stufen: `debug` (z. B. gesendete Events), `info` (Start, Ergebnisse mit `ms`), `warn` (Fehler, die die App abfängt),
  `error` (Unerwartetes, HA-Fehler). Die Stufe kommt aus der App-Option `log_level` (`config.yaml`, `/data/options.json`,
  „warning“ = `warn`), sonst `LOG_LEVEL`, sonst `info`; geändert wird sie nur durch Neustart. Anfragen an die App loggt eine
  Middleware in `app.ts` nur bei Status ab 400 oder ab 2 s (der Kochmodus fragt alle 4 s ab). Tests fangen Zeilen mit
  `setLogSink` ab. **Nie ins Log:** vollständige Links (nur der Host), Tokens, Rezept- oder Caption-Text, Query-Strings,
  Namen aus den `X-Remote-User-*`-Headern; Antworten von HA nur gekürzt (`clip`).
- **Farben nur über die Variablen** in `web/src/app.css` (`:root`), nie feste Farbwerte in Regeln oder Komponenten. Jede
  Variable braucht einen Wert im hellen Satz und in **beiden** dunklen Blöcken (`@media (prefers-color-scheme: dark)` und
  `:root[data-theme="dark"]`, inhaltsgleich). Die Wahl Automatisch/Hell/Dunkel steht unten im Zeitraum-Blatt, gilt pro Gerät
  (`localStorage`, `theme.ts`) und setzt `data-theme` auf `<html>`; `theme.ts` zieht auch `theme-color` nach. UI-Änderungen
  hell und dunkel prüfen: `npm run screenshot` und `npm run screenshot -- --dark`.
- UI-Texte deutsch, Code und Kommentare englisch. Bedienelemente mindestens 44 px, echte `<button>`/`<a>`.

## Bewusst nicht gebaut (nur auf ausdrücklichen Wunsch)

Nährwerte, Anbindung an den HA-Kalender, Tageszuordnung, Drag-and-Drop, OAuth für die App selbst (nur der MCP-Server
nutzt es), Instagram-oEmbed,
Bildverkleinerung auf dem Server (verkleinert wird nur im Browser vor dem Hochladen), Image-Signatur/SBOM,
Kategorien umbenennen/zusammenführen, Mehrfachauswahl im Kategorie-Filter.
Rezept-Text einfügen und per KI zerlegen sowie Portionen umrechnen (beides am 10.10.2026 aus `docs/plan-rezepte.md` gestrichen).

## Stand und offene Punkte

- Der Docker-Build lief in der Entwicklungsumgebung nie (Container-Registries dort gesperrt), dort wurden nur die
  einzelnen Schritte nachgestellt. Ob das Add-on mit dem fertigen Image in Home Assistant startet und angezeigt wird,
  ist hier nicht festgehalten.
- Die Link-Vorschau ist gegen eine lokale Testseite und im Browser geprüft, **nicht gegen echte Seiten** (Chefkoch & Co.)
  und nicht gegen Instagram. Seiten hinter Cloudflare oder Login liefern keinen Titel (dann trägt der Nutzer ihn ein).
  Das Add-on-Protokoll zeigt pro Abruf eine Zeile `preview fetched host=… title=… image=… source=… reason=… ms=…` (nur der Host, nie die URL).
- Das Protokoll (`log.ts`) ist nur gegen Tests geprüft, nicht im echten Add-on-Protokoll: offen ist, ob die Option `log_level`
  bei einer bestehenden Installation den Standard `info` bekommt, ob der Zeitstempel dort `+02:00` zeigt (also `TZ` im
  Container gesetzt ist und Node ohne `tzdata` richtig rechnet; sonst `tzdata` ins Image) und ob die Protokollansicht
  eigene Zeitstempel davorsetzt. Die Startzeile `server starting … tz=…` zeigt, was der Container als `TZ` bekommt.
- Ob HA-Ingress die `X-Remote-User-*`-Header wirklich liefert, ist gegen die Doku, aber nicht am echten System geprüft.
- Ohne gesetzte `ai_entity_*`-Option und ohne bevorzugte Entität in HA meldet `status()` fälschlich „verfügbar“, sobald
  irgendeine `ai_task.*` existiert (die Voreinstellung ist per REST nicht abgefragt). Die Optionen samt Übersetzung und die
  Auswahl per `entity_id` sind nicht am echten System geprüft.
- Der vereinheitlichende Rezept-Prompt (`PROMPT`, `knownNamesPrompt` in `ha-ai.ts`) ist **nur gegen eine Fake-AI getestet**:
  offen ist, ob das Modell vorhandene Namen wiederverwendet, Sorte und Zubereitung sauber trennt und englische Einheiten
  unverändert lässt (Phase 0 in `docs/plan-zutaten.md`). `cup` gilt als US-Cup (AU 250 ml, UK 284 ml weichen ab), die
  Dichten in `units.ts` (King Arthur, ±20 % je nach Füllweise) sind nicht nachgewogen. Ebenso `NORMALIZE_PROMPT`: offen, ob
  das Modell Verschiedenes zusammenlegt (Sahne/Schmand) und ob die Plurale stimmen. Ebenso die Zeiten: offen, wie gut das
  Modell Arbeits- und Gesamtzeit schätzt (Erwartung: Arbeitszeit eher zu knapp), ob es genannte Zeiten mit Textstelle
  zurückgibt und ob Chefkoch & Co. `prepTime`/`totalTime` überhaupt liefern (nur gegen lokale Testseiten geprüft).
- Das KI-Bild (`image()` in `ha-ai.ts`) ist **nur gegen einen Fake-Server getestet**: offen sind die Antwortform von
  `generate_image` über die REST-API (erwartet: `service_response.url`), ob `http://homeassistant:8123` aus dem Container
  erreichbar ist (bei HA mit eigenem SSL-Zertifikat auf 8123 nicht), ob der signierte Pfad dort ohne Token gilt, die
  Dauer und ob `IMAGE_PROMPT` brauchbare Bilder ergibt. Das Verkleinern im Browser ist im Desktop-Browser geprüft, nicht
  in der Companion-App (Dateiauswahl im Ingress-iframe, HEIC vom iPhone).
- Der Prompt der KI-Titel (`titlesPrompt` in `ha-ai.ts`) ist **nur gegen eine Fake-AI getestet, nie gegen ein echtes Modell**:
  offen ist, ob er Aufmerksamkeitsfänger („Das BESTE Abendessen …“) zuverlässig verwirft, ob er bei englischen Captions
  die Browsersprache einhält und wie lange die Antwort dauert (Zeitlimit 15 s). Am echten System mit ein paar Captions
  ausprobieren und den Prompt danach anpassen. Auch das `ai_task`-Feld `titles` (ein Textfeld, ein Titel pro Zeile) ist nicht
  an einer echten Entität bestätigt.
- Die Releases laufen über Release Please (siehe „CI und Releases“). Der Stand des Pakets auf ghcr.io ist hier nicht
  festgehalten.
- Voraussetzung im Repository: Secret `RELEASE_PLEASE_TOKEN` (siehe „Regeln beim Ändern“).
- Die Einkaufsliste ist nur gegen eine Fake-Core-API getestet, **nicht gegen Bring in HA**: offen sind die Antwortform von
  `todo.get_items` über die REST-API, ob Bring die `description` als Spezifikation zeigt, `supported_features` der
  Bring-Entitäten und wie lange 20 bis 30 `add_item` nacheinander dauern (Bring aktualisiert nach jedem Artikel).
- Rezepte teilen in der Companion-App: **Android** (getestet 28.11.2026) zeigt kein Teilen-Menü, die WebView kennt
  `navigator.share` nicht. Es greift der Download per Blob-URL; die App (ab 2025.7.2, home-assistant/android#5515) liest
  die URL erst nach dem Klick per XHR und speichert sie in „Downloads“. Deshalb wird die URL erst nach
  `BLOB_URL_LIFETIME_MS` (60 s) freigegeben (vorher sofort: es kam nichts an). Ob der Download damit am Gerät klappt, ist
  ungeprüft, ebenso ob das Hauptdokument die Blob-URL aus dem Ingress-iframe lesen darf. Scheitert es, ist der nächste
  Schritt ein Weg ohne Datei (Zwischenablage). iOS und die Dateiauswahl für den Import sind ungeprüft.
- Der Dunkelmodus folgt bei „Automatisch“ dem Gerät bzw. Browser, nicht dem HA-Theme (im Ingress-iframe nicht lesbar); dafür gibt es den Schalter. In der Companion-App nicht geprüft.
- Der MCP-Server ist nur gegen Tests (Fake-Verifier, nachgebauter HA-WebSocket, SDK-Client) geprüft, **nicht am echten
  System**: offen sind der OAuth-Ablauf von claude.ai und Claude Code gegen Home Assistant, ob `ws://homeassistant:8123` aus
  dem Container erreichbar ist (wie beim KI-Bild: nicht bei eigenem SSL-Zertifikat auf 8123), die Erreichbarkeit von Port
  8101 durch einen Reverse-Proxy und ob die Tool-Beschreibungen für echte Modelle reichen.
- Die HA-Integration + Lovelace-Karte lebt in `custom_components/meal_planner/` (HACS-Mirror: [twostone/ha-meal-planner](https://github.com/twostone/ha-meal-planner)).
  Die Anbindung (Discovery,
  zweiter Port, Events über den Supervisor) ist nur gegen lokale Testserver getestet, **nicht am echten System**:
  offen sind Hostname und Erreichbarkeit des Ports, der Event-Weg, die Zeitzone im Container und die Nutzer-Header
  (siehe `docs/umbauplan-ha-integration.md`, Phase 0). Die Lovelace-Karte zeigt bewusst keine Bilder (die
  Vorschaubilder liegen hinter der Ingress-only-API des Add-ons, für das HA-Frontend unerreichbar).

## Git und Pull Requests

- **Neue Features und größere Änderungen kommen über einen Pull Request**, nicht direkt auf `main`: Branch `feat/<thema>` bzw.
  `fix/<thema>`, ein PR pro Feature mit Backend, Migration, UI, Tests und angepasster Doku (`AGENTS.md`/`README.md`).
  Kleine Doku-, CI- und Chore-Änderungen dürfen direkt auf `main`.
- **Gestapelte PRs** (`gh stack`, Skill `gh-stack`) nur für Features, die aufeinander aufbauen: Jede Ebene ist ein
  vollständiges Feature mit Tests und Doku und hat einen eigenen Conventional-Commit-Titel. Ein Feature nie in Ebenen
  wie Migration, Backend und UI aufteilen.
- **Der PR-Titel ist eine Conventional-Commit-Zeile** (`feat(bereich): …`, deutscher Text), weil er beim Squash-Merge zur
  Commit-Nachricht wird und daraus Version und Changelog entstehen. Empfohlen ist in den Repository-Einstellungen nur
  Squash-Merge (Standardnachricht: PR-Titel) und „Automatically delete head branches“.
- Die CI läuft auf dem PR und muss vor dem Merge grün sein. Die UI vorher bei 390 px Breite prüfen.
- Commit-Nachrichten: das „Warum“ zuerst, kurz, deutsch. Kein Force-Push auf `main`.
