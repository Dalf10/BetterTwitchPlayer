import type { ChatFragment, ThirdPartyEmote } from '../shared/types';

const INVISIBLE_CHAR_REGEX = /[\u034f\u200b-\u200d\u2060\ufeff\u{e0000}-\u{e007f}]+/gu;

/**
 * Builds a lookup map of third-party emotes keyed by exact emote code.
 */
export function buildEmoteMap(
  emotes: ThirdPartyEmote[]
): Map<string, ThirdPartyEmote> {
  const map = new Map<string, ThirdPartyEmote>();
  for (const emote of emotes) {
    if (emote.code) {
      map.set(emote.code, emote);
    }
  }
  return map;
}

/**
 * Replaces matching tokens inside text chat fragments with third-party emote fragments,
 * preserving whitespace, existing emote fragments, and coalescing adjacent text fragments.
 */
export function applyThirdPartyEmotes(
  fragments: ChatFragment[],
  emoteMap: Map<string, ThirdPartyEmote>
): ChatFragment[] {
  if (emoteMap.size === 0) {
    return fragments;
  }

  const result: ChatFragment[] = [];
  let pendingText = '';

  const flushPendingText = () => {
    if (pendingText.length > 0) {
      result.push({ type: 'text', text: pendingText });
      pendingText = '';
    }
  };

  for (const fragment of fragments) {
    if (fragment.type === 'emote') {
      flushPendingText();
      result.push(fragment);
      continue;
    }

    const tokens = fragment.text.split(/(\s+)/);
    for (const token of tokens) {
      if (!token) {
        continue;
      }

      if (!/^\s+$/.test(token)) {
        const lookupKey = token.replace(INVISIBLE_CHAR_REGEX, '');
        const emote = lookupKey ? emoteMap.get(lookupKey) : undefined;
        if (emote) {
          flushPendingText();
          result.push({
            type: 'emote',
            src: emote.url,
            alt: emote.code,
          });
          continue;
        }
      }

      pendingText += token;
    }
  }

  flushPendingText();
  return result;
}
