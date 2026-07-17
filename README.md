# Bookpress

A mobile-first, installable, offline-capable web app for digitizing your paper
books for personal use: photograph pages → on-device OCR → review and correct
every page against the original photo → export EPUB / searchable PDF / DOCX / TXT.

Read TESTS.md before anything else — it lists exactly what was measured, what
failed, and what is only an estimate.

## Hosting (required)
PWAs need HTTPS (or localhost). Any static host works:
- Quick local test: `python3 -m http.server 8000` in this folder → http://localhost:8000
- Phone use: host the folder on any HTTPS static host (GitHub Pages, Netlify,
  Cloudflare Pages…), open it in the phone browser, then "Add to Home Screen".

## First run needs the network once
The app shell and dictionary are precached immediately, but the OCR engine
(Tesseract.js worker + WASM core + English model, ~7 MB total) downloads from a
CDN on first OCR and is then cached by the service worker for offline use.

## Workflow
1. New book → Capture pages. On the first shot, drag the four corners to the page
   edges and lock them — with a tripod, every later page reuses the same crop.
2. Pages process in the background (crop → lighting normalization → optional
   per-line dewarp → OCR → flagging). Keep shooting.
3. Review each page: original photo on top, re-typeset text below, flagged words
   underlined with proof-margin ticks. Tap a word to see its actual pixels and
   fix it. Confirm when the page is right.
4. Export. Only confirmed pages are exported.

## Honest limits (details + numbers in TESTS.md)
- Fonts are substituted (serif/sans lookalike you pick per book), never reproduced.
- Bold/italic are not detected; headings are size-based and reviewable.
- Flagging misses errors that form valid words — skim each page; the original
  photo is your ground truth and is kept until you confirm (default: forever).
- Dewarp is proven on smooth curvature only; press pages flat for best results.
- Personal use only: digitize books you own, for yourself.

## Files
index.html · app.css · app.js — UI, storage, capture, review, export
pipeline.js — measured preprocessing + flagging (see TESTS.md §1–3)
pp-worker.js — runs the pipeline off the main thread
exports.js — EPUB/PDF/DOCX/TXT builders (verified, TESTS.md §6)
sw.js, manifest.json, icons — installability + offline
words_en.txt — 102,485-word offline dictionary
samples/ — the three test pages; import them to try the workflow right away
