<script>
  let { gotoLooks } = $props();
</script>

<div class="soon fade-up">
  <div class="stack">
    <div class="slide s1"><i style="grid-row:span 2"></i><i></i><i></i></div>
    <div class="slide s2"><i></i><i style="grid-column:span 2"></i><i></i></div>
    <div class="slide s3"><i style="grid-column:span 2;grid-row:span 2"></i></div>
  </div>
  <div class="label">Carousel maker</div>
  <h1 class="display">Your camera roll, as a carousel.</h1>
  <p class="muted">The carousel maker lives on the Dump Studio site. Drop in a batch of photos and
    videos and get up to 20 collage slides. They stay in your browser and are never uploaded. To
    use one of your looks there, export its .cube here and import it on the site.</p>
  <a class="btn accent" style="text-decoration: none" href="https://dump.traviszane.com/" target="_blank" rel="noopener">Open the carousel maker ↗</a>
  <button class="btn ghost" onclick={gotoLooks}>See your looks</button>
</div>

<style>
  .soon { max-width: 560px; margin: 0 auto; padding: 72px 32px; text-align: center; }
  h1 { font-size: 40px; line-height: 1.05; margin: 8px 0 12px; }
  p { font-size: 15px; margin-bottom: 24px; }
  .stack { display: flex; justify-content: center; gap: 14px; margin-bottom: 36px; }
  .slide { width: 120px; aspect-ratio: 4/5; background: var(--surface); border-radius: 8px; box-shadow: var(--shadow-lg); padding: 6px; display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; gap: 5px; }
  .s1 { transform: rotate(-6deg) translateY(8px); } .s3 { transform: rotate(6deg) translateY(8px); }
  .slide i { border-radius: 4px; }
  .s1 i:nth-child(1) { background: linear-gradient(160deg, #f6c99a, #c9734b); }
  .s1 i:nth-child(2) { background: linear-gradient(160deg, #9fc2b8, #3a6d62); }
  .s1 i:nth-child(3) { background: linear-gradient(160deg, #f4d77c, #c98a1b); }
  .s2 i:nth-child(1) { background: linear-gradient(160deg, #d9c3ef, #7a5a9e); }
  .s2 i:nth-child(2) { background: linear-gradient(160deg, #ffb3a0, #ff5a36); }
  .s2 i:nth-child(3) { background: linear-gradient(160deg, #b8d4f0, #4a7bb0); }
  .s3 i { background: linear-gradient(160deg, #a7d6b7, #2f8f6b); }
</style>
