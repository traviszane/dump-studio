<script>
  import LookLab from "./views/LookLab.svelte";
  import Looks from "./views/Looks.svelte";
  import DumpBuilder from "./views/DumpBuilder.svelte";
  import { api } from "./lib/api.js";

  let tab = $state(location.hash.slice(1) || "lab");
  let looks = $state([]);
  let selectedLook = $state(null);
  let theme = $state(localStorage.getItem("theme") ||
    (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));

  $effect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem("theme", theme); });
  $effect(() => { location.hash = tab; });

  let maxStrength = $state(1.5);

  async function refresh() { looks = await api.get("/api/looks"); }
  refresh();
  api.get("/api/health").then((h) => { if (h.max_strength) maxStrength = h.max_strength; }).catch(() => {});
</script>

<div class="app">
  <header>
    <div class="brand">
      <svg width="22" height="22" viewBox="0 0 32 32"><rect x="3" y="3" width="12" height="16" rx="3" fill="#ff5a36"/><rect x="17" y="3" width="12" height="9" rx="3" fill="#f4b942"/><rect x="17" y="14" width="12" height="15" rx="3" fill="#3a7d6e"/><rect x="3" y="21" width="12" height="8" rx="3" fill="#c9a7e8"/></svg>
      <span class="display">Dump Studio</span>
    </div>
    <nav class="seg">
      <button class:on={tab === "dump"} onclick={() => (tab = "dump")}>Dump Builder</button>
      <button class:on={tab === "lab"} onclick={() => (tab = "lab")}>Look Lab</button>
      <button class:on={tab === "looks"} onclick={() => { tab = "looks"; refresh(); }}>
        Looks {#if looks.length}<span class="count">{looks.length}</span>{/if}
      </button>
    </nav>
    <div class="right">
      <span class="local" title="Photos and videos are processed on this Mac only">● On-device</span>
      <button class="btn ghost sm icon" onclick={() => (theme = theme === "dark" ? "light" : "dark")} aria-label="Toggle theme">
        {#if theme === "dark"}
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>
        {:else}
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/></svg>
        {/if}
      </button>
    </div>
  </header>
  <main>
    {#if tab === "lab"}
      <LookLab onsaved={refresh} {maxStrength} />
    {:else if tab === "looks"}
      <Looks {looks} {refresh} {maxStrength} bind:selectedId={selectedLook} gotoLab={() => (tab = "lab")} />
    {:else}
      <DumpBuilder gotoLooks={() => (tab = "looks")} />
    {/if}
  </main>
</div>

<style>
  .app { display: flex; flex-direction: column; height: 100%; }
  header {
    height: 56px; flex: none; display: grid; grid-template-columns: 1fr auto 1fr; align-items: center;
    padding: 0 16px; border-bottom: 1px solid var(--line); background: var(--surface);
  }
  .brand { display: flex; align-items: center; gap: 9px; font-size: 16px; }
  .right { display: flex; justify-content: flex-end; align-items: center; gap: 10px; }
  .local { font-size: 12px; color: var(--good); font-weight: 550; }
  .icon { width: 34px; padding: 0; }
  .count { font-size: 11px; background: var(--line); border-radius: 999px; padding: 1px 6px; margin-left: 4px; }
  main { flex: 1; min-height: 0; overflow: auto; }
</style>
