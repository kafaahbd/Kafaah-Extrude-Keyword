import { browser } from 'wxt/browser';
import {
  ensureOffscreenAudioDocument,
  hasOffscreenAudioSupport,
  isExtensionContextValid,
  logDevWarning,
} from '../../browser/browser-adapter';
import type { MessageResponse, SoundStatusResponseData } from '../../shared/messages';
import type { AudioPlaybackStatus } from '../intervention-types';
import { sharedAudioPlayer, type PlayAudioRequest } from './audio-player';

/**
 * Cross-browser audio dispatcher:
 * - In Chromium MV3 background service workers: uses a single Offscreen Document (AUDIO_PLAYBACK).
 * - In Firefox MV2 background pages & DOM UI contexts: plays directly using AudioPlayer.
 */
export class BrowserAudioAdapter {
  async play(request: PlayAudioRequest): Promise<AudioPlaybackStatus> {
    // Direct DOM context (Firefox MV2 background page, Offscreen Document, or Options UI preview).
    if (sharedAudioPlayer.isAvailableInCurrentContext()) {
      return sharedAudioPlayer.play(request);
    }

    // Chromium MV3 service worker: delegate to Offscreen Document when supported.
    if (hasOffscreenAudioSupport()) {
      const ready = await ensureOffscreenAudioDocument();
      if (!ready) {
        return {
          started: false,
          playing: false,
          blockedByAutoplay: false,
          soundEnabled: true,
          soundType: request.soundType,
          reason: 'offscreen_unavailable',
        };
      }

      if (!isExtensionContextValid()) {
        return {
          started: false,
          playing: false,
          blockedByAutoplay: false,
          soundEnabled: true,
          soundType: request.soundType,
          reason: 'extension_context_invalid',
        };
      }

      try {
        const response = (await browser.runtime.sendMessage({
          type: 'OFFSCREEN_PLAY_AUDIO',
          payload: request,
        })) as MessageResponse<SoundStatusResponseData> | undefined;

        if (response?.ok) {
          return response.data;
        }

        return {
          started: false,
          playing: false,
          blockedByAutoplay: false,
          soundEnabled: true,
          soundType: request.soundType,
          reason: response ? response.error : 'offscreen_no_response',
        };
      } catch (error) {
        logDevWarning(
          'Failed to dispatch offscreen audio playback',
          error instanceof Error ? error.message : 'unknown_error'
        );
        return {
          started: false,
          playing: false,
          blockedByAutoplay: false,
          soundEnabled: true,
          soundType: request.soundType,
          reason: 'offscreen_dispatch_failed',
        };
      }
    }

    return {
      started: false,
      playing: false,
      blockedByAutoplay: false,
      soundEnabled: true,
      soundType: request.soundType,
      reason: 'audio_playback_unsupported',
    };
  }

  async stop(): Promise<void> {
    if (sharedAudioPlayer.isAvailableInCurrentContext()) {
      sharedAudioPlayer.stop();
      return;
    }

    if (hasOffscreenAudioSupport() && isExtensionContextValid()) {
      try {
        await browser.runtime.sendMessage({ type: 'OFFSCREEN_STOP_AUDIO' });
      } catch {
        // Offscreen document may not be open; safe to ignore.
      }
    }
  }
}

export const browserAudioAdapter = new BrowserAudioAdapter();
