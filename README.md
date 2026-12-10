# Borderline

A browser-based alternate-history map editor (Equal Earth projection). Static site: no build step, no server.

## Features
- **Paint** territories with any colour (click). Alt-click picks a colour, right-click clears it.
- **Select** one or many territories, rename, recolour, **merge** or delete them.
- **Borrow borders**: choose an era (1938, 1945, 1960, 1994, 2000, today), pick a country and drop its borders onto your map, optionally cutting it out of the territories underneath (e.g. today's Ukraine out of the USSR).
- **Reference image**: load your 1936 map (or any image) over the map, set opacity/scale and drag it into place with the Align tool.
- **Views**: jump to the 14 regions you exported from QGIS.
- **Export PNG** at any width (default 4724 px), whole world or current view, with a transparent background outside the globe.
- Undo/redo, Save/Open project (JSON), automatic session restore.

## Run locally
Open `index.html` in a browser (works from `file://`).

## Publish on GitHub Pages
```
git init
git add .
git commit -m "Borderline map editor"
git branch -M main
git remote add origin https://github.com/<you>/<repo>.git
git push -u origin main
```
Then on GitHub: Settings → Pages → Deploy from branch → `main` / root.

## Data
- Historical borders: [aourednik/historical-basemaps](https://github.com/aourednik/historical-basemaps) (GPL-3.0). Borders are approximate; the 1938 set is the closest to 1936.
- Modern borders: [Natural Earth](https://www.naturalearthdata.com/) (public domain), 1:50m.
- Libraries bundled in `lib/`: d3 (ISC) and polygon-clipping (MIT).
