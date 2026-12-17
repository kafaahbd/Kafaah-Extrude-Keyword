# Kafaah Extrude Keyword

**Kafaah Extrude Keyword** is a privacy-first, cross-browser keyword and phrase protection extension built with **WXT**, **React**, and **TypeScript**.

All keyword matching, search interception, DOM scanning, media storage, Quran Ayah reminders, and sound alerts execute strictly on your local device. No external servers, analytics, telemetry, accounts, or AI APIs are used.

---

## Core Capabilities

1. **Pre-Submission Search Protection**: Detects matching keywords and phrases in recognized search fields (`input[type="search"]`, `role="searchbox"`, search forms, and `q`/`query`/`search` inputs) and intercepts `Enter` key, form `submit`, and submit-button clicks before navigation occurs—without erasing the user's input or inspecting password fields.
2. **Semantic Webpage Content Protection**: Scans page titles and visible semantic regions (`main`, `article`, headings, paragraphs, links, video/card titles) while ignoring hidden elements, `<script>`/`<style>` tags, password inputs, and extension-owned UI.
3. **Optimized Dynamic Content Monitoring**: Uses a debounced, `requestAnimationFrame`-scheduled `MutationObserver` to scan newly added or mutated DOM subtrees and handle single-page application (SPA) route transitions cleanly.
4. **Two Configurable Blocking Modes**:
   - **Block Current Page** *(default)*: Mounts a closed Shadow DOM full-viewport overlay (`#kafaah-extrude-keyword-overlay-host`), pauses visible HTML `<video>`/`<audio>` elements, and captures page keyboard/scroll interaction.
   - **Go Back**: Requests per-tab history back navigation via the background navigation controller with loop prevention and automatic fallback to **Block Current Page** when history is unavailable or rejected.
5. **Intelligent Intervention & Reminder System** *(Phase 2)*:
   - **Visual Reminders**: Display an uploaded local image (PNG/JPEG/WebP), a user-provided Quran Ayah card (Arabic RTL text, Bengali translation, Surah name, Surah/Ayah numbers, optional reference), or both inside the closed Shadow DOM blocking overlay. Starts with an empty Ayah collection and never invents or alters religious text.
   - **Sound Alerts**: Optional generated warning beep, duration-capped siren, or uploaded custom audio (`WAV`/`MP3`/`OGG`) with volume, duration, cooldown, and explicit Play/Stop controls. Disabled by default.
6. **Local Keyword & Whitelist Management**: Full React Popup and Options interface to manage keywords, multi-word phrases, categories, exact-hostname website exclusions, JSON import/export backups, and confirmation-guarded resets. Starts with an empty active keyword database and provides a one-click harmless test phrase (`kafaah test phrase`) for verification.

---

## Project Structure

```text
kafaah-extrude-keyword/
├── entrypoints/
│   ├── background.ts              # WXT background service worker / script entrypoint
│   ├── content.ts                 # WXT content script orchestrating monitors and overlay
│   ├── offscreen/                 # Chromium MV3 offscreen document for AUDIO_PLAYBACK
│   ├── popup/                     # Compact React browser action popup
│   └── options/                   # Full React settings, keyword DB, intervention, whitelist, backup UI
├── components/
│   ├── ui/                        # BrandMark, ToggleSwitch, ConfirmDialog
│   ├── keyword/                   # KeywordForm, KeywordTable
│   ├── intervention/              # VisualReminderSettings, ImageManager, QuranAyahManager, SoundAlertSettings, ReminderPreview
│   └── protection/                # ProtectionModeSelector, WhitelistManager, DataManagementPanel
├── engine/
│   ├── text-normalizer.ts         # NFKC normalization, invisible-char stripping, tokenization
│   ├── keyword-matcher.ts         # Single-word & bounded-literal matching without user RegExp
│   ├── phrase-matcher.ts          # Contiguous multi-word phrase matching across inline gaps
│   ├── text-safety-engine.ts      # Browser-independent deterministic matching engine
│   └── block-decision-engine.ts   # Action resolution, duplicate & Go-Back loop prevention
├── intervention/
│   ├── intervention-controller.ts # Coordinates visual reminders & sound alerts post-decision
│   ├── intervention-types.ts      # VisualReminderPayload, AudioPlaybackStatus, execution types
│   ├── intervention-validator.ts  # Settings clamping, binary magic-byte media checks, Ayah validation
│   ├── visual/                    # VisualReminderService, image-reminder, quran-reminder
│   └── audio/                     # SoundAlertService, AudioPlayer, BrowserAudioAdapter
├── content/
│   ├── text-extractor.ts          # Visibility-aware DOM text extraction
│   ├── search-monitor.ts          # Capture-phase search input and submission interception
│   ├── page-scanner.ts            # Prioritized region scanning with element text cache
│   ├── dom-monitor.ts             # Batched MutationObserver & SPA URL change detection
│   └── protection-overlay.ts      # Closed Shadow DOM blocking overlay, reminders, and audio controls
├── background/
│   ├── message-handler.ts         # Runtime message router with sender validation
│   ├── navigation-controller.ts   # Per-tab browser.tabs.goBack loop guard
│   └── detection-controller.ts    # Storage initialization & dev-only diagnostic logging
├── storage/
│   ├── storage-service.ts         # browser.storage.local wrapper & change subscriptions
│   ├── keyword-repository.ts      # Keyword CRUD & validated JSON import/export
│   ├── settings-repository.ts     # Settings & InterventionSettings persistence, hostname whitelist
│   ├── media-repository.ts        # IndexedDB Blob storage for images and audio files
│   └── ayah-repository.ts         # Local storage for user-entered Quran Ayahs
├── browser/
│   ├── browser-types.ts           # Runtime capability & navigation result types
│   └── browser-adapter.ts         # Cross-browser wxt/browser & feature-detected offscreen helpers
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

- **Detection Pipeline**: `TextSafetyEngine` detects matches → `BlockDecisionEngine` resolves `block_page` vs `go_back` (with duplicate and loop prevention) → `InterventionController` coordinates visual reminders (`VisualReminderService`) and optional sound alerts (`SoundAlertService`).
- **Local Media Isolation**: Uploaded images and audio files are validated by MIME type, size limit (5 MB), and binary magic bytes (`PNG`, `JPEG`, `WebP`, `WAV`, `MP3`, `OGG`) and stored as `Blob`s in extension-origin IndexedDB (`MediaRepository`). Content scripts never access extension IndexedDB directly; the background controller encodes active reminder images into safe data URLs rendered inside the closed Shadow DOM overlay.
- **Cross-Browser Audio**:
  - **Chromium MV3 (Chrome, Brave, Edge)**: Feature-detects the `offscreen` API and creates at most one `offscreen.html` document with reason `AUDIO_PLAYBACK`.
  - **Firefox MV2**: Uses `wxt.config.ts` without the Chromium-only `offscreen` permission and plays audio in the extension background page (`AudioContext` / `HTMLAudioElement`) via `BrowserAudioAdapter`.
  - **Autoplay Protection**: If browser autoplay blocks automatic audio, the visual blocking screen stays active and exposes an explicit **Play sound** / **Stop sound** bar without pretending playback succeeded.

---

## Privacy & Permissions Rationale

- **Host Access (`http://*/*`, `https://*/*`)**: Required so the extension can monitor search inputs and webpage text continuously without requiring manual toolbar clicks on every site, while excluding `file://` and internal browser pages.
- **`storage`**: Stores keywords, settings, intervention preferences, and user-provided Quran Ayahs locally in `browser.storage.local` (large binary media stays in IndexedDB).
- **`tabs`**: Reads active tab hostnames in the popup for one-click whitelisting and invokes `browser.tabs.goBack()` in **Go Back** mode.
- **`offscreen`** *(Chromium MV3 only)*: Required by Chromium Manifest V3 to play Web Audio / custom alert audio from an offscreen document because MV3 service workers do not expose DOM audio APIs. Excluded from Firefox builds.

---

## Installation & Build Instructions

```bash
npm install
npm run typecheck
```

| Target Browser | Build Command | Output Directory |
|---|---|---|
| **Google Chrome** | `npm run build:chrome` | `.output/chrome-mv3` |
| **Brave** | `npm run build:brave` | `.output/chrome-mv3` |
| **Microsoft Edge** | `npm run build:edge` | `.output/edge-mv3` |
| **Mozilla Firefox** | `npm run build:firefox` | `.output/firefox-mv2` |
| **All Targets** | `npm run build:all` | `.output/chrome-mv3`, `.output/edge-mv3`, `.output/firefox-mv2` |

---

## Known Limitations & Verification Status

- **Overlay Scope vs. Page Scripts**: **Block Current Page** isolates the viewport in a closed Shadow DOM overlay, pauses playing `<video>`/`<audio>`, and blocks keyboard/wheel events, but does not terminate background webpage JavaScript.
- **Host CSP `img-src`**: Some websites enforce strict Content-Security-Policy `img-src` rules that block `data:` image URIs even inside Shadow DOM; `ProtectionOverlay` catches image `error` events and shows a clear fallback notice without affecting page blocking.
- **Autoplay Restrictions**: Unattended background sound playback may be blocked by browser autoplay policies until the user interacts with **Play sound** or extension UI.
- **Verification Status**: Source files and configuration have been written, but `npm install`, `npm run typecheck`, `npm run build:*`, and live browser testing across Chrome, Brave, Edge, and Firefox have not yet been executed in this environment.
