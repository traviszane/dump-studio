"""Build browser/dist/index.html: one self-contained page (no server needed).

Usage: python browser/build.py [--preset path/to/look.cube --preset-report report.json]
The preset is optional; without it the page starts with no looks.
"""
import argparse, base64, json, pathlib
import numpy as np

here = pathlib.Path(__file__).parent
ap = argparse.ArgumentParser()
ap.add_argument("--preset"); ap.add_argument("--preset-report"); ap.add_argument("--preset-name", default="Your VSCO look")
ap.add_argument("--out", default=str(here / "dist" / "index.html"))
a = ap.parse_args()

src = lambda n: (here / "src" / n).read_text()
core, worker, app, css, html = src("core.js"), src("worker.js"), src("app.js"), src("style.css"), src("index.html")
align, dump, mp4, carousel = src("align.js"), src("dump.js"), src("mp4.js"), src("carousel.js")
for name, text in [("core", core), ("worker", worker), ("app", app), ("align", align), ("dump", dump), ("mp4", mp4), ("carousel", carousel)]:
    assert "</script" not in text.lower(), name

preset = ""
if a.preset:
    import sys
    sys.path.insert(0, str(here.parent / "src"))
    from dump_studio.looks import cube
    lut = cube.read_cube(a.preset)  # (n, n, n, 3), [r, g, b]
    u16 = np.round(np.clip(lut, 0, 1) * 65535).astype("<u2").reshape(-1)
    rep = json.loads(pathlib.Path(a.preset_report).read_text()) if a.preset_report else {}
    p = {"name": a.preset_name, "lut16": base64.b64encode(u16.tobytes()).decode(),
         "vignette": rep.get("vignette"), "grain": rep.get("grain"),
         "deltaE": round(rep["delta_e"], 2) if "delta_e" in rep else None}
    preset = "window.DUMP_PRESET = " + json.dumps(p).replace("<", "\\u003c") + ";"

# favicon: browser/brand/favicon.svg inlined as a data URI (og.jpg and apple-touch-icon.png are
# served as files by the site; see browser/brand/README.md)
import urllib.parse
fav = "data:image/svg+xml," + urllib.parse.quote(" ".join((here / "brand" / "favicon.svg").read_text().split()))
html = html.replace("/*FAVICON*/", fav)
out = (html.replace("/*STYLE*/", css).replace("/*WORKER*/", core + "\n" + align + "\n" + worker)
       .replace("/*PRESET*/", preset).replace("/*APP*/", "\n".join([core, align, dump, mp4, app, carousel])))
pathlib.Path(a.out).parent.mkdir(parents=True, exist_ok=True)
pathlib.Path(a.out).write_text(out)
print(a.out, f"{len(out)/1024:.0f} KB")
