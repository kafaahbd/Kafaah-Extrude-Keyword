import { browser } from 'wxt/browser';
import type { OptionsSectionId } from '../shared/messages';
import type {
  ActiveTabInfo,
  BrowserFamily,
  DnrUpdateResult,
  NativeDnrRule,
  NavigationResult,
  RuntimeCapabilities,
} from './browser-types';

/**
 * Checks if the extension runtime context is still active (e.g. not invalidated after extension update).
 */
export function isExtensionContextValid(): boolean {
  try {
    if (typeof browser !== 'undefined' && Boolean(browser?.runtime?.id)) {
      return true;
    }
    const g = globalThis as unknown as {
      browser?: { runtime?: { id?: string } };
      chrome?: { runtime?: { id?: string } };
    };
    return Boolean(g.browser?.runtime?.id ?? g.chrome?.runtime?.id);
  } catch {
    return false;
  }
}

interface OffscreenApiLike {
  hasDocument?: () => Promise<boolean>;
  createDocument?: (params: {
    url: string;
    reasons: string[];
    justification: string;
  }) => Promise<void>;
  closeDocument?: () => Promise<void>;
}

function getOffscreenApi(): OffscreenApiLike | null {
  try {
    const maybeBrowserOffscreen = (
      browser as unknown as { offscreen?: OffscreenApiLike }
    )?.offscreen;
    if (maybeBrowserOffscreen && typeof maybeBrowserOffscreen.createDocument === 'function') {
      return maybeBrowserOffscreen;
    }

    const maybeGlobalChrome = (
      globalThis as unknown as { chrome?: { offscreen?: OffscreenApiLike } }
    )?.chrome?.offscreen;
    if (maybeGlobalChrome && typeof maybeGlobalChrome.createDocument === 'function') {
      return maybeGlobalChrome;
    }
  } catch {
    return null;
  }
  return null;
}

export function hasOffscreenAudioSupport(): boolean {
  return getOffscreenApi() !== null;
}

interface DeclarativeNetRequestApiLike {
  MAX_NUMBER_OF_DYNAMIC_RULES?: number;
  MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES?: number;
  getDynamicRules?: () => Promise<NativeDnrRule[]>;
  updateDynamicRules?: (options: {
    removeRuleIds?: number[];
    addRules?: NativeDnrRule[];
  }) => Promise<void>;
}

function getDeclarativeNetRequestApi(): DeclarativeNetRequestApiLike | null {
  try {
    const maybeBrowserDnr = (
      browser as unknown as { declarativeNetRequest?: DeclarativeNetRequestApiLike }
    )?.declarativeNetRequest;
    if (
      maybeBrowserDnr &&
      typeof maybeBrowserDnr.getDynamicRules === 'function' &&
      typeof maybeBrowserDnr.updateDynamicRules === 'function'
    ) {
      return maybeBrowserDnr;
    }

    const maybeChromeDnr = (
      globalThis as unknown as {
        chrome?: { declarativeNetRequest?: DeclarativeNetRequestApiLike };
      }
    )?.chrome?.declarativeNetRequest;
    if (
      maybeChromeDnr &&
      typeof maybeChromeDnr.getDynamicRules === 'function' &&
      typeof maybeChromeDnr.updateDynamicRules === 'function'
    ) {
      return maybeChromeDnr;
    }
  } catch {
    return null;
  }
  return null;
}

export function hasDeclarativeNetRequestSupport(): boolean {
  return getDeclarativeNetRequestApi() !== null;
}

export function getMaxDynamicRulesQuota(): number {
  const api = getDeclarativeNetRequestApi();
  if (!api) {
    return 0;
  }
  if (
    typeof api.MAX_NUMBER_OF_DYNAMIC_RULES === 'number' &&
    api.MAX_NUMBER_OF_DYNAMIC_RULES > 0
  ) {
    return api.MAX_NUMBER_OF_DYNAMIC_RULES;
  }
  if (
    typeof api.MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES === 'number' &&
    api.MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES > 0
  ) {
    return api.MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES;
  }
  return 5000;
}

export async function getDynamicRulesSafe(): Promise<{
  ok: boolean;
  rules: NativeDnrRule[];
  error?: string;
}> {
  const api = getDeclarativeNetRequestApi();
  if (!api || typeof api.getDynamicRules !== 'function') {
    return { ok: false, rules: [], error: 'declarativeNetRequest_unsupported' };
  }

  try {
    const rules = await api.getDynamicRules();
    return { ok: true, rules: Array.isArray(rules) ? rules : [] };
  } catch (error) {
    return {
      ok: false,
      rules: [],
      error: error instanceof Error ? error.message : 'get_dynamic_rules_failed',
    };
  }
}

export async function updateDynamicRulesSafe(options: {
  removeRuleIds?: number[];
  addRules?: NativeDnrRule[];
}): Promise<DnrUpdateResult> {
  const api = getDeclarativeNetRequestApi();
  if (!api || typeof api.updateDynamicRules !== 'function') {
    return { ok: false, error: 'declarativeNetRequest_unsupported' };
  }

  try {
    await api.updateDynamicRules({
      removeRuleIds: options.removeRuleIds ?? [],
      addRules: options.addRules ?? [],
    });
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'update_dynamic_rules_failed',
    };
  }
}

export function detectRuntimeCapabilities(): RuntimeCapabilities {
  let browserFamily: BrowserFamily = 'unknown';

  try {
    const manifestUrl = browser.runtime.getURL('/');
    if (manifestUrl.startsWith('moz-extension://')) {
      browserFamily = 'firefox';
    } else if (manifestUrl.startsWith('chrome-extension://')) {
      browserFamily = 'chromium';
    }
  } catch {
    browserFamily = 'unknown';
  }

  const hasWindowsApi = Boolean(
    (browser as unknown as { windows?: { get?: unknown } })?.windows?.get
  );

  return {
    browserFamily,
    hasStorageLocal: Boolean(browser?.storage?.local),
    hasTabsGoBack: typeof browser?.tabs?.goBack === 'function',
    hasOpenOptionsPage: typeof browser?.runtime?.openOptionsPage === 'function',
    hasOffscreenApi: hasOffscreenAudioSupport(),
    hasDeclarativeNetRequest: hasDeclarativeNetRequestSupport(),
    hasAlarmsApi: Boolean(browser?.alarms?.create),
    hasWindowsApi,
  };
}

let offscreenCreationPromise: Promise<boolean> | null = null;

/**
 * Ensures at most one Offscreen Document with AUDIO_PLAYBACK reason exists (Chromium MV3).
 * Safely serializes concurrent creation calls.
 */
export async function ensureOffscreenAudioDocument(): Promise<boolean> {
  if (!isExtensionContextValid()) {
    return false;
  }

  const offscreen = getOffscreenApi();
  if (!offscreen || typeof offscreen.createDocument !== 'function') {
    return false;
  }
  const createDocument = offscreen.createDocument.bind(offscreen);

  if (offscreenCreationPromise) {
    return offscreenCreationPromise;
  }

  offscreenCreationPromise = (async () => {
    try {
      if (typeof offscreen.hasDocument === 'function') {
        const exists = await offscreen.hasDocument();
        if (exists) {
          return true;
        }
      }

      const offscreenUrl = browser.runtime.getURL('/offscreen.html');
      await createDocument({
        url: offscreenUrl,
        reasons: ['AUDIO_PLAYBACK'],
        justification:
          'Play local alert sounds configured by the user when protected keywords are detected.',
      });
      return true;
    } catch (error) {
      logDevWarning(
        'Offscreen audio document creation failed',
        error instanceof Error ? error.message : 'unknown_error'
      );
      return false;
    } finally {
      offscreenCreationPromise = null;
    }
  })();

  return offscreenCreationPromise;
}

export async function closeOffscreenAudioDocument(): Promise<void> {
  const offscreen = getOffscreenApi();
  if (!offscreen || typeof offscreen.closeDocument !== 'function') {
    return;
  }

  try {
    if (typeof offscreen.hasDocument === 'function') {
      const exists = await offscreen.hasDocument();
      if (!exists) {
        return;
      }
    }
    await offscreen.closeDocument();
  } catch {
    // Ignore close errors if already closed.
  }
}

/**
 * Safely navigates back one history entry in the specified (or active) tab.
 * Feature-detects browser.tabs.goBack and captures rejected navigation promises.
 */
export async function navigateTabBack(tabId?: number): Promise<NavigationResult> {
  if (!isExtensionContextValid()) {
    return { success: false, reason: 'extension_context_invalid' };
  }

  if (typeof browser.tabs?.goBack !== 'function') {
    return { success: false, reason: 'tabs_goback_unsupported' };
  }

  try {
    if (typeof tabId === 'number') {
      await browser.tabs.goBack(tabId);
    } else {
      await browser.tabs.goBack();
    }
    return { success: true, reason: 'navigated_back' };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'navigation_rejected';
    return { success: false, reason: message };
  }
}

/**
 * Queries the active tab in the current window safely.
 */
export async function getActiveTabInfo(): Promise<ActiveTabInfo | null> {
  if (!isExtensionContextValid() || !browser.tabs?.query) {
    return null;
  }

  try {
    const tabs = await browser.tabs.query({ active: true, currentWindow: true });
    const active = tabs[0];
    if (!active) {
      return null;
    }
    return {
      id: active.id,
      url: active.url,
    };
  } catch {
    return null;
  }
}

/**
 * Opens the extension options page with fallback to creating a tab for options.html.
 */
export async function openOptionsPageSafe(
  section?: OptionsSectionId
): Promise<boolean> {
  if (!isExtensionContextValid()) {
    return false;
  }

  const querySuffix = section ? `?section=${encodeURIComponent(section)}` : '';

  try {
    if (!section && typeof browser.runtime?.openOptionsPage === 'function') {
      await browser.runtime.openOptionsPage();
      return true;
    }
  } catch {
    // Fall through to opening options URL directly.
  }

  try {
    if (browser.tabs?.create && browser.runtime?.getURL) {
      const optionsUrl = `${browser.runtime.getURL('/options.html')}${querySuffix}`;
      await browser.tabs.create({ url: optionsUrl });
      return true;
    }
  } catch {
    return false;
  }

  return false;
}

/**
 * Concise development-only diagnostic logger that never emits webpage content or keyword lists.
 */
export function logDevWarning(context: string, detail?: string): void {
  if (import.meta.env.DEV) {
    console.warn(`[Kafaah] ${context}${detail ? `: ${detail}` : ''}`);
  }
}
