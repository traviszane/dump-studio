<script>
  import Compare from "../lib/Compare.svelte";
  import Dropzone from "../lib/Dropzone.svelte";
  import Slider from "../lib/Slider.svelte";
  import { api, qs, preload } from "../lib/api.js";

  let { onsaved, maxStrength = 1.5 } = $props();

  let mode = $state("pairs"); // pairs | edited
  let pairs = $state([{ original: null, edited: null }]);
  let editedOnly = $state([]);
  let fitting = $state(false);
  let error = $state("");
  let draft = $state(null);
  let idx = $state(0);
  let view = $state("vsco"); // vsco | original | heat
  let p = $state({ strength: 1, g_strength: 0, g_size: 1, v_strength: 0, v_radius: 0.5 });
  let lookUrl = $state("");
  let name = $state("");
  let saving = $state(false);
  let saved = $state(null);

  const url = (f) => (f ? URL.createObjectURL(f) : null);
  let ready = $derived(
    mode === "pairs" ? pairs.some((x) => x.original && x.edited) && pairs.every((x) => (!x.original) === (!x.edited))
                     : editedOnly.length > 0
  );

  function setPair(i, key, files) {
    pairs[i] = { ...pairs[i], [key]: files[0], [key + "Url"]: url(files[0]) };
  }

  async function learn() {
    error = ""; fitting = true; saved = null;
    const fd = new FormData();
    if (mode === "pairs") {
      for (const x of pairs) if (x.original && x.edited) {
        fd.append("originals", x.original); fd.append("edited", x.edited);
      }
    } else editedOnly.forEach((f) => fd.append("edited_only", f));
    try {
      draft = await api.form("/api/lab/fit", fd);
      idx = 0;
      p = { strength: 1, g_strength: draft.grain.strength, g_size: draft.grain.size,
            v_strength: draft.vignette.strength, v_radius: draft.vignette.radius };
      view = draft.approximate ? "tryon" : "vsco";
    } catch (e) { error = e.message; }
    fitting = false;
  }

  async function tryOn(files) {
    const fd = new FormData(); fd.append("file", files[0]);
    draft = await api.form(`/api/lab/${draft.id}/tryon`, fd);
    idx = draft.tryons - 1;
  }

  let base = $derived(draft ? (draft.approximate ? `/api/lab/${draft.id}/tryon/${idx}` : `/api/lab/${draft.id}/pair/${idx}`) : "");
  let showLook = $derived(!draft ? false : draft.approximate ? draft.tryons > 0 : true);

  // Re-render the look when sliders move: debounced, swapped only once loaded.
  let timer, seq = 0;
  $effect(() => {
    if (!draft || !showLook) return;
    const u = `${base}/look.jpg?${qs({ ...p, t: draft.id })}`;
    clearTimeout(timer);
    const my = ++seq;
    timer = setTimeout(() => preload(u).then((x) => { if (my === seq) lookUrl = x; }), lookUrl ? 120 : 0);
  });

  let ratio = $derived.by(() => {
    if (!draft) return 1.333;
    const s = draft.pairs[Math.min(idx, draft.pairs.length - 1)];
    return s ? s.width / s.height : 1.333;
  });

  function grade(de) {
    if (de == null) return null;
    if (de < 1) return { t: "Excellent", d: "Indistinguishable from your VSCO edit", c: "var(--good)" };
    if (de < 2) return { t: "Very close", d: "Differences are invisible to most people", c: "var(--good)" };
    if (de < 4) return { t: "Close", d: "Small shifts in some colors. More pairs will help", c: "var(--warn)" };
    return { t: "Rough", d: "Try pairs with more varied colors, or check they match", c: "var(--bad)" };
  }
  let g = $derived(grade(draft?.delta_e));

  async function save() {
    saving = true; error = "";
    try {
      saved = await api.post(`/api/lab/${draft.id}/save`, {
        name: name || "Untitled look",
        strength: +p.strength,
        grain: { strength: +p.g_strength, size: +p.g_size },
        vignette: { strength: +p.v_strength, radius: +p.v_radius },
      });
      onsaved?.(saved);
    } catch (e) { error = e.message; }
    saving = false;
  }

  function reset() { draft = null; lookUrl = ""; saved = null; name = ""; error = ""; }
</script>

<div class="lab">
  <section class="canvas">
    {#if !draft}
      <div class="intro fade-up">
        <div class="eyebrow label">Look Lab</div>
        <h1 class="display">Teach it your VSCO look.</h1>
        <p class="muted">Add an original photo and the same photo after your VSCO edit.
          Dump Studio learns the color as a LUT, plus grain and vignette, so you can apply it
          to any photo or video.</p>
        {#if mode === "pairs"}
          <div class="pairs">
            {#each pairs as pr, i}
              <div class="pair">
                <Dropzone compact label="Original" sub="Before editing" multiple={false}
                          preview={pr.originalUrl} onfiles={(f) => setPair(i, "original", f)} />
                <div class="arrow">→</div>
                <Dropzone compact label="VSCO edit" sub="Same photo, edited" multiple={false}
                          preview={pr.editedUrl} onfiles={(f) => setPair(i, "edited", f)} />
              </div>
            {/each}
            <button class="btn ghost sm add" onclick={() => (pairs = [...pairs, { original: null, edited: null }])}>
              + Add another pair <span class="muted">· more pairs, more accurate</span>
            </button>
          </div>
        {:else}
          <div class="edited-only">
            <Dropzone label="Drop edited photos" sub="3–10 photos edited with the same preset work best"
                      onfiles={(f) => (editedOnly = [...editedOnly, ...f])} />
            {#if editedOnly.length}
              <div class="chips">
                {#each editedOnly as f}<img src={url(f)} alt="" />{/each}
              </div>
            {/if}
          </div>
        {/if}
        <div class="actions">
          <button class="btn accent lg" disabled={!ready || fitting} onclick={learn}>
            {#if fitting}<span class="spinner"></span> Learning your look…{:else}Learn look{/if}
          </button>
          <button class="btn ghost sm" onclick={() => (mode = mode === "pairs" ? "edited" : "pairs")}>
            {mode === "pairs" ? "No originals? Use edited photos only" : "← Back to pairs"}
          </button>
        </div>
        {#if mode === "edited"}
          <p class="note">Without originals the look is <b>approximate</b>: it's estimated from the
            colors of your edits, not measured.</p>
        {/if}
        {#if error}<p class="error">{error}</p>{/if}
      </div>
    {:else}
      {#if draft.approximate && draft.tryons === 0}
        <div class="tryon-empty fade-up">
          <div class="refs">
            {#each draft.pairs as _, i}<img src={`/api/lab/${draft.id}/pair/${i}/edited.jpg`} alt="" />{/each}
          </div>
          <div style="max-width:360px;margin:24px auto 0">
            <Dropzone label="Drop a photo to try the look on" sub="Any unedited photo" multiple={false} onfiles={tryOn} />
          </div>
        </div>
      {:else if view === "heat"}
        <Compare ratio={ratio} overlay={`${base}/heat.jpg`} />
        <div class="legend"><span>On target</span><i></i><span>Off by a lot</span></div>
      {:else}
        <Compare ratio={draft.approximate ? 1.333 : ratio}
                 before={view === "vsco" ? `${base}/edited.jpg` : `${base}/original.jpg`}
                 beforeLabel={view === "vsco" ? "Your VSCO edit" : "Original"}
                 after={lookUrl} afterLabel="Dump Studio look" />
      {/if}
      {#if !draft.approximate && draft.pairs.length > 1}
        <div class="pager">
          {#each draft.pairs as pr, i}
            <button class:on={i === idx} onclick={() => (idx = i)}>
              <img src={`/api/lab/${draft.id}/pair/${i}/edited.jpg`} alt="" />
              <span>ΔE {pr.delta_e}</span>
            </button>
          {/each}
        </div>
      {/if}
      {#if draft.approximate && draft.tryons > 1}
        <div class="pager">
          {#each Array(draft.tryons) as _, i}
            <button class:on={i === idx} onclick={() => (idx = i)}>
              <img src={`/api/lab/${draft.id}/tryon/${i}/original.jpg`} alt="" />
            </button>
          {/each}
        </div>
      {/if}
    {/if}
  </section>

  {#if draft}
    <aside class="panel fade-up">
      <div class="panel-section">
        {#if draft.approximate}
          <div class="badge approx">Approximate</div>
          <p class="muted small">Estimated from {draft.pairs.length} edited photo{draft.pairs.length > 1 ? "s" : ""} without originals. Add original + edit pairs for an exact look.</p>
        {:else}
          <div class="label">Accuracy</div>
          <div class="score">
            <span class="num display" style="color:{g.c}">{draft.delta_e.toFixed(1)}</span>
            <div>
              <div class="grade" style="color:{g.c}">{g.t}</div>
              <div class="muted small">{g.d}</div>
            </div>
          </div>
          <div class="muted tiny">Average color difference (ΔE2000) between your VSCO edit and the
            learned look on {draft.pairs.length} pair{draft.pairs.length > 1 ? "s" : ""}. Under 2 is invisible to most people.</div>
        {/if}
      </div>

      <div class="panel-section">
        {#if !draft.approximate}
          <div class="seg viewseg">
            <button class:on={view === "vsco"} onclick={() => (view = "vsco")}>vs VSCO</button>
            <button class:on={view === "original"} onclick={() => (view = "original")}>vs Original</button>
            <button class:on={view === "heat"} onclick={() => (view = "heat")}>Heatmap</button>
          </div>
        {:else}
          <Dropzone label="Try on another photo" multiple={false} onfiles={tryOn} />
        {/if}
        <Slider label="Strength" bind:value={p.strength} min={0} max={maxStrength} step={0.01}
                mark={1} markLabel="Your edit" format={(v) => `${Math.round(v * 100)}%`}
                hint="100% matches your VSCO edit. Lower tones it down, higher pushes it further. Saved with the look." />
      </div>

      <div class="panel-section">
        <div class="label">Grain</div>
        <Slider label="Amount" bind:value={p.g_strength} min={0} max={0.12} step={0.002}
                format={(v) => Math.round(v * 1000) / 10} />
        <Slider label="Size" bind:value={p.g_size} min={0.3} max={5} step={0.05} format={(v) => (+v).toFixed(1)} />
        <div class="label" style="margin-top:8px">Vignette</div>
        <Slider label="Amount" bind:value={p.v_strength} min={-0.5} max={0.8} step={0.01}
                format={(v) => Math.round(v * 100)} />
        <Slider label="Radius" bind:value={p.v_radius} min={0} max={0.9} step={0.01}
                format={(v) => Math.round(v * 100)} />
        <p class="muted tiny">Measured from your edit: grain {Math.round(draft.grain.strength * 1000) / 10} · size {draft.grain.size}, vignette {Math.round(draft.vignette.strength * 100)}.</p>
      </div>

      <div class="panel-section">
        {#if saved}
          <div class="saved">
            <div><b>{saved.name}</b> saved</div>
            <div class="muted tiny">Find it in Looks to export the .cube or apply it in bulk.</div>
          </div>
          <button class="btn block" onclick={reset}>Learn another look</button>
        {:else}
          <div class="label" style="margin-bottom:8px">Save as preset</div>
          <input type="text" placeholder="Name this look, e.g. Golden Hour" bind:value={name}
                 onkeydown={(e) => e.key === "Enter" && save()} />
          <div style="display:flex;gap:8px;margin-top:10px">
            <button class="btn primary" style="flex:1" disabled={saving} onclick={save}>
              {saving ? "Saving…" : "Save look"}
            </button>
            <button class="btn" onclick={reset}>Start over</button>
          </div>
        {/if}
        {#if error}<p class="error">{error}</p>{/if}
      </div>
    </aside>
  {/if}
</div>

<style>
  .lab { display: flex; height: 100%; min-height: 0; }
  .canvas { flex: 1; position: relative; min-width: 0; background: var(--canvas); overflow: auto; }
  .panel { width: 320px; flex: none; background: var(--surface); border-left: 1px solid var(--line); overflow-y: auto; }
  .intro { max-width: 620px; margin: 0 auto; padding: 56px 32px 40px; }
  .intro h1 { font-size: 42px; line-height: 1.05; margin: 10px 0 12px; }
  .intro > p { font-size: 15px; max-width: 520px; margin: 0 0 28px; }
  .pairs { display: flex; flex-direction: column; gap: 14px; }
  .pair { display: grid; grid-template-columns: 1fr 28px 1fr; align-items: center; gap: 8px; }
  .pair :global(.dz) { max-height: 260px; }
  .arrow { text-align: center; color: var(--muted); font-size: 18px; }
  .add { align-self: flex-start; }
  .actions { display: flex; align-items: center; gap: 12px; margin-top: 24px; flex-wrap: wrap; }
  .note { font-size: 13px; color: var(--ink-2); margin-top: 14px; }
  .error { color: var(--bad); font-size: 13px; margin-top: 12px; }
  .chips { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
  .chips img { width: 64px; height: 80px; object-fit: cover; border-radius: 8px; }
  .score { display: flex; align-items: center; gap: 14px; margin: 8px 0 10px; }
  .num { font-size: 46px; line-height: 1; }
  .grade { font-weight: 650; font-size: 15px; }
  .small { font-size: 13px; } .tiny { font-size: 12px; }
  .badge.approx {
    display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 650;
    background: #fff2d9; color: #8a5a00; margin-bottom: 8px; letter-spacing: .02em;
  }
  :global([data-theme="dark"]) .badge.approx { background: #3a2c10; color: #f4c36a; }
  .viewseg { width: 100%; margin-bottom: 10px; }
  .viewseg button { flex: 1; }
  .legend { position: absolute; bottom: 16px; left: 50%; transform: translateX(-50%); display: flex; gap: 8px; align-items: center; font-size: 12px; color: var(--ink-2); background: var(--surface); padding: 6px 12px; border-radius: 999px; box-shadow: var(--shadow); }
  .legend i { width: 120px; height: 8px; border-radius: 8px; background: linear-gradient(90deg, #000004, #57106e, #bc3754, #f98e09, #fcffa4); }
  .pager { position: absolute; bottom: 14px; left: 50%; transform: translateX(-50%); display: flex; gap: 8px; padding: 6px; background: var(--surface); border-radius: 14px; box-shadow: var(--shadow); }
  .pager button { border: 2px solid transparent; padding: 0; background: none; border-radius: 9px; cursor: pointer; position: relative; overflow: hidden; }
  .pager button.on { border-color: var(--accent); }
  .pager img { width: 54px; height: 54px; object-fit: cover; }
  .pager span { position: absolute; bottom: 0; left: 0; right: 0; font-size: 10px; background: rgba(0,0,0,.55); color: #fff; padding: 1px 0; }
  .tryon-empty { padding: 48px 32px; text-align: center; }
  .refs { display: flex; gap: 12px; justify-content: center; flex-wrap: wrap; }
  .refs img { height: 220px; border-radius: 6px; box-shadow: var(--shadow); }
  .saved { background: var(--surface-2); border: 1px solid var(--line); border-radius: var(--r-sm); padding: 12px; margin-bottom: 10px; }
</style>
