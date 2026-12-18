// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { ChatHistorySync } from '../src/content/chat-history';
import type { ChatMessage, TimelineState } from '../src/shared/types';

function makeMsg(id: string, timestampMs: number, text = id): ChatMessage {
  return {
    id,
    timestampMs,
    author: 'user',
    authorColor: '#9147ff',
    badges: [],
    fragments: [{ type: 'text', text }],
  };
}

function makeTimeline(overrides: Partial<TimelineState> = {}): TimelineState {
  return {
    mode: 'live',
    isLiveEdge: true,
    paused: false,
    currentEpochMs: 1_000_000,
    liveEdgeEpochMs: 1_000_000,
    timelineStartEpochMs: 700_000,
    localBufferStartEpochMs: 700_000,
    localBufferEndEpochMs: 1_000_000,
    vodStartEpochMs: null,
    vodAvailable: false,
    latencySeconds: 2,
    playbackRate: 1,
    ...overrides,
  };
}

describe('ChatHistorySync', () => {
  it('emits live messages at the live edge and deduplicates by id', () => {
    const onEmit = vi.fn();
    const onClear = vi.fn();
    const sync = new ChatHistorySync({ onEmit, onClear });

    const m1 = makeMsg('m1', 1000);
    const m2 = makeMsg('m2', 2000);
    sync.recordLiveMessage(m1);
    sync.recordLiveMessage(m1); // duplicate
    sync.recordLiveMessage(m2);

    expect(onEmit).toHaveBeenCalledTimes(2);
    expect(onEmit).toHaveBeenNthCalledWith(1, m1);
    expect(onEmit).toHaveBeenNthCalledWith(2, m2);
    expect(sync.size()).toBe(2);
  });

  it('caps history at 5000 messages and evicts the oldest', () => {
    const onEmit = vi.fn();
    const onClear = vi.fn();
    const sync = new ChatHistorySync({ onEmit, onClear });

    for (let i = 0; i < 5005; i++) {
      sync.recordLiveMessage(makeMsg(`m-${i}`, 10_000 + i));
    }

    expect(sync.size()).toBe(5000);
    // Evicted m-0 can be inserted again if encountered later
    sync.recordLiveMessage(makeMsg('m-0', 20_000));
    expect(sync.size()).toBe(5000);
  });

  it('suppresses live messages when rewound, seeds window, replays chronologically, and freezes when paused', () => {
    const emitted: ChatMessage[] = [];
    const onEmit = vi.fn((m: ChatMessage) => emitted.push(m));
    const onClear = vi.fn();
    const sync = new ChatHistorySync({ onEmit, onClear });

    // Record live messages from t=100_000 to t=200_000
    sync.recordLiveMessage(makeMsg('old', 10_000));
    sync.recordLiveMessage(makeMsg('s1', 90_000));
    sync.recordLiveMessage(makeMsg('s2', 110_000));
    sync.recordLiveMessage(makeMsg('s3', 120_000));
    sync.recordLiveMessage(makeMsg('r1', 121_500));
    sync.recordLiveMessage(makeMsg('r2', 122_500));
    sync.recordLiveMessage(makeMsg('future', 195_000));

    onEmit.mockClear();
    emitted.length = 0;

    // Rewind to t=120_000 (within 60s seed window: [60_000, 120_000] -> s1, s2, s3)
    sync.syncToTimeline(
      makeTimeline({
        mode: 'local-dvr',
        isLiveEdge: false,
        currentEpochMs: 120_000,
        liveEdgeEpochMs: 200_000,
      })
    );

    expect(onClear).toHaveBeenCalledTimes(1);
    expect(emitted.map((m) => m.id)).toEqual(['s1', 's2', 's3']);

    // Incoming live message while rewound must NOT emit
    onEmit.mockClear();
    emitted.length = 0;
    sync.recordLiveMessage(makeMsg('live-leak', 201_000));
    expect(onEmit).not.toHaveBeenCalled();

    // Advance playback cursor to t=122_000 -> emits r1
    sync.syncToTimeline(
      makeTimeline({
        mode: 'local-dvr',
        isLiveEdge: false,
        currentEpochMs: 122_000,
        liveEdgeEpochMs: 201_000,
      })
    );
    expect(emitted.map((m) => m.id)).toEqual(['r1']);

    // Pause at t=123_000 -> does NOT emit r2 while paused
    emitted.length = 0;
    sync.syncToTimeline(
      makeTimeline({
        mode: 'local-dvr',
        isLiveEdge: false,
        paused: true,
        currentEpochMs: 123_000,
        liveEdgeEpochMs: 202_000,
      })
    );
    expect(emitted).toEqual([]);

    // Unpause at t=123_000 -> emits r2
    sync.syncToTimeline(
      makeTimeline({
        mode: 'local-dvr',
        isLiveEdge: false,
        paused: false,
        currentEpochMs: 123_000,
        liveEdgeEpochMs: 202_000,
      })
    );
    expect(emitted.map((m) => m.id)).toEqual(['r2']);
  });

  it('re-seeds recent live messages up to maxSeed when returning to the live edge', () => {
    const emitted: ChatMessage[] = [];
    const onEmit = vi.fn((m: ChatMessage) => emitted.push(m));
    const onClear = vi.fn();
    const sync = new ChatHistorySync({ onEmit, onClear });

    sync.recordLiveMessage(makeMsg('m1', 100_000));
    sync.recordLiveMessage(makeMsg('m2', 150_000));
    sync.recordLiveMessage(makeMsg('m3', 180_000));
    sync.recordLiveMessage(makeMsg('m4', 195_000));

    // Enter rewound state
    sync.syncToTimeline(
      makeTimeline({
        mode: 'local-dvr',
        isLiveEdge: false,
        currentEpochMs: 100_000,
        liveEdgeEpochMs: 200_000,
      })
    );

    // Record another live message while rewound
    sync.recordLiveMessage(makeMsg('m5', 199_000));

    onClear.mockClear();
    emitted.length = 0;

    // Return to live edge with maxSeed = 2 (window [140_000, 200_000] -> m2, m3, m4, m5 -> last 2: m4, m5)
    sync.syncToTimeline(
      makeTimeline({
        mode: 'live',
        isLiveEdge: true,
        currentEpochMs: 200_000,
        liveEdgeEpochMs: 200_000,
      }),
      2
    );

    expect(onClear).toHaveBeenCalledTimes(1);
    expect(emitted.map((m) => m.id)).toEqual(['m4', 'm5']);

    // Subsequent live-edge ticks should not clear or re-seed
    sync.syncToTimeline(
      makeTimeline({
        mode: 'live',
        isLiveEdge: true,
        currentEpochMs: 201_000,
        liveEdgeEpochMs: 201_000,
      }),
      2
    );
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('prefetches dense standalone pages and replays overlapping comments once', async () => {
    const emitted: string[] = [];
    const request = vi.fn()
      .mockResolvedValueOnce([makeMsg('now', 3600000), makeMsg('next', 3615000)])
      .mockResolvedValueOnce([makeMsg('next', 3615000), makeMsg('later', 3630000)]);
    const sync = new ChatHistorySync({
      onEmit: msg => emitted.push(msg.id), onClear: vi.fn(), onRequestVodComments: request,
    });
    for (let t = 3600; t <= 3616; t++) {
      sync.syncToTimeline(makeTimeline({ isStandaloneVod: true, isLiveEdge: false,
        currentEpochMs: t * 1000, vodAvailable: true, vodStartEpochMs: 0 }));
      await Promise.resolve();
      expect(emitted).toEqual(t < 3615 ? ['now'] : ['now', 'next']);
    }
    expect(request.mock.calls).toEqual([[3600], [3616]]);
  });

  it('requests VOD comments once per 60s bucket when window is empty and skips when covered', () => {
    const onEmit = vi.fn();
    const onClear = vi.fn();
    const onRequestVodComments = vi.fn();
    const sync = new ChatHistorySync({
      onEmit,
      onClear,
      onRequestVodComments,
    });

    const vodStart = 1_000_000;

    // Bucket 1: offset 75s -> no messages in [1_045_000, 1_105_000]
    sync.syncToTimeline(
      makeTimeline({
        mode: 'vod-dvr',
        isLiveEdge: false,
        currentEpochMs: vodStart + 75_000,
        liveEdgeEpochMs: vodStart + 300_000,
        vodStartEpochMs: vodStart,
        vodAvailable: true,
      })
    );
    expect(onRequestVodComments).toHaveBeenCalledTimes(1);
    expect(onRequestVodComments).toHaveBeenCalledWith(75);

    // Same 60s bucket (offset 90s -> bucket 1) should not request again
    sync.syncToTimeline(
      makeTimeline({
        mode: 'vod-dvr',
        isLiveEdge: false,
        currentEpochMs: vodStart + 90_000,
        liveEdgeEpochMs: vodStart + 300_000,
        vodStartEpochMs: vodStart,
        vodAvailable: true,
      })
    );
    expect(onRequestVodComments).toHaveBeenCalledTimes(1);

    // Merge historical message covering bucket 3 (offset 190s)
    sync.mergeHistoricalMessages([makeMsg('vod-1', vodStart + 190_000)]);

    // Seek to offset 185s (bucket 3): covered within +-30s by vod-1 -> skips request
    sync.syncToTimeline(
      makeTimeline({
        mode: 'vod-dvr',
        isLiveEdge: false,
        currentEpochMs: vodStart + 185_000,
        liveEdgeEpochMs: vodStart + 300_000,
        vodStartEpochMs: vodStart,
        vodAvailable: true,
      })
    );
    expect(onRequestVodComments).toHaveBeenCalledTimes(1);

    // Seek to offset 320s (bucket 5): empty window -> requests again
    sync.syncToTimeline(
      makeTimeline({
        mode: 'vod-dvr',
        isLiveEdge: false,
        currentEpochMs: vodStart + 320_000,
        liveEdgeEpochMs: vodStart + 500_000,
        vodStartEpochMs: vodStart,
        vodAvailable: true,
      })
    );
    expect(onRequestVodComments).toHaveBeenCalledTimes(2);
    expect(onRequestVodComments).toHaveBeenLastCalledWith(320);
  });

  it('handles standalone VOD timeline without leaking live messages and resets cleanly on clear/destroy', () => {
    const emitted: ChatMessage[] = [];
    const onEmit = vi.fn((m: ChatMessage) => emitted.push(m));
    const onClear = vi.fn();
    const sync = new ChatHistorySync({ onEmit, onClear });

    sync.mergeHistoricalMessages([
      makeMsg('v1', 50_000),
      makeMsg('v2', 62_000),
    ]);

    sync.syncToTimeline(
      makeTimeline({
        mode: 'vod-dvr',
        isLiveEdge: true, // even if true, isStandaloneVod forces Case B
        isStandaloneVod: true,
        currentEpochMs: 60_000,
        liveEdgeEpochMs: 120_000,
      })
    );

    expect(emitted.map((m) => m.id)).toEqual(['v1']);

    // Live message should not emit during standalone VOD
    sync.recordLiveMessage(makeMsg('live-msg', 200_000));
    expect(emitted.map((m) => m.id)).toEqual(['v1']);

    sync.clear();
    expect(sync.size()).toBe(0);
    expect(onClear).toHaveBeenCalledTimes(2);

    sync.destroy();
    sync.recordLiveMessage(makeMsg('after-destroy', 210_000));
    expect(sync.size()).toBe(0);
  });

  it('reseeds current VOD/rewound window without resetting history and ignores live edge', () => {
    const emitted: ChatMessage[] = [];
    const onEmit = vi.fn((m: ChatMessage) => emitted.push(m));
    const onClear = vi.fn();
    const sync = new ChatHistorySync({ onEmit, onClear });

    sync.mergeHistoricalMessages([
      makeMsg('v1', 40_000),
      makeMsg('v2', 55_000),
      makeMsg('v3', 75_000),
    ]);

    sync.reseed(
      makeTimeline({
        mode: 'vod-dvr',
        isLiveEdge: false,
        isStandaloneVod: true,
        currentEpochMs: 60_000,
        liveEdgeEpochMs: 120_000,
      })
    );

    expect(onClear).toHaveBeenCalledTimes(1);
    expect(emitted.map((m) => m.id)).toEqual(['v1', 'v2']);
    expect(sync.size()).toBe(3);

    // Live edge (non-VOD) should be a no-op
    onClear.mockClear();
    emitted.length = 0;
    sync.reseed(
      makeTimeline({
        mode: 'live',
        isLiveEdge: true,
        isStandaloneVod: false,
        currentEpochMs: 60_000,
      })
    );
    expect(onClear).not.toHaveBeenCalled();
    expect(emitted).toEqual([]);
  });
});
