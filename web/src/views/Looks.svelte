<script>
  import Compare from "../lib/Compare.svelte";
  import Dropzone from "../lib/Dropzone.svelte";
  import Slider from "../lib/Slider.svelte";
  import { api, qs, pollJob, preload, thumbUrl } from "../lib/api.js";

  let { looks = [], refresh, gotoLab, maxStrength = 1.5, selectedId = $bindable(null) } = $props();

  let look = $derived(looks.find((l) => l.id === selectedId));
  let files = $state([]);
  let cur = $state(0);
  let strength = $state(1);
  let useGrain = $state(true), useVig = $state(true);
  let job = $state(null);
  let previewUrl = $state("");
  let busy = $state(false);
  let error = $state("");
  let ratio = $state(1.25);

  // Each look opens at its saved strength.
  let shownId = null;
  $effect(() => {
    if (look && look.id !== shownId) { shownId = look.id; strength = look.strength ?? 1; }
    if (!look) shownId = null;
  });
  let savedStrength = $derived(look?.strength ?? 1);
  async function saveStrength() {
    await api.patch(`/api/looks/${look.id}`, { strength: +strength });
    refresh();
  }

  let file = $derived(files[cur]);
  let seq = 0, timer;
  $effect(() => {
    if (!file || !look) { previewUrl = ""; return; }
    const u = `/api/preview?${qs({ path: file.path, look: look.id, strength, size: 1200 })}`;
    clearTimeout(timer);
    const my = ++seq;
    timer = setTimeout(() => preload(u).then((x) => { if (my === seq) previewUrl = x; }), 120);
  });
  $effect(() => {
    if (!file) return;
    const im = new Image();
    im.onload = () => (ratio = im.naturalWidth / im.naturalHeight);
    im.src = thumbUrl(file.path, 1200);
  });

  function addFiles(list) {
    const seen = new Set(files.map((f) => f.path));
    files = [...files, ...list.filter((f) => !seen.has(f.path))];
    job = null;
  }
  async function pick(kind) {
    error = "";
    try { addFiles(await api.post("/api/pick", { kind })); } catch (e) { error = e.message; }
  }
  async function upload(fs) {
    const fd = new FormData(); fs.forEach((f) => fd.append("files", f));
    busy = true;
    try { addFiles(await api.form("/api/upload", fd)); } catch (e) { error = e.message; }
    busy = false;
  }
  async function run() {
    error = "";
    try {
      const j = await api.post("/api/apply", { look_id: look.id, paths: files.map((f) => f.path),
                                               strength, grain: useGrain, vignette: useVig });
      job = j;
      job = await pollJob(j.id, (x) => (job = x));
    } catch (e) { error = e.message; }
  }
  async function remove() {
    if (!confirm(`Move "${look.name}" to the Trash?`)) return;
    await api.del(`/api/looks/${look.id}`);
    selectedId = null; refresh();
  }
  async function rename() {
    const n = prompt("Rename look", look.name);
    if (n && n.trim()) { await api.patch(`/api/looks/${look.id}`, { name: n.trim() }); refresh(); }
  }
  const pct = (x) => `${Math.round(x * 100)}%`;
</script>

{#if !look}
  <div class="library">
    <div class="head">
      <div>
        <div class="label">Library</div>
        <h1 class="display">Your looks</h1>
      </div>
      <button class="btn primary" onclick={gotoLab}>+ New look</button>
    </div>
    {#if looks.length === 0}
      <div class="empty fade-up">
        <div class="swatches"><i></i><i></i><i></i></div>
        <h3>No looks yet</h3>
        <p class="muted">Teach Dump Studio a VSCO edit in Look Lab. It'll show up here, ready to
          apply to photos and videos or export as a .cube.</p>
        <button class="btn accent" onclick={gotoLab}>Open Look Lab</button>
      </div>
    {:else}
      <div class="grid">
        {#each looks as l (l.id)}
          <button class="card fade-up" onclick={() => { selectedId = l.id; files = []; job = null; }}>
            <div class="thumb">
              {#if l.has_thumb}<img src={`/api/looks/${l.id}/thumb.jpg?v=${l.created}`} alt="" />{/if}
            </div>
            <div class="meta">
              <div class="name">{l.name}</div>
              <div class="muted tiny">
                {#if l.approximate}<span class="approx">Approximate</span>
                {:else}ΔE {l.delta_e} · {l.pairs} pair{l.pairs > 1 ? "s" : ""}{/if}
              </div>
            </div>
          </button>
        {/each}
      </div>
    {/if}
  </div>
{:else}
  <div class="apply">
    <section class="canvas">
      {#if files.length === 0}
        <div class="drop fade-up">
          <h2 class="display">Apply <span class="accent">{look.name}</span></h2>
          <p class="muted">Pick photos and videos. Originals are never changed; new files go to
            a folder in Exports.</p>
          <div class="pickrow">
            <button class="btn primary lg" onclick={() => pick("files")}>Choose photos & videos…</button>
            <button class="btn lg" onclick={() => pick("folder")}>Choose a folder…</button>
          </div>
          <div style="margin-top:18px">
            <Dropzone label="…or drop files here" sub="HEIC, JPG, PNG, MOV, MP4" accept="image/*,video/*" onfiles={upload} />
          </div>
          {#if busy}<p class="muted">Copying…</p>{/if}
        </div>
      {:else}
        <div class="viewer">
          <Compare {ratio} before={thumbUrl(file.path, 1200)} beforeLabel="Original"
                   after={previewUrl} afterLabel={look.name} />
          {#if file.kind === "video"}<div class="vidnote">Video: preview shows a frame</div>{/if}
        </div>
        <div class="strip">
          {#each files as f, i (f.path)}
            <button class:on={i === cur} onclick={() => (cur = i)} title={f.name}>
              <img src={thumbUrl(f.path, 200)} alt="" loading="lazy" />
              {#if f.kind === "video"}<span class="play">▶</span>{/if}
            </button>
          {/each}
          <button class="more" onclick={() => pick("files")} title="Add more">+</button>
        </div>
      {/if}
    </section>

    <aside class="panel">
      <div class="panel-section">
        <button class="btn ghost sm back" onclick={() => (selectedId = null)}>← All looks</button>
        <div class="look-head">
          {#if look.has_thumb}<img src={`/api/looks/${look.id}/thumb.jpg?v=${look.created}`} alt="" />{/if}
          <div>
            <div class="name">{look.name}</div>
            <div class="muted tiny">{look.approximate ? "Approximate look" : `ΔE ${look.delta_e} · ${look.pairs} pair${look.pairs > 1 ? "s" : ""}`}</div>
          </div>
        </div>
        <div class="row-btns">
          <a class="btn sm" href={`/api/looks/${look.id}/cube`} download>Export .cube</a>
          <button class="btn sm ghost" onclick={() => api.post(`/api/looks/${look.id}/reveal`)}>Show in Finder</button>
        </div>
        <div class="row-btns">
          <button class="btn sm ghost" onclick={rename}>Rename</button>
          <button class="btn sm ghost danger" onclick={remove}>Delete</button>
        </div>
      </div>
      <div class="panel-section">
        <Slider label="Strength" bind:value={strength} min={0} max={maxStrength} step={0.01}
                mark={1} markLabel="Your edit" format={pct} />
        {#if Math.abs(strength - savedStrength) > 0.005}
          <div class="muted tiny strength-row">
            Saved at {pct(savedStrength)}
            <button class="link" onclick={saveStrength}>Make {pct(strength)} the default</button>
          </div>
        {/if}
        <label class="check"><input type="checkbox" bind:checked={useGrain} /> Grain
          <span class="muted tiny">{Math.round(look.grain.strength * 1000) / 10}</span></label>
        <label class="check"><input type="checkbox" bind:checked={useVig} /> Vignette
          <span class="muted tiny">{Math.round(look.vignette.strength * 100)}</span></label>
      </div>
      <div class="panel-section">
        {#if files.length}
          <div class="muted small" style="margin-bottom:10px">
            {files.filter((f) => f.kind === "photo").length} photos · {files.filter((f) => f.kind === "video").length} videos
            <button class="link" onclick={() => { files = []; job = null; }}>Clear</button>
          </div>
        {/if}
        {#if job && job.status !== "done" && job.status !== "error"}
          <div class="progress"><i style="width:{job.progress * 100}%"></i></div>
          <div class="muted tiny">{job.done}/{job.total} · {job.current}</div>
        {:else if job && job.status === "done"}
          <div class="done">
            <b>Done.</b> {job.outputs.length} file{job.outputs.length === 1 ? "" : "s"} saved.
            {#if job.errors.length}<div class="error tiny">{job.errors.join(" · ")}</div>{/if}
          </div>
          <button class="btn block" onclick={() => api.post("/api/reveal", { path: job.out_dir })}>Show in Finder</button>
        {:else}
          <button class="btn accent block lg" disabled={!files.length} onclick={run}>
            Apply to {files.length || ""} file{files.length === 1 ? "" : "s"}
          </button>
        {/if}
        {#if error || job?.status === "error"}<p class="error small">{error || job.errors.join(" · ")}</p>{/if}
      </div>
    </aside>
  </div>
{/if}

<style>
  .library { padding: 40px 48px; max-width: 1200px; margin: 0 auto; }
  .head { display: flex; align-items: flex-end; justify-content: space-between; margin-bottom: 28px; }
  .head h1 { font-size: 34px; margin-top: 4px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 20px; }
  .card { border: 1px solid var(--line); background: var(--surface); border-radius: var(--r); padding: 0; overflow: hidden; cursor: pointer; text-align: left; transition: transform .15s, box-shadow .15s; }
  .card:hover { transform: translateY(-2px); box-shadow: var(--shadow-lg); }
  .thumb { aspect-ratio: 4/5; background: var(--canvas); }
  .thumb img { width: 100%; height: 100%; object-fit: cover; }
  .meta { padding: 12px 14px; }
  .name { font-weight: 650; font-size: 15px; }
  .tiny { font-size: 12px; } .small { font-size: 13px; }
  .approx { color: #b07400; font-weight: 600; }
  .empty { text-align: center; padding: 80px 20px; max-width: 420px; margin: 0 auto; }
  .empty p { margin: 8px 0 20px; }
  .swatches { display: flex; justify-content: center; margin-bottom: 18px; }
  .swatches i { width: 56px; height: 70px; border-radius: 10px; margin: 0 -8px; box-shadow: var(--shadow); }
  .swatches i:nth-child(1) { background: linear-gradient(160deg, #f6c99a, #c9734b); transform: rotate(-8deg); }
  .swatches i:nth-child(2) { background: linear-gradient(160deg, #9fc2b8, #3a6d62); z-index: 1; }
  .swatches i:nth-child(3) { background: linear-gradient(160deg, #d9c3ef, #7a5a9e); transform: rotate(8deg); }
  .apply { display: flex; height: 100%; }
  .canvas { flex: 1; min-width: 0; background: var(--canvas); display: flex; flex-direction: column; }
  .viewer { flex: 1; position: relative; }
  .vidnote { position: absolute; top: 18px; left: 50%; transform: translateX(-50%); font-size: 12px; background: var(--surface); padding: 4px 10px; border-radius: 999px; box-shadow: var(--shadow); }
  .strip { display: flex; gap: 8px; padding: 12px 16px; overflow-x: auto; border-top: 1px solid var(--line); background: var(--surface); }
  .strip button { flex: none; width: 64px; height: 64px; padding: 0; border: 2px solid transparent; border-radius: 10px; overflow: hidden; background: var(--canvas); cursor: pointer; position: relative; }
  .strip button.on { border-color: var(--accent); }
  .strip img { width: 100%; height: 100%; object-fit: cover; }
  .play { position: absolute; bottom: 3px; right: 4px; font-size: 10px; color: #fff; text-shadow: 0 1px 3px rgba(0,0,0,.6); }
  .more { font-size: 22px; color: var(--muted); border: 1.5px dashed var(--line-2) !important; }
  .drop { max-width: 560px; margin: auto; padding: 40px 32px; text-align: center; }
  .drop h2 { font-size: 34px; }
  .drop .accent { color: var(--accent); }
  .drop p { margin: 8px 0 24px; }
  .pickrow { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; }
  .panel { width: 320px; flex: none; background: var(--surface); border-left: 1px solid var(--line); overflow-y: auto; }
  .back { margin: -6px 0 12px -10px; }
  .look-head { display: flex; gap: 12px; align-items: center; margin-bottom: 14px; }
  .look-head img { width: 52px; height: 64px; object-fit: cover; border-radius: 8px; }
  .row-btns { display: flex; gap: 6px; margin-top: 6px; }
  .row-btns a { text-decoration: none; }
  .danger { color: var(--bad); }
  .check { display: flex; align-items: center; gap: 8px; margin: 8px 0; font-size: 13px; cursor: pointer; }
  .check input { accent-color: var(--ink); width: 16px; height: 16px; }
  .strength-row { margin: 8px 0 4px; }
  .link { border: 0; background: none; color: var(--accent); cursor: pointer; padding: 0 0 0 6px; font-size: 13px; }
  .progress { height: 6px; border-radius: 6px; background: var(--line); overflow: hidden; margin-bottom: 8px; }
  .progress i { display: block; height: 100%; background: var(--accent); transition: width .3s; }
  .done { background: var(--surface-2); border: 1px solid var(--line); border-radius: var(--r-sm); padding: 12px; margin-bottom: 10px; font-size: 13px; }
  .error { color: var(--bad); }
</style>
