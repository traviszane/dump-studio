# AGENTS.md

The single source of instructions for any coding agent (Claude Code, Google Antigravity,
Gemini CLI, Codex, Cursor, etc.). `CLAUDE.md` only imports this file. Keep this file current.

## What this project is

Dump Studio is a local Mac app that replaces a VSCO + Canva workflow. **Look Lab** learns a
VSCO edit from pairs of original + edited photos and saves it as a 33³ `.cube` LUT plus grain
and vignette settings, then applies it to photos and videos in bulk. **Dump Builder** turns a
big batch of photos and videos into an Instagram carousel of up to 20 collage slides (JPG for
photo slides, looping MP4 for slides with video). It is a FastAPI backend plus a Svelte UI at
http://127.0.0.1:8765. All processing is on-device: no network calls, no paid APIs, $0.

## Where things live (read this first in any tool)

Work on this project happens in several tools (Claude Code on the Mac, Claude Duet in the
cloud, Antigravity). GitHub `main` is the one shared copy of the code: pull before you start,
push at every stopping point.

- **Browser version** (`browser/`): Look Lab, the photo carousel maker, a public library of
  looks and an About page, all in the browser. Live at https://dump.traviszane.com. That site is
  served by the `traviszane/traviszane.com` repo: `src/dump/app.html` there is a copy of
  `python browser/build.py --preset private/looks/travis-vsco.cube --preset-report
  private/looks/travis-vsco.json --preset-name "Travis's look"`, so after changing `browser/`,
  rebuild, copy it over and merge that to the site repo's `main`, which publishes by itself. See "Dump Studio"
  in its AGENTS.md (library routes, limits, admin).
- **The owner's VSCO look** was fitted from his 4 before/after pairs on 2026-12-13 (match
  ΔE 0.72; grain 0.0043/0.3, vignette 0.03/0.16). He chose to make it public: it's built into
  the page as the first look for every visitor. The `.cube` and report stay in `private/looks/`
  (gitignored): never commit them as files here. Don't ask him for the example photos again;
  the look is done.
- **Visitors' looks** stay on their own device (IndexedDB) with "Export .cube". "Share to the
  library" sends one look (never photos) to a queue the owner approves at
  https://dump.traviszane.com/#admin (password sign-in; no tab or link to it).
- **Mac app** (FastAPI + Svelte, below): Look Lab with the strength slider. The carousel maker
  exists only in the browser version (photos, videos, sound, autosave); the Mac app's Dump
  Builder tab links to it on purpose, so don't build a second one.

## How to run

Needs Python 3.11+, Node 20+, ffmpeg (`brew install ffmpeg`) and `make`.

```bash
make setup    # once: .venv, Python + web deps, face model, pre-commit test hook
make run      # start the app at http://127.0.0.1:8765 (builds the UI if missing)
make test     # all tests, offline, synthetic media only
make build    # rebuild the UI into src/dump_studio/static/
```

UI development with hot reload: `make run` in one terminal, `cd web && npm run dev` in
another (Vite on :5173 proxies `/api` to :8765).

Make a synthetic demo pair: `.venv/bin/python -m dump_studio.synth ~/Desktop/pairs`.

## Folder map

| Path | What it holds |
|---|---|
| `config.toml` | Server host/port, home folder, LUT fit settings, dump limits |
| `src/dump_studio/server.py` | FastAPI app: all `/api/*` routes, serves the built UI |
| `src/dump_studio/jobs.py` | Background jobs (bulk apply, export) with progress |
| `src/dump_studio/media/` | `io.py` photos (HEIC, EXIF, P3→sRGB); `video.py` ffprobe/ffmpeg, HDR→SDR |
| `src/dump_studio/looks/` | Look Lab: `align`, `lut_fit`, `fit` (pipeline), `effects` (grain/vignette), `approx`, `cube`, `color`, `store`, `apply` |
| `src/dump_studio/dump/` | Dump Builder (analysis, distribution, layouts, render, export) |
| `src/dump_studio/synth.py` | Procedural test photo + known "VSCO-like" look (tests and demos) |
| `browser/` | One-file web version: `core.js` (LUT fit, port of `looks/`; its fast `renderRGBA` is held to the plain math by `browser/tests/render.test.js`), `align.js` (lines up cropped or rotated edits; tested by `tests/test_browser_align.py`), `dump.js` (carousel planning and layouts, Node-tested in `browser/tests/dump.test.js`), `mp4.js` (BT.709 frame conversion and MP4 writer for video slides with AAC sound, tested in `browser/tests/mp4.test.js`), `app.js` + `carousel.js` (UI; `app.js` also has the library, sharing and `#admin`); `build.py` makes `dist/index.html` |
| `web/` | Svelte + Vite UI source; builds to `src/dump_studio/static/` (gitignored) |
| `tests/` | pytest suite; offline; never reads real photos |
| `docs/how-to-use.md` | End-user guide |
| `.agents/skills/` | Agent Skills; `.claude/skills` is a symlink to it |
| `private/` | Gitignored. Personal files only; never referenced by committed code |

User data lives **outside the repo** in `~/Pictures/Dump Studio/` (`Looks/`, `Projects/`,
`Exports/`, `.lab/`). Tests set `DUMP_STUDIO_HOME` to a temp folder.

## Rules

1. **Media never leaves the Mac.** No network calls at runtime, no cloud or paid APIs, no
   telemetry. The server binds to 127.0.0.1 only. The only download is the MediaPipe face
   model fetched once by `make setup`.
2. **No photos, videos or LUT files in the repo.** `.gitignore` blocks them; tests generate
   media in code (`dump_studio.synth`).
3. **Never modify the user's originals.** Read them in place; write only under the home
   folder or an export folder.
4. **Tests must pass before every commit.** Run `make test`. The pre-commit hook enforces
   this once `make setup` has run.
5. **Nothing posts publicly without human approval.** The app exports files; a human posts.
6. **Private data never goes in the repo.** Personal files go in `private/`.
7. Paths, ports and tunables are set in `config.toml`, never hard-coded.
8. $0 to run: free, open-source dependencies only.
9. Work on branches (`feat/...`, `fix/...`); `main` stays releasable.
10. No agent-specific commands or hooks: anything an agent needs is a `make` target or a
    skill in `.agents/skills/`.

## Key algorithms (keep in sync with code)

- **Alignment** (`looks/align.py`): same aspect → resize; otherwise SIFT on CLAHE gray +
  RANSAC similarity, refined with ECC. The original is warped into the edit's frame.
- **LUT fit** (`looks/lut_fit.py`): sparse least squares over the 33³ grid: trilinear data
  term + second-difference smoothness + weak pull toward a global affine color fit, solved
  with preconditioned CG. Multiple pairs = more samples.
- **Pipeline** (`looks/fit.py`): alternate LUT fit and vignette estimate (3 rounds), grain from
  a full-res crop (robust std + autocorrelation width), score = mean CIEDE2000 on 15%
  held-out pixels after a σ 2.5 blur (color only, grain excluded).
- **Strength** (`cube.blend`, `fit.render`): one number scales the whole look. The LUT is mixed
  with the identity LUT (exact, since trilinear lookup is linear in the nodes); above 1 it
  extrapolates and clips to [0, 1]. Grain and vignette scale by the same number. Range is
  0 to `[look].max_strength` (1.5); each saved look stores its default in `look.json`.
- **Browser alignment** (`browser/src/align.js`): small SIFT + RANSAC similarity on 500 px copies
  (larger ones if unsure), then patch correlation across the frame refines it to an affine. A
  pair is accepted only if 30+ patches agree or 20+ features do.
- **Browser sharing** (`makeSharer` in `app.js`): phones allow the share sheet only right after a
  tap, so finished files are kept and the next tap shares them with nothing awaited first. The files
  are good until something on the slides changes. iPhones share, Android downloads, and a phone that
  can't share that many files at once downloads them.
- **Browser layout** (`style.css`): at 860 px and under, the slide, the slide strip and one group of
  settings (`#dPanels`) fit on one screen; undo, redo and Save sit in the header; messages lie over
  the slide so nothing jumps. Phones on their side (480 px high or less) get two columns with the
  tabs in the header, and short phones (iPhone SE) get smaller thumbnails. On a computer everything
  fits the window without scrolling, and picking a photo must not move the strip.
- **Browser phone memory**: iPhones give a page a few hundred MB of canvas and then draw nothing. On
  touch devices (`PHONE` in `app.js`) photos over 16.7 megapixels are saved smaller, carousel
  previews share a pixel budget (`PREVIEW_ROOM`, `previewSide`, `tidy` in `carousel.js`), and Edit
  Photos keeps files and small thumbnails, never opened full-size photos.
- **Browser autosave** (`keeper` and `claim` in `app.js`): the carousel goes to IndexedDB
  `dump-studio-carousel` and the Edit Photos list to `dump-studio-edit`. Only one tab writes: the
  newest asks the other to save and let go (BroadcastChannel), and takes the Web Lock after a second
  if it's frozen, as old tabs on phones are.
- **Browser video slides** (`firstFrame`, `seekTo` in `carousel.js`): each frame is reached by
  seeking. Playing and pausing overshoots by up to three frames in Safari.
- **Browser look rendering** (`renderRGBA` in `core.js`): grain is kept for the last few sizes and the
  lookup is written out, because it runs on every video frame. `lookup()` is the plain version.
- **Browser photo order** (`photoTime` in `carousel.js`, `exifTime` in `dump.js`): the camera's date
  with its UTC offset, from JPEG, PNG and HEIC; the file's date only when there is none.
- **Video looks** (`media/video.py`): HDR→SDR is folded into the LUT (65³) so ffmpeg `lut3d`
  does everything; vignette via a 16-bit mask + `blend`, grain via a looped grain clip +
  `grainmerge`. Audio copied, metadata kept.

## Skills

Skills live in `.agents/skills/<name>/SKILL.md` (Agent Skills format: YAML frontmatter with
`name` and `description`, then instructions). `.claude/skills` is a symlink to
`../.agents/skills`. On Windows, enable symlinks (`git config core.symlinks true`).

- `dump-studio-dev`: how to develop, test and debug Dump Studio.

## GitHub Actions

- `test.yml`: on every push and PR: install ffmpeg, `make setup`, `make test`, `make build`.
