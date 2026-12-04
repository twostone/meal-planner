<script lang="ts">
  import { onMount } from "svelte";
  import * as api from "./api";
  import Icon from "./Icon.svelte";
  import Sheet from "./Sheet.svelte";
  import { app, showError } from "./store.svelte";
  import type { ShoppingItem, ShoppingList, TodoList } from "./types";

  const planId = app.plan!.id;

  let lists = $state<TodoList[]>([]);
  let listId = $state<string | null>(null);
  let data = $state<ShoppingList | null>(null);
  // Entry ids that go into the list; null = the server's default (the open entries).
  let chosen = $state<number[] | null>(null);
  // Keys of the items that will be sent. Items already on the to-do list and pantry items start unticked.
  let ticked = $state<string[]>([]);
  let loading = $state(true);
  let sending = $state(false);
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
  });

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
    if (!list || !toSend.length) return;
    sending = true;
    result = "";
    try {
      const r = await api.sendShopping(
        list.entity_id,
        toSend.map((i) => ({ name: i.name, spec: i.spec })),
      );
      result = r.failed
        ? `${r.added} hinzugefügt, ${r.failed} nicht gesendet. Bitte später noch einmal versuchen.`
        : `${r.added} Artikel auf „${list.name}“ gesetzt.`;
      // Sent items now show as "steht schon auf der Liste".
      await load();
    } catch (e) {
      showError(e);
    } finally {
      sending = false;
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
      <button type="button" class="btn primary wide" disabled={sending || loading || !toSend.length} onclick={send}>
        {sending ? "Sende …" : `${toSend.length} Artikel an „${list.name}“ senden`}
      </button>
    </div>
  {/if}
</Sheet>
