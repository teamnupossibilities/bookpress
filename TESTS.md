# Bookpress — measured test results

Nothing in this document is estimated unless explicitly marked as an estimate.
All numbers were produced by running code in a Linux container (Tesseract 5.3.4 —
the same engine version Tesseract.js 5 compiles to WebAssembly), scored word-by-word
against known ground truth (a 133-word original test page: serif body, bold heading,
two italic words). Test scripts live in `/test` of the build environment and are
reproducible from the descriptions below.

## 1. OCR word accuracy (raw photo vs this app's preprocessing)

| Condition | Raw photo | After app pipeline |
|---|---|---|
| A — flat, clean, even light | 100% | 100% |
| B — handheld: perspective skew + uneven side light + blur + noise | 75.9% | **100%** (crop + lighting normalization) |
| C — same as B plus curved lines (spine bend) | 45.1% | 83.5% without dewarp → **100%** with per-line dewarp |

The "after" numbers in B and C were re-verified by running the **shipped
`pipeline.js`** (not the Python prototype) on the same photos in Node:
B = 100% (351 ms), C = 100% (787 ms, dewarp applied).

## 2. Dewarp: one failure, one success
- First attempt (global per-column centroid shift): **made things worse**,
  83.5% → 55.6%. Rejected, not shipped.
- Second attempt (segment each text line, fit a quadratic baseline per line,
  interpolate a displacement field): 83.5% → **100%**. This is what ships.
- Caveat: validated on smooth synthetic cylindrical curvature only. Sharp spine
  gutters, gutter shadows, and 3-D foreshortening were not tested and are harder.
  If fewer than 3 text lines are found, dewarp does nothing rather than risk harm.

## 3. Error flagging (drives the review screen highlights)

Rules: confidence < 80, OR not in the 102,485-word English list, OR a 1–2 letter
fragment outside a common-word allowlist, OR adjacent to a low-confidence word.

| Page | Errors | Caught | Catch rate | False flags |
|---|---|---|---|---|
| B raw (75.9% acc) | 10 | 9 | 90% | 8 |
| C preprocessed (83.5% acc) | 23 | 17 | 73.9% | 14 |
| C after dewarp (100% acc) | 0 | — | — | 3 |

Confidence alone caught only 30–36%. Confidence+dictionary caught ~50%.
**Errors that form valid English words (e.g. "lamps"→"amps") cannot be caught by
any local check.** This is why the review screen shows the original photo and why
originals are kept until you confirm (and by default forever).

## 4. Serif/sans auto-detection: tested and failed
Run-length-variation classifier produced overlapping values for serif (0.52–0.55)
and sans (0.57–0.63) fonts — no usable threshold. Shipped as a manual per-book
picker instead. No auto-detection is claimed.

## 5. Bold/italic
Tesseract 5's LSTM engine does not reliably report bold/italic. Not claimed, not
shipped. Headings are detected by line height ≥ 1.35× the page median with ≤ 7
words — assistive only and always visible in review.

## 6. Export formats (verified with independent readers)
Built from real OCR output of test page A, then opened with pypdf / python-docx /
zipfile+XML parsers (not the code that wrote them):
- **EPUB**: `mimetype` first and uncompressed ✓, container/OPF/nav/chapter XML all
  parse ✓, heading + body content present ✓.
- **Searchable PDF**: page image embedded ✓, invisible text layer extractable ✓,
  **133/133 words** recovered by pypdf.
- **DOCX**: opens in python-docx ✓, "Heading 1" style applied ✓, body intact ✓.
- **TXT**: content present ✓.

## 7. Tesseract.js v5 integration (the exact browser library)
`createWorker("eng")` → `recognize(img, {}, {blocks:true, text:true})` returned
133/133 words, every word with a bounding box and confidence (range 77–96 on the
preprocessed handheld page), in ~3.0 s per page in Node.

## Estimates (NOT measured)
- On-phone OCR speed: roughly 4–10 s per page (WASM on mobile CPU). Not measured
  on a real phone.
- Real-book accuracy: the test pages are rendered, not photographed paper. Real
  paper texture, ink spread, tight gutters, and small type will reduce accuracy —
  the review workflow exists precisely because of this.
