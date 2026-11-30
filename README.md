# PDF Merge

Merge multiple PDFs into one file — reorder and rotate pages, move pages between documents, and remove unwanted pages — all locally in your browser.

**Live:** https://jctansg.github.io/pdfmerge/

## Features
- Merge any number of PDF files into a single document
- Drag pages to reorder them or move them between files
- Rotate pages and delete unwanted pages
- Page detail dialog with thumbnail preview
- Detects and displays each file's PDF version and standard metadata
- Live page/file counters and merge summary
- Light/dark theme, share button, works offline (PWA)

## Languages
English, 中文, हिन्दी, Español, Français, Bahasa Indonesia, Português, Русский, العربية, 日本語, 한국어, Tiếng Việt — pick a language in the topbar.

## How it works
- Runs entirely in the browser; no backend, files never leave your device
- PDFs are parsed with pdf-lib and rendered with PDF.js (CDN scripts); the merged file is assembled page-by-page locally
- No API keys required

## Run locally
Any static server from the repo root or this folder:
```bash
python3 -m http.server 8000
# → http://localhost:8000/pdfmerge/index.html
```

## Structure
```
pdfmerge/
├── index.html … vn.html   # one page per language
├── style.css              # all styles
├── app.js                 # application logic (ES module)
├── i18n.js                # dictionaries + t()/applyStaticI18n()
├── sw.js                  # service worker (PWA offline cache)
├── manifest.webmanifest   # PWA manifest
└── icon.svg / og-image.png
```

## License
MIT
