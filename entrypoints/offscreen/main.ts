import { browser } from 'wxt/browser';
import { sharedAudioPlayer } from '../../intervention/audio/audio-player';
import type { ExtensionMessage } from '../../shared/messages';

browser.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
  if (sender.id && browser.runtime?.id && sender.id !== browser.runtime.id) {
    return false;
  }

  if (!rawMessage || typeof rawMessage !== 'object') {
    return false;
  }

  const message = rawMessage as ExtensionMessage;

  if (message.type === 'OFFSCREEN_PLAY_AUDIO') {
    sharedAudioPlayer
      .play(message.payload)
      .then((status) => {
        sendResponse({ ok: true, data: status });
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : 'offscreen_play_error',
        });
      });
    return true;
  }

  if (message.type === 'OFFSCREEN_STOP_AUDIO') {
    sharedAudioPlayer.stop();
    sendResponse({ ok: true, data: undefined });
    return false;
  }

  return false;
});
