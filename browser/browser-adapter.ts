import { browser } from 'wxt/browser';
import type {
  ActiveTabInfo,
  BrowserFamily,
  NavigationResult,
  RuntimeCapabilities,
} from './browser-types';

/**
 * Checks if the extension runtime context is still active (e.g. not invalidated after extension update).
 */
export function isExtensionContextValid(): boolean {
  try {
    return typeof browser !== 'undefined' && Boolean(browser.runtime?.id);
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

  return {
    browserFamily,
    hasStorageLocal: Boolean(browser?.storage?.local),
    hasTabsGoBack: typeof browser?.tabs?.goBack === 'function',
    hasOpenOptionsPage: typeof browser?.runtime?.openOptionsPage === 'function',
    hasOffscreenApi: hasOffscreenAudioSupport(),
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
      await offscreen.createDocument({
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
  section?: 'general' | 'keywords' | 'intervention' | 'whitelist' | 'backup'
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
