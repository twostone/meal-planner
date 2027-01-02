<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import * as api from "./api";
  import Icon from "./Icon.svelte";
  import Sheet from "./Sheet.svelte";
  import { app, showError } from "./store.svelte";
  import type { SendProgress, ShoppingItem, ShoppingList, TodoList } from "./types";

  const PROGRESS_POLL_MS = 500;
  const planId = app.plan!.id;

  let lists = $state<TodoList[]>([]);
  let listId = $state<string | null>(null);
  let data = $state<ShoppingList | null>(null);
  // Entry ids that go into the list; null = the server's default (the open entries).
  let chosen = $state<number[] | null>(null);
  // Keys of the items that will be sent. Items already on the to-do list and pantry items start unticked.
  let ticked = $state<string[]>([]);
  let loading = $state(true);
  // Set while items are being sent, by this sheet or by a send that was already running when it was opened.
  let progress = $state<SendProgress | null>(null);
  let alive = true;
  let result = $state("");
  let loadSeq = 0;
  let picker = $state<HTMLDialogElement>();

  const list = $derived(lists.find((l) => l.entity_id === listId) ?? null);
  const withRecipe = $derived(data?.entries.filter((e) => e.has_recipe) ?? []);
  const withoutRecipe = $derived(data?.entries.filter((e) => e.selected && !e.has_recipe) ?? []);
  const toSend = $derived(data?.items.filter((i) => ticked.includes(i.key)) ?? []);
  // Always at home (ingredient catalog): shown apart, folded, so they can still be ticked when one runs out.
  const toBuy = $derived(data?.items.filter((i) => !i.pantry) ?? []);
  const pantry = $derived(data?.items.filter((i) => i.pantry) ?? []);

  async function start() {
    try {
      const status = await api.getShoppingStatus();
      lists = status.lists;
      listId = status.selected ?? status.lists[0]?.entity_id ?? null;
    } catch (e) {
      showError(e);
    }
    await load();
  }

  // Only the newest answer counts: chips can be tapped faster than the server answers.
  async function load() {
    const seq = ++loadSeq;
    loading = true;
    try {
      const r = await api.getShopping(planId, chosen ?? undefined, listId);
      if (seq !== loadSeq) return;
      data = r;
      chosen = r.entries.filter((e) => e.selected).map((e) => e.entry_id);
      ticked = r.items.filter((i) => !i.on_list && !i.pantry).map((i) => i.key);
    } catch (e) {
      if (seq === loadSeq) showError(e);
    } finally {
      if (seq === loadSeq) loading = false;
    }
  }

  onMount(() => {
    start();
    resumeProgress();
  });
  onDestroy(() => {
    alive = false;
  });

  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

  // Polls the running send until `isOver` (given what the server reports, null = no send). Only for display, so a
  // failed poll is skipped: the next one follows shortly.
  async function followProgress(isOver: (running: SendProgress | null) => boolean) {
    while (alive) {
      await wait(PROGRESS_POLL_MS);
      try {
        const running = await api.getShoppingProgress();
        if (!alive || isOver(running)) return;
        if (running) progress = running;
      } catch {
        if (isOver(progress)) return;
      }
    }
  }

  // The server goes on sending when the sheet is closed: opened again (or on another phone), it shows that send.
  async function resumeProgress() {
    try {
      const running = await api.getShoppingProgress();
      if (!running || progress || !alive) return;
      progress = running;
    } catch {
      return; // only for display; a second send is refused by the server anyway
    }
    await followProgress((current) => current === null);
    if (!alive) return;
    await load();
    progress = null;
    result = "Senden beendet. Bitte prüfen, ob noch etwas angehakt ist.";
  }

  function toggleEntry(id: number) {
    chosen = chosen?.includes(id) ? chosen.filter((c) => c !== id) : [...(chosen ?? []), id];
    result = "";
    load();
  }

  function toggleItem(key: string) {
    ticked = ticked.includes(key) ? ticked.filter((t) => t !== key) : [...ticked, key];
  }

  function changeList() {
    result = "";
    load();
  }

  async function send() {
    if (!list || !toSend.length || progress) return;
    const total = toSend.length;
    let answered = false;
    progress = { added: 0, total };
    followProgress(() => answered);
    result = "";
    try {
      const r = await api.sendShopping(
        list.entity_id,
        toSend.map((i) => ({ name: i.name, spec: i.spec })),
      );
      answered = true;
      progress = { added: r.added, total };
      result = r.failed
        ? `${r.added} hinzugefügt, ${r.failed} nicht gesendet. Bitte später noch einmal versuchen.`
        : `${r.added} Artikel auf „${list.name}“ gesetzt.`;
      // Sent items now show as "steht schon auf der Liste".
      await load();
    } catch (e) {
      showError(e);
    } finally {
      answered = true;
      progress = null;
    }
  }
</script>

{#snippet item(i: ShoppingItem)}
  {@const on = ticked.includes(i.key)}
  <li>
    <button type="button" class="row shop-item" class:off={!on} role="checkbox" aria-checked={on} onclick={() => toggleItem(i.key)}>
      <span class="check" aria-hidden="true"><span class="box">{#if on}<Icon name="check" size={16} />{/if}</span></span>
      <span class="shop-text">
        <span class="shop-name">{i.name}{#if i.spec}<span class="shop-spec">{" · "}{i.spec}</span>{/if}</span>
        <small>{i.on_list ? "steht schon auf der Liste" : i.sources.join(", ")}</small>
      </span>
    </button>
  </li>
{/snippet}

<Sheet title="Einkaufsliste">
  {#if lists.length}
    <label>
      Senden an
      <select bind:value={listId} onchange={changeList}>
        {#each lists as l (l.entity_id)}
          <option value={l.entity_id}>{l.name}</option>
        {/each}
      </select>
    </label>
  {/if}

  {#if data}
    {#if withRecipe.length}
      <button type="button" class="picker" aria-haspopup="dialog" onclick={() => picker?.showModal()}>
        <span>Gerichte</span>
        <span class="picker-value">{withRecipe.filter((e) => chosen?.includes(e.entry_id)).length} von {withRecipe.length}</span>
        <Icon name="chevron-down" size={20} />
      </button>
      <!-- A second native dialog above the sheet: a row of chips could not be scrolled sideways with a mouse. -->
      <dialog
        bind:this={picker}
        aria-labelledby="dish-picker-title"
        onclick={(e) => {
          if (e.target === picker) picker?.close();
        }}
      >
        <div class="sheet">
          <h2 id="dish-picker-title">Gerichte</h2>
          <ul class="rows shop-items">
            {#each withRecipe as e (e.entry_id)}
              {@const on = chosen?.includes(e.entry_id) ?? false}
              <li>
                <button type="button" class="row shop-item" class:off={!on} role="checkbox" aria-checked={on} onclick={() => toggleEntry(e.entry_id)}>
                  <span class="check" aria-hidden="true"><span class="box">{#if on}<Icon name="check" size={16} />{/if}</span></span>
                  <span class="shop-text"><span class="shop-name">{e.title}</span></span>
                </button>
              </li>
            {/each}
          </ul>
          <div class="sticky-actions">
            <button type="button" class="btn primary wide" onclick={() => picker?.close()}>Fertig</button>
          </div>
        </div>
      </dialog>
    {/if}
    {#if withoutRecipe.length}
      <p class="field-hint">Ohne Zutaten: {withoutRecipe.map((e) => e.title).join(", ")}</p>
    {/if}
    {#if data.list_error}
      <p class="field-hint">Die Liste konnte nicht gelesen werden: Was schon draufsteht, ist nicht markiert.</p>
    {/if}

    {#if data.items.length}
      {#if toBuy.length}
        <ul class="rows shop-items" aria-busy={loading}>
          {#each toBuy as i (i.key)}{@render item(i)}{/each}
        </ul>
      {/if}
      {#if pantry.length}
        <details class="more pantry-items">
          <summary>Haben wir immer ({pantry.length})</summary>
          <ul class="rows shop-items" aria-busy={loading}>
            {#each pantry as i (i.key)}{@render item(i)}{/each}
          </ul>
        </details>
      {/if}
    {:else if !loading}
      <p class="empty">
        {withRecipe.length ? "Keine Gerichte mit Zutaten ausgewählt." : "Die Gerichte dieser Liste haben noch keine Zutaten."}
      </p>
    {/if}
  {:else if loading}
    <p class="empty">Lade …</p>
  {/if}

  {#if result}<p class="status" aria-live="polite">{result}</p>{/if}

  {#if list}
    <div class="sticky-actions">
      {#if progress}
        <!-- Takes the place of the button; not inside it, because screen readers ignore roles within a button. -->
        <div
          class="btn wide send-progress"
          role="progressbar"
          aria-label="Artikel werden gesendet"
          aria-valuemin="0"
          aria-valuemax={progress.total}
          aria-valuenow={progress.added}
          aria-valuetext="{progress.added} von {progress.total} gesendet"
        >
          <span class="send-progress-fill" style:transform="scaleX({progress.added / progress.total})"></span>
          <span class="send-progress-text">{progress.added} von {progress.total} gesendet</span>
        </div>
      {:else}
        <button type="button" class="btn primary wide" disabled={loading || !toSend.length} onclick={send}>
          {toSend.length} Artikel an „{list.name}“ senden
        </button>
      {/if}
    </div>
  {/if}
</Sheet>
