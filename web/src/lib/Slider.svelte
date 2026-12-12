<script>
  let { label, value = $bindable(), min = 0, max = 1, step = 0.01, format = (v) => v,
        onchange = () => {}, hint = "" } = $props();
  let pct = $derived(((value - min) / (max - min)) * 100);
</script>

<label class="row">
  <div class="top">
    <span>{label}</span>
    <span class="val">{format(value)}</span>
  </div>
  <input type="range" {min} {max} {step} bind:value oninput={onchange}
         style="--p:{pct}%" />
  {#if hint}<div class="hint">{hint}</div>{/if}
</label>

<style>
  .row { display: block; margin: 10px 0 14px; }
  .top { display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 6px; color: var(--ink-2); }
  .val { font-variant-numeric: tabular-nums; color: var(--ink); font-weight: 550; }
  .hint { font-size: 12px; color: var(--muted); margin-top: 4px; }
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
