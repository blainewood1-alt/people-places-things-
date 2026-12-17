# Blaine Wood | Photo

People + Places + Things. Photography portfolio and print shop for Blaine, a photographer based in Atlanta, GA.

A static site published with GitHub Pages from the `main` branch. Any change merged to `main` goes live within a minute or two.

- All content lives in `content/site.json`: Portfolio galleries, Commissions shoots, print sets, single prints and the Home/About page text. Photo paths are relative to `images/`.
- Pages (`index.html`, `portfolio.html`, `prints.html`, `about.html`, `contact.html`) are generated from it by `tools/build_site.py`. Run `python3 tools/build_site.py` after editing site.json by hand.
- `tools/site.css` and `tools/site.js` are copied to the root by the build.
- `images/`: all photos, resized for the web (1600 px long edge; the home photo 2400 px).

## Website editor

- **Online:** open `https://blainewoodphoto.com/editor/`. Reorder photos by dragging, rename them, add new photos (they're resized in the browser), copy photos between galleries, shoots, sets and single prints, and edit page text. Publish commits `content/site.json` and any new photos to `main`; the "Build site" workflow (`.github/workflows/build.yml`) then rebuilds the pages. Publishing needs a fine-grained GitHub token with Contents: Read and write on this repository (Settings in the editor explains the steps). The token is kept only in that browser.
- **On a computer with the repo:** `python3 tools/editor_server.py`, then open `http://localhost:8000/editor/`. Publish there writes to disk and rebuilds; commit and push as usual.
