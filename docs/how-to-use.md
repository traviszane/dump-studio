# How to use Dump Studio

Start it with `make run` (first time: `make setup`). It opens http://127.0.0.1:8765.
Everything runs on your Mac; your files live in `~/Pictures/Dump Studio/`.

## Look Lab: learn a VSCO look

1. Open **Look Lab**. Drop an **original** photo on the left and the **same photo after your
   VSCO edit** on the right. Crops and small straightening are fine.
2. Add more pairs with **+ Add another pair**. Pairs with different colors (skin, sky,
   greenery, night) make the look more accurate.
3. Click **Learn look**. You get an accuracy score (under 2 means the difference is
   invisible to most people), a before/after slider (**vs VSCO**, **vs Original**) and a
   **Heatmap** showing where the learned look differs from your edit.
4. Adjust **Strength**, **Grain** and **Vignette** if you like, name the look and **Save look**.

No originals? Click **Use edited photos only**. The look is estimated from your edits and
labeled **Approximate**. Drop any photo to try it on.

## Looks: export and apply

- **Export .cube** to use the look in Lightroom, CapCut, Resolve, etc. (grain and vignette are
  Dump Studio extras and aren't in the .cube).
- Pick a look, then **Choose photos & videos…** or **Choose a folder…**. Set strength, then
  **Apply**. New files go to `~/Pictures/Dump Studio/Exports/`; originals are never changed.
  Videos keep their audio; iPhone HDR videos are converted to standard range.

## Dump Builder

Coming in the next build step.
