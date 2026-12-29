---
name: dump-studio-dev
description: Develop, test and debug Dump Studio (Look Lab LUT fitting and Dump Builder collages). Use when changing the Python backend, the Svelte UI, the LUT/grain/vignette math, collage distribution or layouts, video rendering, or when verifying the app end to end.
---

# Developing Dump Studio

Read `AGENTS.md` first; it is the source of truth for rules and the folder map.

## Everyday loop

1. Branch: `git checkout -b feat/<topic>`.
2. Backend change → add/adjust a test in `tests/` → `make test`.
3. UI change → `make run` (port 8765) and `cd web && npm run dev` (port 5173, hot reload).
4. Before committing: `make test && make build`.

## Testing without real photos

- `dump_studio.synth.scene(h, w, seed)` makes a photo-like image; `synth.vsco_like(img)` is a
  known look; `synth.edited_version(img)` adds crop, 1.5° rotation, vignette and grain with
  known values (`synth.TRUE_VIGNETTE`, `synth.TRUE_GRAIN`).
- Demo pair on disk: `.venv/bin/python -m dump_studio.synth <folder>`.
- Never commit media; `.gitignore` blocks image/video/.cube files.

## Look Lab accuracy checklist

When touching `looks/`:
- `tests/test_lut_fit.py` must stay green: known transform recovered (mean ΔE2000 < 0.5 on
  seen colors, < 1.5 on the whole cube), full pipeline ΔE < 1.5, vignette within 0.08,
  grain within 0.012.
- Print the recovered numbers for a 2000×1500 synthetic pair (see the test for the call)
  and compare with the truth before and after your change.
- The strength slider relies on `cube.blend` being exact (trilinear is linear in nodes).

## Browser version

- `make browser` builds one file. Test it over http (not `file://`), with a new file name or a
  hard reload each time: simple servers let the browser cache the old page.
- To test phone sharing on a computer, stub `navigator.canShare` and make `navigator.share`
  reject once with `NotAllowedError`.
- Check changes in Safari's engine as well as Chrome: seeking, HEIC, IndexedDB files and canvas
  limits all behave differently there, and iPhones only have that engine.
- Look at 390×664, 375×548 (iPhone SE), 844×340 (sideways), 820×1080 and 1440×820. Class names are
  global across `app.js` and `carousel.js`: search `style.css` before you add one.
- Touch `renderRGBA`? `node browser/tests/render.test.js` compares it with the plain math.

## Video

- `ffmpeg` here has no zscale/libplacebo. HDR (HLG/PQ) → SDR is a LUT (`media/video.py`
  `compose_lut`). Don't add filters that need zscale.
- Check output with `ffprobe -show_streams` (bt709 tags, yuv420p, audio present).

## Debugging the server

- API lives under `/api`; OpenAPI docs at http://127.0.0.1:8765/docs.
- User data is in `~/Pictures/Dump Studio/`; set `DUMP_STUDIO_HOME=/tmp/ds` to use a scratch
  home while debugging.
