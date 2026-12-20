# The Thirteenth Frequency — book preview site

**Live:** https://thirteenth-frequency.onrender.com — every push to `main` redeploys it (Render Blueprint `render.yaml`).

A single static site that lets anyone read *The Thirteenth Frequency* (Book One of the
Malkin College Mysteries) in their browser, the way opening a PDF does: the front cover
first, then the full book — scroll, turn pages, zoom, jump anywhere.

Built as plain HTML/CSS/JS with a locally vendored copy of **PDF.js 6.5.438** (Apache-2.0).
No build step, no server, no external requests: everything is served from `public/`.

```
render.yaml            Render Blueprint (static site, free plan)
public/                ← the published site (Render's Publish Directory)
  index.html           cover gate + reader shell
  reader.css           all styling (dark navy / brass, responsive)
  reader.js            PDF.js reader: lazy page rendering, zoom, thumbnails, navigation
  assets/
    story.pdf          the short-edition text (16 pages — copy of the story PDF)
    front-cover.jpg    front cover, 1654 px (rendered from the cover PDF, page 3)
    front-cover-860.jpg  860 px preview for the gate and phones
    favicon.svg        the three-circle mark
  vendor/pdfjs/        PDF.js runtime (pdf.min.mjs, worker, cmaps, fonts, wasm, icc, LICENSE)
```

## How it behaves

- **Cover gate (`/`)** — the front cover, title, tagline, blurb, "Open the book".
- **Reader** — page 1 is the front cover, pages 2–17 are the 16 story pages.
  - Continuous scroll like a PDF viewer; the page indicator, sidebar highlight and URL
    hash (`#p=12`) follow your position.
  - Toolbar: back to cover, pages panel, prev/next, page-number jump, zoom −/+, fit
    width (0) / fit page (9), full screen (F).
  - Keyboard: `←` `→` turn pages, `Home` / `End`, `+` / `−` zoom, `0` fit width,
    `9` fit page, `T` pages panel, `F` full screen, `Esc` closes the panel on phones.
  - Touch: natural scroll, pinch to zoom, sidebar slides over the page.
  - Pages render lazily and are released when far from the viewport, so only a few
    canvases exist at once. Deep links: `/#p=21` opens straight to page 21.
- Opening the cover again remembers the last page you were on.

## Run it locally

Serve `public/` over HTTP (opening `index.html` from disk will not work — ES modules
and the PDF worker need `http://`):

```powershell
cd public
python -m http.server 8137
# open http://127.0.0.1:8137
```

or `npx serve public`.

## Deploy to Render (free)

Render deploys a static site from a Git repo. The repo root must contain `render.yaml`
and `public/` — both are here.

### 1. Push this folder to GitHub (or GitLab / Bitbucket)

```powershell
cd C:\Users\ARNAV\Downloads\high-school-detective
git init -b main
git add .
git commit -m "The Thirteenth Frequency — book preview site"
# create an empty repo on GitHub named high-school-detective (or any name), then:
git remote add origin https://github.com/<you>/high-school-detective.git
git push -u origin main
```

### 2. Create the service from the Blueprint

1. Go to <https://dashboard.render.com> → **New** → **Blueprint**.
2. Pick the repo. Render reads `render.yaml` and shows one static site:
   **thirteenth-frequency**.
3. Click **Apply**. No build minutes, no environment variables, no payment details.
4. First deploy takes under a minute. Your URL is
   `https://thirteenth-frequency.onrender.com` (if that name is taken, Render asks you
   to pick another — edit `name:` in `render.yaml` first).

Every later `git push` to `main` redeploys automatically. Pull-request previews are off
by default, which is what you want for a book site.

### Alternative: no Blueprint, dashboard only

**New** → **Static Site** → connect the repo →
Build Command: *(leave empty)*,
Publish Directory: `public` → **Create Static Site**.

## Editing the book later

- **Source PDFs** (repo root): `The_Thirteenth_Frequency_Short_Class7_Edition.pdf` is the
  current 16-page text (copied to `public/assets/story.pdf`);
  `Three_Part_Cover_Print_A4_300dpi.pdf` is the back/spine/front cover (page 3 → front cover).
- **Change the text:** replace `public/assets/story.pdf` with the new PDF. The reader
  reads the page count at load, so the page total, thumbnails and navigation update
  automatically. (Use an A4-sized PDF so the pages keep the same proportions.)
- **Change the cover:** drop a new front-cover image over `public/assets/front-cover.jpg`
  (it renders `front-cover-860.jpg` for phones — update both), or regenerate from a
  cover PDF:

  ```powershell
  python -c "import pymupdf; from PIL import Image; d=pymupdf.open('cover.pdf'); p=d[2].get_pixmap(dpi=200); Image.frombytes('RGB',(p.width,p.height),p.samples).save('public/assets/front-cover.jpg','JPEG',quality=86)"
  ```

- **Title / blurb / copy on the cover gate:** `public/index.html` (`#gate` section).
- **Colours / type:** the `:root` tokens at the top of `public/reader.css`.

## Notes

- `public/vendor/pdfjs/` is unmodified `pdfjs-dist@6.5.438` (`build/pdf.min.mjs`,
  `build/pdf.worker.min.mjs`, `cmaps/`, `standard_fonts/`, `wasm/`, `iccs/`), Apache-2.0,
  licence included.
- The site is static, so the PDF is public to anyone who opens the page; the assets
  under `/asset*` are served so the reader can render them.
