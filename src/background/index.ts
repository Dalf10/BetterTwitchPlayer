import type { BackgroundRequest, BackgroundResponse } from '../shared/types.js';
import { fetch7TvEmotes } from './seventv-api.js';
import {
  fetchChatBadges,
  fetchBackupLivePlaylist,
  fetchFullLiveStreamInfo,
  fetchFullVodStreamInfo,
  fetchVodCommentsAtOffset,
  fetchVodMasterPlaylist,
} from './twitch-api.js';

async function fetchTextResource(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch text (${response.status} ${response.statusText}) from ${url}`
    );
  }
  return response.text();
}

function isBackgroundRequest(message: unknown): message is BackgroundRequest {
  if (!message || typeof message !== 'object') {
    return false;
  }
  const type = (message as { type?: unknown }).type;
  return (
    type === 'FETCH_LIVE_STREAM' ||
    type === 'FETCH_VOD_PLAYLIST' ||
    type === 'FETCH_VOD_STREAM' ||
    type === 'FETCH_BACKUP_LIVE_PLAYLIST' ||
    type === 'FETCH_CHAT_BADGES' ||
    type === 'FETCH_7TV_EMOTES' ||
    type === 'FETCH_VOD_COMMENTS' ||
    type === 'FETCH_TEXT'
  );
}

/**
 * Dispatches a typed BackgroundRequest and returns a normalized BackgroundResponse.
 */
export async function handleBackgroundRequest(
  req: BackgroundRequest
): Promise<BackgroundResponse> {
  try {
    switch (req.type) {
      case 'FETCH_LIVE_STREAM': {
        const data = await fetchFullLiveStreamInfo(
          req.channel,
          req.authToken,
          req.supportedCodecs
        );
        return { ok: true, data };
      }
      case 'FETCH_VOD_PLAYLIST': {
        const data = await fetchVodMasterPlaylist(
          req.vodId,
          req.authToken,
          req.supportedCodecs
        );
        return { ok: true, data };
      }
      case 'FETCH_VOD_STREAM': {
        const data = await fetchFullVodStreamInfo(
          req.vodId,
          req.authToken,
          req.supportedCodecs
        );
        return { ok: true, data };
      }
      case 'FETCH_BACKUP_LIVE_PLAYLIST': {
        const data = await fetchBackupLivePlaylist(
          req.channel,
          req.authToken,
          req.supportedCodecs,
          req.playerTypes,
          req.targetHeight
        );
        return { ok: true, data };
      }
      case 'FETCH_CHAT_BADGES':
        return { ok: true, data: await fetchChatBadges(req.channel) };
      case 'FETCH_7TV_EMOTES': {
        const data = await fetch7TvEmotes(req.twitchUserId);
        return { ok: true, data };
      }
      case 'FETCH_VOD_COMMENTS': {
        const data = await fetchVodCommentsAtOffset(
          req.vodId,
          req.offsetSeconds,
          req.authToken
        );
        return { ok: true, data };
      }
      case 'FETCH_TEXT': {
        const data = await fetchTextResource(req.url);
        return { ok: true, data };
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message };
  }
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!isBackgroundRequest(message)) {
      return false;
    }

    void handleBackgroundRequest(message).then(sendResponse);
    return true;
  });
}
