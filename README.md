# SONIC Case Content Inspector

ابزار مستقل بازرسی و کنترل کیفیت محتوای کیس‌ها. پروژه‌ی اصلی SONIC را تغییر نمی‌دهد؛ فایل‌های `data/source/` فقط خوانده می‌شوند.

## Run
```bash
npm install        # only dependency: mammoth (used only if a source is a real .docx)
npm start          # extracts data -> http://localhost:4321
```
Node 18+ required. Change port: `PORT=5000 npm start`. Deep-link a case: `/?case=gi-achalasia` (GI) or `/?case=rheu-01` (Rheumatology).

## Sources
- **GI**: `data/source/gi_cases/SONIC_GI_Cases/` (index.json + cases/*.json + banks/*.json). One file per case with canonical caseIds. Cross-checked against the legacy `gi_scenario_and_cc.docx` and, inside the package, index vs case files and in-case question text vs the bank.
- **Rheumatology**: the text/markdown files in `data/source/` (scenarios, banks, three answer files).
- GI physical exam is recorded per **region** (7 regions + outside-bank maneuvers), not per item; the UI shows it that way.

## Editing and export
- **✎ ویرایش** (top bar) turns fields into editable boxes: disease info, scenario, history answers, exam findings (per item or per region), investigation results, diagnosis/differentials/evidence, management, learning. Each field **auto-saves when you leave it**; lists are one item per line.
- Edits are stored in `data/overrides/<caseId>.json`. **`data/source/` is never written.** Delete an override file (or use «بازگردانی» next to a field) to return to the source value. Commit `data/overrides/` to git to keep your edits.
- **⬇ خروجی JSON** (case header, Inspect and Preview) downloads the complete case as `<caseId>.json`: every bank question with its answer (explicit/default/none), exam categories, investigations, diagnosis, management, learning, audit result and the list of edited fields. It reflects your edits.
- The server listens on `127.0.0.1` only, and the save endpoint accepts only whitelisted fields from this page.
- Edits are not merged back into the original source files; use the exported JSON for that.

## How it works
```
data/source/*  --(scripts/extract.mjs)-->  data/normalized.json  --(scripts/audit.mjs + data/rules.json)-->  /api/data  -->  public/index.html
```
- **Extraction/normalization** (`extract.mjs`): parses each source into one unified case model (scenario, history answers, PE findings, investigation results, diagnosis, management, learning). Source files are mapped per course in `data/sources.config.json`. Real `.docx` and plain-text/markdown (as the current "docx" files actually are) are both supported.
- **Matching**: PE/investigation keys in answer files are matched to the bank catalog (exact → alias → "+Examination" → prefix). Unmatched keys are reported as invalid references, never silently dropped.
- **Audit** (`audit.mjs`): statuses Complete / Incomplete / Missing / Needs Review per section; percentage = weighted average of 7 sections. Weights and minimums live in `data/rules.json` (re-read on every page load, no rebuild).
- **UI**: Inspect (sections A–H), Preview (staged simulation using real data only), Audit report (export MD/CSV/JSON).

## Adding data / a new course
1. Drop files in `data/source/`.
2. Add a course block in `data/sources.config.json` (reuse `scenarioFormat: "gi"` or `"rheum"`; set unused files to `null`).
3. Restart (`npm start` re-extracts). Parsers for new formats go in `extract.mjs`.

## Known limits
- GI JSON contains no management, differentials, learning content, difficulty or category, so those are Missing for all 30 GI cases. Nothing is invented.
- Fields that don't exist in your sources (difficulty, category, PMH/meds/allergies as separate fields, differentials, evidence, management, learning content, reference ranges) show as "ثبت نشده" and are scored Missing. Nothing is invented.
- Primary diagnosis is derived from the case title and labelled as such.
- Rheumatology history: unanswered questions take the default answer defined in the source's own rules; the UI marks these `default`.
- No ECG/imaging-report structure is parsed beyond the investigation catalog entries.
