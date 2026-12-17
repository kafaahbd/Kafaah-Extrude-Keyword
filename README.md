# Kafaah Extrude Keyword

**Kafaah Extrude Keyword** is a privacy-first, cross-browser keyword and phrase protection extension built with **WXT**, **React**, and **TypeScript**.

All keyword matching, search interception, DOM scanning, and storage happen strictly on your local device. No external servers, analytics, telemetry, accounts, or AI APIs are used.

---

## Core Capabilities

1. **Pre-Submission Search Protection**: Detects matching keywords and phrases in recognized search fields (`input[type="search"]`, `role="searchbox"`, search forms, and `q`/`query`/`search` inputs) and intercepts `Enter` key, form `submit`, and submit-button clicks before navigation occurs—without erasing the user's input or inspecting password fields.
2. **Semantic Webpage Content Protection**: Scans page titles and visible semantic regions (`main`, `article`, headings, paragraphs, links, video/card titles) while ignoring hidden elements, `<script>`/`<style>` tags, password inputs, and extension-owned UI.
3. **Optimized Dynamic Content Monitoring**: Uses a debounced, `requestAnimationFrame`-scheduled `MutationObserver` to scan newly added or mutated DOM subtrees and handle single-page application (SPA) route transitions cleanly.
4. **Two Configurable Protection Modes**:
   - **Block Current Page** *(default)*: Mounts a closed Shadow DOM full-viewport overlay (`#kafaah-extrude-keyword-overlay-host`), pauses visible playing HTML `<video>`/`<audio>` elements, and captures page keyboard/scroll interaction.
   - **Go Back**: Requests per-tab history back navigation via the background navigation controller with loop prevention and automatic fallback to **Block Current Page** when history is unavailable or rejected.
5. **Local Keyword & Whitelist Management**: Full React Popup and Options interface to manage keywords, multi-word phrases, categories, exact-hostname website exclusions, JSON import/export backups, and confirmation-guarded resets. Starts with an empty active keyword database and provides a one-click harmless test phrase (`kafaah test phrase`) for verification.

---

## Project Structure

```text
kafaah-extrude-keyword/
├── entrypoints/
│   ├── background.ts              # WXT background service worker / script entrypoint
│   ├── content.ts                 # WXT content script orchestrating monitors and overlay
│   ├── popup/                     # Compact React browser action popup
│   └── options/                   # Full React settings, keyword DB, whitelist, backup UI
├── components/
│   ├── ui/                        # BrandMark, ToggleSwitch, ConfirmDialog
│   ├── keyword/                   # KeywordForm, KeywordTable
│   └── protection/                # ProtectionModeSelector, WhitelistManager, DataManagementPanel
├── engine/
│   ├── text-normalizer.ts         # NFKC normalization, invisible-char stripping, tokenization
│   ├── keyword-matcher.ts         # Single-word & bounded-literal matching without user RegExp
│   ├── phrase-matcher.ts          # Contiguous multi-word phrase matching across inline gaps
│   ├── text-safety-engine.ts      # Browser-independent deterministic matching engine
│   └── block-decision-engine.ts   # Action resolution, duplicate & Go-Back loop prevention
├── content/
│   ├── text-extractor.ts          # Visibility-aware DOM text extraction
│   ├── search-monitor.ts          # Capture-phase search input and submission interception
│   ├── page-scanner.ts            # Prioritized region scanning with element text cache
│   ├── dom-monitor.ts             # Batched MutationObserver & SPA URL change detection
│   └── protection-overlay.ts      # Closed Shadow DOM blocking overlay & media pause
├── background/
│   ├── message-handler.ts         # Runtime message router with sender validation
│   ├── navigation-controller.ts   # Per-tab browser.tabs.goBack loop guard
│   └── detection-controller.ts    # Storage initialization & dev-only diagnostic logging
├── storage/
│   ├── storage-service.ts         # browser.storage.local wrapper & change subscriptions
│   ├── keyword-repository.ts      # Keyword CRUD & validated JSON import/export
│   └── settings-repository.ts     # Settings CRUD & safe hostname whitelist validation
├── browser/
│   ├── browser-types.ts           # Runtime capability & navigation result types
│   └── browser-adapter.ts         # Cross-browser wxt/browser API wrappers & feature detection
├── shared/
│   ├── types.ts                   # Shared TypeScript interfaces
│   ├── constants.ts               # Storage keys, limits, defaults, harmless test phrase
│   └── messages.ts                # Discriminated union runtime message definitions
├── public/icons/                  # PNG & SVG extension icons
├── assets/tailwind.css            # Tailwind CSS v4 entrypoint
├── wxt.config.ts                  # WXT framework, React module, and manifest configuration
├── package.json                   # Dependencies and browser build scripts
└── tsconfig.json                  # Strict TypeScript config extending .wxt/tsconfig.json
```

---

## Architecture Overview

- **Pure Detection Engine (`engine/`)**: Zero browser APIs and zero React dependencies. Text undergoes Unicode `NFKC` normalization, invisible formatting character removal, smart quote/dash standardization, and whitespace collapsing. Word-boundary tokenization prevents substring false positives (e.g., `rope` does not match `Europe` or `ropes`), and multi-word phrases require contiguous token order without crossing sentence terminators (`.!?;:`). User inputs are never compiled into `RegExp`.
- **Content Runtime (`content/` + `entrypoints/content.ts`)**: Runs pure TypeScript DOM modules (`SearchMonitor`, `PageScanner`, `DomMonitor`, `ProtectionOverlay`) with an in-memory cache of settings and keywords synchronized via `browser.storage.onChanged`. React is never mounted into host webpages; the blocking screen renders inside an isolated closed Shadow DOM root.
- **Background Controller (`background/` + `entrypoints/background.ts`)**: Initializes storage defaults, routes typed runtime messages, and executes `browser.tabs.goBack` through `NavigationController` with per-tab cooldowns.
- **Cross-Browser Layer (`browser/` + `wxt.config.ts`)**: Uses `wxt/browser` for unified promises/APIs across Chromium MV3 (Chrome, Brave, Edge) and Firefox (MV2 by default in WXT, with `browser_specific_settings.gecko` configured in `wxt.config.ts`).

---

## Privacy & Permissions Rationale

Why continuous `http://*/*` and `https://*/*` host access is declared:

- Content protection extensions must inspect search fields and visible webpage text automatically across websites as the user browses, without requiring the user to manually click the extension icon on each page (`activeTab` alone only activates after a user click).
- Host access is restricted to `http://*/*` and `https://*/*` rather than `<all_urls>`, excluding local `file://` and browser internal schemes unless explicitly expanded.
- Requested permissions are minimal: `storage` (local keyword/settings persistence) and `tabs` (reading active tab hostname in the popup for one-click whitelisting and calling `tabs.goBack` when Go Back mode is selected).
- No webpage content, search queries, browsing history, or keyword databases ever leave the browser.

---

## Installation & Build Instructions

### 1. Install Dependencies

```bash
npm install
```

*(Running `npm install` also triggers `"postinstall": "wxt prepare"` to generate `.wxt/tsconfig.json` and WXT type definitions.)*

### 2. Typecheck

```bash
npm run typecheck
```

### 3. Build for Target Browsers

| Target Browser | Build Command | Output Directory |
|---|---|---|
| **Google Chrome** | `npm run build:chrome` | `.output/chrome-mv3` |
| **Brave** | `npm run build:brave` | `.output/chrome-mv3` |
| **Microsoft Edge** | `npm run build:edge` | `.output/edge-mv3` |
| **Mozilla Firefox** | `npm run build:firefox` | `.output/firefox-mv2` |
| **All Targets** | `npm run build:all` | `.output/chrome-mv3`, `.output/edge-mv3`, `.output/firefox-mv2` |

*(For development mode with WXT auto-reload: `npm run dev` for Chromium or `npm run dev:firefox` for Firefox.)*

---

## Loading the Unpacked Extension

### Google Chrome
1. Run `npm run build:chrome`.
2. Open `chrome://extensions`.
3. Enable **Developer mode** (top right).
4. Click **Load unpacked** and select `.output/chrome-mv3`.

### Brave
1. Run `npm run build:brave` (reuses the Chromium MV3 build).
2. Open `brave://extensions`.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select `.output/chrome-mv3`.

### Microsoft Edge
1. Run `npm run build:edge`.
2. Open `edge://extensions`.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select `.output/edge-mv3`.

### Mozilla Firefox
1. Run `npm run build:firefox`.
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on...**.
4. Select `manifest.json` inside `.output/firefox-mv2`.

---

## Known Limitations & Browser Notes

- **Overlay Scope vs. Page Scripts**: **Block Current Page** covers the viewport with a closed Shadow DOM shield, pauses playing HTML `<video>`/`<audio>` elements, and intercepts keyboard/wheel interactions, but it does not terminate background webpage JavaScript or unrelated network requests already initiated by the page.
- **Cross-Origin Iframes**: Content scripts operate per frame (`all_frames` is disabled by default); content inside isolated cross-origin `<iframe>` sandboxes is governed by browser frame isolation.
- **Single-Page Application History & `Go Back`**: When **Go Back** mode is active on tabs with no previous history (`history.length <= 1`) or when a browser rejects `tabs.goBack()`, the extension automatically falls back to **Block Current Page** to prevent navigation loops.
- **Manifest V3 Service Worker Lifecycle**: On Chromium targets, the background script runs as an ephemeral MV3 service worker, so per-tab navigation cooldown caches live in memory for active worker lifetimes while all durable state lives in `browser.storage.local`.
- **Verification Status**: Source files and configuration have been authored for WXT + React + TypeScript, but package installation, TypeScript typechecking, WXT target builds, and live browser testing have not yet been executed in this workspace.
