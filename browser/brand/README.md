# Brand files

- `favicon.svg`: the tab icon. `build.py` inlines it into the page as a data URI.
- `apple-touch-icon.png` (180×180, `rsvg-convert -w 180 -h 180 favicon.svg -o apple-touch-icon.png`)
  and `og.jpg` (1200×630 social preview) are served as files at
  `https://dump.traviszane.com/dump/apple-touch-icon.png` and `/dump/og.jpg` as static files from the traviszane.com repo
  (`public/dump/`). After changing them, copy them there too.
- `og.html` is the source of `og.jpg`. Render it with:
  `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars --window-size=1200,630 --virtual-time-budget=4000 --screenshot=$PWD/og.png file://$PWD/og.html`
  then `sips -s format jpeg -s formatOptions 88 og.png --out og.jpg`.
- Colors in the dot and the photo gradients are the owner's look applied to reference colors:
  tomato red `#d03b23`, warm orange `#e97228`, skin `#ce9770`, sky `#62b1d3`, pool blue `#2797c9`.
