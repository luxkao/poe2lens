# PoE 2 Console Companion (PWA)

Mobile-first Progressive Web App built exclusively for **Path of Exile 2** console players (PS5 / Xbox) who play in a localized language (**PT-BR, ES, DE, FR, RU, JA**) and consume builds, guides, and trade in **English**.

## Key Features
- **Google Lens-Style Live Scanner (Zero-Scroll, Zero-Click)**: Full-screen camera above the docked Bottom Tab Bar, diegetic PoE 2 tooltip reticle, automatic frame-stability detection (~4.5 FPS / 350ms), anti-moiré `<canvas>` preprocessing, 100% local WASM OCR (`tesseract.js` abstracted behind `OcrProvider`), floating pill controls (language, torch, pause, gallery, shutter, test popover), and a swipeable Result Bottom Sheet with official PoE 2 icons.
- **Official Path of Exile 2 Icons**: Live CDN icons (`web.poecdn.com/gen/image/...`) cached offline via Service Worker (`CacheFirst`) across Scanner, Crafting, Glossary, Market, and Planner.
- **Multi-Language → English Identification**: Official PoE 2 localized item tables (`PT-BR`, `ES`, `DE`, `FR`, `RU`, `JA` → `EN`) loaded on-demand per language (~150 KB uncompressed) with `fuse.js` fuzzy matching and Unicode/OCR-noise normalization.
- **Crafting Helper**: Cascading Class → Base (with official icons, implicits & requirements) → `ilvl` slider (`1–84+`), Prefix/Suffix tabs, Tag filter chips, expandable Tiers with weights, and real-time **Odds Calculator** with **Omen** & **Greater Essence** simulation.
- **Instant Glossary**: Search any PoE 2 item, gem, currency, omen, rune, base, keystone, or notable in your console language or English, with instant Market / Crafting / Official PoE 2 Trade shortcuts.
- **Market & Watchlist**: Persistent PoE 2 league selector, Divine/Exalted/Chaos exchange rates, 7-day sparklines, and personal Watchlist with visual target-price alerts.
- **Build Upgrade Planner**: Multiple upgrade lists (*gw2efficiency*-style), auto-priced from `public/data/economy/{league}.json`, custom rare entries, progress tracking, and Total vs. Remaining cost in Divines & Exalted.

## 100% Static Architecture (Zero CORS / GitHub Pages)
- Strictly **Path of Exile 2 only** — zero PoE 1 data or endpoints.
- GitHub Actions sync pipelines:
  - `.github/workflows/sync-economy.yml` (every 2 hours): syncs active PoE 2 leagues, prices, sparklines, and icons from `api.poe2scout.com/poe2`.
  - `.github/workflows/sync-gamedata.yml` (weekly / manual per patch): syncs official PoE 2 multi-language items and static icons from `pathofexile.com/api/trade2/data/*` + `poe2scout.com` into `public/data/dictionary-pt-en.json`, `public/data/locales/*.json`, `public/data/crafting-mods.json`, and `public/data/meta.json`.
  - `.github/workflows/deploy-pages.yml`: builds and deploys the static PWA bundle to GitHub Pages with `VITE_BASE_PATH` auto-configured.

## Local Development
```bash
npm install
npm run sync:all     # Sync PoE 2 gamedata, locales, icons & economy
npm run dev          # Start Vite dev server
npm run test         # Run Vitest unit tests
npm run build        # Typecheck + production PWA build in dist/
```
