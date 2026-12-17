# Kafaah Web Parenting

**Kafaah Web Parenting** is a privacy-focused, cross-browser protection extension built with **WXT**, **React**, and **TypeScript**.

All keyword matching, website/domain blocking, search interception, DOM monitoring, media storage, Quran Ayah reminders, and optional sound alerts run strictly locally on the user's device. No external servers, remote blocklist feeds, analytics, telemetry, accounts, or AI APIs are used.

---

## Core Capabilities

1. **Website & Domain Protection (`WebsiteProtectionEngine` + `declarativeNetRequest`)**:
   - Blocks user-defined domains via browser-native `declarativeNetRequest` `main_frame` rules without content-script URL polling.
   - Supports exact-hostname matching (`|http://...^` / `|https://...^`), optional subdomain matching (`||domain^`), case-insensitive & IDN/punycode-safe normalization, duplicate rejection, and strict rejection of wildcards/regexes.
   - **Categories**: User-managed categories (create, rename, enable/disable, filter, JSON import/export) that pause associated domains when disabled and move domains cleanly to `Uncategorized` if deleted.
   - **Domain Allowlist (Whitelist)**: Explicit priority allow rules (`priority: 100` > `20`/`10`) overriding broader block rules without matching lookalike domains.
   - **Local Blocked Page (`blocked.html`)**: Offline-capable extension page displaying `Kafaah Web Parenting — Website Restricted`, validated hostname, category, and safe Back/Settings navigation (falls back automatically to browser-native blocking if a runtime rejects `redirect.extensionPath`).
2. **Pre-Submission Search Protection**: Detects matching keywords and phrases in recognized search fields and intercepts `Enter` key, form `submit`, and submit-button clicks before navigation occurs.
3. **Semantic Webpage Content Protection**: Scans page titles and visible semantic content via an optimized `MutationObserver`, ignoring hidden elements, `<script>`/`<style>`, password fields, and extension UI.
4. **Two Configurable Content Blocking Modes**: **Block Current Page** (closed Shadow DOM overlay) and **Go Back** (per-tab history navigation with fallback overlay).
5. **Intelligent Intervention & Reminder System**:
   - **Visual Reminders**: Local uploaded images (`PNG`/`JPEG`/`WebP` in IndexedDB) and/or user-provided **Quran Ayah** cards (RTL Arabic + Bengali translation + Surah/Ayah metadata).
   - **Sound Alerts**: Optional synthesized warning beep, duration-capped siren, or custom uploaded audio (`WAV`/`MP3`/`OGG`) with volume, duration, cooldown, and explicit Play/Stop controls (disabled by default).

---

## Project Structure

```text
kafaah-web-parenting/
├── entrypoints/
│   ├── background.ts              # Background worker/script entrypoint & rule reconciliation
│   ├── content.ts                 # Search & webpage keyword monitor + overlay orchestration
│   ├── blocked/                   # Local offline "Website Restricted" page (blocked.html)
│   ├── offscreen/                 # Chromium MV3 offscreen document for AUDIO_PLAYBACK
│   ├── popup/                     # Compact React browser action popup
│   └── options/                   # Options UI (General, Keywords, Website Protection, Intervention, Whitelist, Backup)
├── components/
│   ├── website/                   # WebsiteProtectionSettings, DomainManager, DomainForm, WebsiteCategoryManager, WebsiteBlockList, WebsiteWhitelistManager
│   ├── intervention/              # VisualReminderSettings, ImageManager, QuranAyahManager, SoundAlertSettings, ReminderPreview
│   ├── keyword/                   # KeywordForm, KeywordTable
│   ├── protection/                # ProtectionModeSelector, WhitelistManager, DataManagementPanel
│   └── ui/                        # BrandMark, ToggleSwitch, ConfirmDialog
├── engine/
│   ├── text-safety-engine.ts      # Keyword & multi-word phrase matching engine
│   ├── block-decision-engine.ts   # Action resolution & duplicate/loop prevention
│   └── website-protection-engine.ts # IDN-safe domain validation, matching & DNR rule compiler
├── background/
│   ├── dnr-rule-manager.ts        # Atomic scoped DNR diffing & fallback handler
│   ├── website-protection-controller.ts # Storage sync & rule reconciliation
│   ├── detection-controller.ts    # Storage bootstrap
│   ├── message-handler.ts         # Runtime message router
│   └── navigation-controller.ts   # Tab navigation controller
├── storage/
│   ├── storage-service.ts         # browser.storage.local wrapper & change subscriptions
│   ├── settings-repository.ts     # Extension settings persistence & hostname helpers
│   ├── website-repository.ts      # Website rules, categories, whitelist & backwards-compatible migration
│   ├── keyword-repository.ts      # Keyword CRUD & JSON import/export
│   ├── media-repository.ts        # IndexedDB Blob storage (kafaah_extrude_media_db preserved)
│   └── ayah-repository.ts         # Local Quran Ayah repository
├── browser/
│   └── browser-adapter.ts         # Cross-browser wxt/browser, DNR, & offscreen wrappers
├── shared/                        # Types, constants, preserved storage keys & messages
└── tests/                         # Unit tests for domain validation, matching & DNR rules
```

---

## Permissions & Browser Compatibility

- **`storage`**: Stores settings, keywords, Ayahs, website categories, domain rules, and allowlist entries locally (`browser.storage.local`). Existing storage keys (`kafaah_settings_v1`, `kafaah_keywords_v1`, `kafaah_ayahs_v1`), IndexedDB database (`kafaah_extrude_media_db`), and Gecko ID (`kafaah-extrude-keyword@kafaah.local`) are preserved non-destructively.
- **`tabs`**: Reads active tab hostnames in the popup and supports `Go Back` mode.
- **`declarativeNetRequest`**: Enables native browser-level navigation blocking, higher-priority domain allowlist precedence, and local redirect to `/blocked.html` across Chromium MV3 (Chrome, Brave, Edge) and Firefox 113+ MV2.
- **`offscreen`** *(Chromium MV3 only)*: Plays Web Audio / custom audio alerts cleanly outside MV3 service workers; omitted on Firefox MV2, which plays audio via its background page.
- **`web_accessible_resources` (`blocked.html`)**: Required by Chromium MV3 / Firefox DNR `redirect.extensionPath` to open the local restricted notice page without exposing extension privileges to website scripts.
- **Host Access (`http://*/*`, `https://*/*`)**: Required for search/DOM keyword protection and DNR navigation matching on standard web pages.

---

## Build & Test Commands

```bash
bun install
bun run typecheck
bun test
bun run build:chrome
bun run build:edge
bun run build:firefox
```

Output folders:
- Chrome & Brave: `.output/chrome-mv3`
- Microsoft Edge: `.output/edge-mv3`
- Mozilla Firefox: `.output/firefox-mv2`
