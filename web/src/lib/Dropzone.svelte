<script>
  /** Drop files or click to choose. `files` callback receives File[]. */
  let { label = "Drop files", sub = "", accept = "image/*", multiple = true, onfiles,
        compact = false, preview = null } = $props();
  let over = $state(false);
  let input;
  function drop(e) {
    e.preventDefault(); over = false;
    const fs = [...e.dataTransfer.files];
    if (fs.length) onfiles(multiple ? fs : fs.slice(0, 1));
  }
</script>

<button type="button" class="dz" class:over class:compact class:has={preview}
        ondragover={(e) => { e.preventDefault(); over = true; }}
        ondragleave={() => (over = false)} ondrop={drop} onclick={() => input.click()}>
  {#if preview}
    <img src={preview} alt="" />
  {:else}
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M12 16V4m0 0-4.5 4.5M12 4l4.5 4.5"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg>
    <span class="l">{label}</span>
    {#if sub}<span class="s">{sub}</span>{/if}
  {/if}
  <input bind:this={input} type="file" {accept} {multiple} hidden
         onchange={(e) => { const fs = [...e.target.files]; if (fs.length) onfiles(fs); e.target.value = ""; }} />
</button>

<style>
  .dz {
    width: 100%; min-height: 120px; border: 1.5px dashed var(--line-2); border-radius: var(--r);
    background: var(--surface-2); display: flex; flex-direction: column; align-items: center;
    justify-content: center; gap: 6px; cursor: pointer; color: var(--ink-2); padding: 16px;
    transition: border-color .15s, background .15s; overflow: hidden; position: relative;
  }
  .dz.compact { min-height: 0; aspect-ratio: 4/5; padding: 8px; }
  .dz:hover, .dz.over { border-color: var(--accent); background: var(--accent-soft); color: var(--ink); }
  .dz.has { border-style: solid; border-color: var(--line); padding: 0; }
  .dz img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .l { font-weight: 600; font-size: 13px; }
  .s { font-size: 12px; color: var(--muted); text-align: center; }
</style>
