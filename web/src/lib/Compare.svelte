<script>
  /** Before/after slider. Images keep their aspect ratio and fit the available space. */
  let { before, after, beforeLabel = "Before", afterLabel = "After", ratio = 1.333,
        overlay = null } = $props();
  let pos = $state(0.5);
  let cw = $state(0), ch = $state(0);
  let dragging = $state(false);
  let box;

  let size = $derived.by(() => {
    if (!cw || !ch) return { w: 0, h: 0 };
    const pad = 48;
    let w = cw - pad, h = w / ratio;
    if (h > ch - pad) { h = ch - pad; w = h * ratio; }
    return { w: Math.round(w), h: Math.round(h) };
  });

  function move(e) {
    const r = box.getBoundingClientRect();
    pos = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  }
  function down(e) { dragging = true; box.setPointerCapture(e.pointerId); move(e); }
  function key(e) {
    if (e.key === "ArrowLeft") pos = Math.max(0, pos - 0.05);
    if (e.key === "ArrowRight") pos = Math.min(1, pos + 0.05);
  }
</script>

<div class="stage" bind:clientWidth={cw} bind:clientHeight={ch}>
  {#if size.w}
    <div class="frame" style="width:{size.w}px;height:{size.h}px" bind:this={box}
         onpointerdown={down} onpointermove={(e) => dragging && move(e)}
         onpointerup={() => (dragging = false)} role="slider" tabindex="0"
         aria-valuenow={Math.round(pos * 100)} aria-label="Compare" onkeydown={key}>
      {#if overlay}
        <img src={overlay} alt="" class="full" />
      {:else}
        <img src={after} alt={afterLabel} class="full" />
        <img src={before} alt={beforeLabel} class="full" style="clip-path: inset(0 {100 - pos * 100}% 0 0)" />
        <div class="handle" style="left:{pos * 100}%">
          <div class="knob">
            <svg width="18" height="18" viewBox="0 0 18 18"><path d="M6 4 2 9l4 5M12 4l4 5-4 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </div>
        </div>
        <span class="tag left" class:dim={pos < 0.12}>{beforeLabel}</span>
        <span class="tag right" class:dim={pos > 0.88}>{afterLabel}</span>
      {/if}
    </div>
  {/if}
</div>

<style>
  .stage { position: absolute; inset: 0; display: grid; place-items: center; }
  .frame {
    position: relative; border-radius: 6px; overflow: hidden; box-shadow: var(--shadow-lg);
    cursor: ew-resize; touch-action: none; user-select: none; outline: none;
    background: #000;
  }
  .full { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; pointer-events: none; }
  .handle { position: absolute; top: 0; bottom: 0; width: 2px; margin-left: -1px; background: #fff; box-shadow: 0 0 12px rgba(0,0,0,.35); pointer-events: none; }
  .knob {
    position: absolute; top: 50%; left: 50%; width: 38px; height: 38px; margin: -19px 0 0 -19px;
    border-radius: 50%; background: #fff; color: #1d1b18; display: grid; place-items: center;
    box-shadow: 0 4px 14px rgba(0,0,0,.3);
  }
  .tag {
    position: absolute; top: 12px; padding: 4px 10px; border-radius: 999px; font-size: 12px;
    font-weight: 600; color: #fff; background: rgba(0,0,0,.45); backdrop-filter: blur(10px);
    transition: opacity .2s; pointer-events: none;
  }
  .tag.left { left: 12px; } .tag.right { right: 12px; }
  .tag.dim { opacity: 0; }
</style>
