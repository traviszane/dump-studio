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
   Strength runs from 0% (off) to 150%: 100% matches your VSCO edit (the tick on the slider;
   double-click the slider to snap back to it), lower tones the look down, higher pushes it
   further. The strength you save becomes the look's default.

No originals? Click **Use edited photos only**. The look is estimated from your edits and
labeled **Approximate**. Drop any photo to try it on.

## Looks: export and apply

- **Export .cube** to use the look in Lightroom, CapCut, Resolve, etc. (grain and vignette are
  Dump Studio extras and aren't in the .cube).
- Pick a look, then **Choose photos & videos…** or **Choose a folder…**. The look opens at its
  saved strength; move the slider to change it for this batch, or click **Make … the default**
  to save the new strength with the look. Then **Apply**. New files go to `~/Pictures/Dump Studio/Exports/`; originals are never changed.
  Videos keep their audio; iPhone HDR videos are converted to standard range.

## In a browser (no install)

`browser/` is a one-file web version of the Look Lab and looks: learn a look from
before/after pairs, set its strength (0–150%), and download your photos with it. It's
the same math as the Mac app (a test checks they fit the same LUT), and everything runs
in the browser: photos are never uploaded. Looks are kept in that browser.

`make browser` builds `browser/dist/index.html`. Put that one file on any web host.

It's live at dump.traviszane.com. There, **Your private looks** (under the looks list)
signs you in with a password so your own looks are kept in your account and open on any
of your devices, and nobody else can see them. Looks you save or import while signed in
go to your account; **Move to my account** moves a look from this device. **Import** takes a
`.cube` file or a Dump Studio look file (`.json`, which also keeps grain and vignette).
Never build the public page with `--preset`: that would put your look in it.
Not in the browser version yet: video, cropped or rotated edits (export edits uncropped),
and the Dump Builder.

## Dump Builder

Coming in the next build step.
