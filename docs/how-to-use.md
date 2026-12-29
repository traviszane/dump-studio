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

`browser/` is a one-file web version of the Look Lab and looks: create a look from
before/after pairs, set its strength (0–150%), and download your photos with it. It's
the same math as the Mac app (a test checks they fit the same LUT), and everything runs
in the browser: photos are never uploaded. Looks are kept in that browser.

`make browser` builds `browser/dist/index.html`. Put that one file on any web host.

It's live at dump.traviszane.com, which opens with Travis's look built in (he chose to make
it public). Looks you create or import are kept on your own device; **Export .cube** keeps a
copy anywhere else. **Import** takes a `.cube` file or a Dump Studio look file (`.json`, which
also keeps grain and vignette). **Share to the library** sends one look, never photos, and it
shows up in the public **Library** once Travis approves it.

Edits can be cropped, straightened or turned: each edit is lined up with its original before
the look is learned. If a pair can't be lined up, the page says which one.

On a phone, the button at the top right saves: **Save to Photos** in Carousel, **Save all** in
Edit Photos (**Save this photo** saves only the one you're looking at). It makes the files, then
opens the share sheet, where **Save Images** puts them in your camera roll. If the phone needs a
second tap for that, the button changes to **Ready. Tap to save**. Saving again without changes is
instant. Photos over 16.7 megapixels are saved a little smaller there. On Android the files are
downloaded instead (Carousel also has **Share instead**). On a Mac you get **Download**, and
**AirDrop or share** where the browser can.

In Edit Photos:

- Swipe the photo (or use the arrow keys) to see the next one, and press and hold it to compare
  with the original.
- **Make a carousel** (**Add to carousel** once you have one) sends your photos and look to the
  Carousel tab. Photos that are already there aren't added twice.
- The **×** on a thumbnail takes that photo out of the list, and **Undo** in the message puts it back.
- Your list is still there after a refresh or a closed tab. **Start over** empties it.

Anything slow (reading photos, making slides, saving) shows its progress and has a **Cancel** button.
Each tab has its own address, so a refresh stays where you were and Back goes to the last tab.

## Carousel maker

The carousel maker is in the browser version (the Mac app links to it). It opens on the **Carousel** tab. Pick or drop in a batch of photos and videos (up
to 180; above that it leaves out near-duplicates and the weakest shots). It builds an
Instagram carousel of up to 20 slides:

- **Moments:** photos taken close together (by the camera's date) stay on the same
  slide, and near-duplicates are never split up.
- **Order:** by time, or **Color flow**, which walks from one palette to the next.
- **Slides:** auto picks about 3 to 4 photos a slide; the slider sets your own count.
  Slides stay even in size. **Even out automatically** goes
  back to auto.
- **Adding more:** **+ Add more** puts new photos in by date. Slides you changed by hand stay as
  you left them, and photos you already have are skipped.
- **Layouts:** mosaic, grid, polaroid, film strip and scrapbook, with gap, margin,
  rounded corners, a background (auto from the photos, a solid color or your palette)
  and an optional date caption from the camera date.
- **Big photo:** the best photo on each slide (sharp, well exposed, with faces) gets
  the biggest spot. Crops keep faces and the main subject in frame. Where the browser
  has no face detector, it guesses from skin tones and detail.
- **Editing:** tap a photo for Swap, Make it big, move it to the slide before or
  after, Keep here, zoom and drag to reframe (pinch on a phone), or Remove. On a computer you can
  drag a photo onto another to swap them, or onto a slide in the strip to move it, and use the
  arrow keys to change slides.
  **Earlier** and **Later** move a whole slide.
  **Lock** keeps a slide as it is; **Shuffle** rebuilds the others. Undo and redo
  work for everything (Cmd-Z).
- **Look:** pick one of your looks and its strength to grade every slide. The slide you're on
  changes as you move the slider. On a phone, settings are under the slide: Look, Style,
  Spacing and Slides.
- **Videos:** each video is scored second by second (faces, motion, sharpness) and the
  best stretch is used. Its crop follows the subject and moves smoothly. Videos are
  spread across slides, at most an even share on each. **Play** shows a video slide
  moving, with your look on it. **Video clips up to** sets the longest
  clip, 2 to 60 seconds; every clip on a slide is trimmed to the shortest one there.
- **Export:** photo slides are 1080 px wide JPGs at quality 95. Slides with video are
  looping MP4s (H.264, 30 fps, 60 s at most) with the look applied. Files are
  named 01 to 20 in posting order. On a phone, **Save to Photos** sends them to your camera roll.
  A video slide takes a little longer to make than to watch, so keep the tab open while it works.
- **Sound:** video slides keep their sound; if a slide has several videos you hear the biggest
  one that has any. Turn off **Keep the sound** for silent slides. Browsers that can't write AAC
  sound (Firefox, older Safari) make silent videos, and the page says so.
- **Picking up later:** the photos, videos and layout are kept in this browser, so a refresh or
  a closed tab doesn't lose them. **Start over** deletes them; **Bring back my last carousel**
  undoes that until you close the page. If you open Dump Studio in a second tab, your work moves
  there, and the first tab says so. Private tabs can't keep anything, and very large batches may
  not fit (the page says so in both cases).

Size is 4:5 (1080 x 1350) or 3:4 (1080 x 1440).

Videos need Chrome, Edge or Safari 16.4 or later. iPhone videos in HEVC play in Safari,
and in Chrome on a Mac; if a video can't be read, the carousel says so and leaves it
out. Where the browser can't make MP4s, video slides download as a still JPG instead.
