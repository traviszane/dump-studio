<script>
  let { label, value = $bindable(), min = 0, max = 1, step = 0.01, format = (v) => v,
        onchange = () => {}, hint = "", mark = null, markLabel = "" } = $props();
  let pct = $derived(((value - min) / (max - min)) * 100);
  let markPct = $derived(mark == null ? null : ((mark - min) / (max - min)) * 100);
</script>

<label class="row">
  <div class="top">
    <span>{label}</span>
    <span class="val">{format(value)}</span>
  </div>
  <div class="track" class:labeled={markLabel && markPct != null}>
    <input type="range" {min} {max} {step} bind:value oninput={onchange}
           ondblclick={() => { if (mark != null) { value = mark; onchange(); } }}
           style="--p:{pct}%" />
    {#if markPct != null && markPct > 0 && markPct < 100}
      <span class="mark" style="left:{markPct}%" title={markLabel}></span>
      {#if markLabel}<span class="mark-label" style="left:{markPct}%">{markLabel}</span>{/if}
    {/if}
  </div>
  {#if hint}<div class="hint">{hint}</div>{/if}
</label>

<style>
  .row { display: block; margin: 10px 0 14px; }
  .top { display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 6px; color: var(--ink-2); }
  .val { font-variant-numeric: tabular-nums; color: var(--ink); font-weight: 550; }
  .hint { font-size: 12px; color: var(--muted); margin-top: 4px; }
  .track { position: relative; }
  .mark { position: absolute; top: 50%; width: 2px; height: 10px; margin: -5px 0 0 -1px;
          background: var(--muted); border-radius: 1px; pointer-events: none; }
  .track.labeled { padding-bottom: 12px; }
  .mark-label { position: absolute; top: calc(50% - 6px + 14px); transform: translateX(-50%); font-size: 10px;
                color: var(--muted); white-space: nowrap; pointer-events: none; }
  input[type="range"] {
    -webkit-appearance: none; appearance: none; width: 100%; height: 4px; border-radius: 4px;
    background: linear-gradient(to right, var(--ink) var(--p), var(--line-2) var(--p));
    outline: none; margin: 4px 0;
  }
  input[type="range"]::-webkit-slider-thumb {
    -webkit-appearance: none; width: 16px; height: 16px; border-radius: 50%; background: var(--surface);
    border: 1.5px solid var(--ink); box-shadow: var(--shadow); cursor: pointer;
  }
</style>
