export interface AudioProcessingConfig {
  volumeBoost: number;
  compressorEnabled: boolean;
}

const COMPRESSOR_MAKEUP_GAIN = 1.28;

/**
 * Zero-overhead Web Audio graph (`MediaElementAudioSourceNode` -> optional
 * `DynamicsCompressorNode` -> `GainNode` -> `destination`) created lazily only
 * when `volumeBoost > 1` or `compressorEnabled` is active.
 */
export class VideoAudioProcessor {
  private readonly video: HTMLVideoElement;
  private ctx: AudioContext | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private gainNode: GainNode | null = null;
  private compressorWired = false;
  private config: AudioProcessingConfig = {
    volumeBoost: 1,
    compressorEnabled: false,
  };
  private destroyed = false;

  private readonly onMediaPlay = (): void => {
    this.resumeIfNeeded();
  };

  constructor(video: HTMLVideoElement, initial?: Partial<AudioProcessingConfig>) {
    this.video = video;
    if (initial) {
      this.config = {
        volumeBoost: this.clampBoost(initial.volumeBoost ?? 1),
        compressorEnabled: Boolean(initial.compressorEnabled),
      };
    }
    this.video.addEventListener('play', this.onMediaPlay);
    this.video.addEventListener('playing', this.onMediaPlay);
    this.apply();
  }

  public update(next: Partial<AudioProcessingConfig>): void {
    if (this.destroyed) {
      return;
    }
    const nextBoost =
      next.volumeBoost !== undefined
        ? this.clampBoost(next.volumeBoost)
        : this.config.volumeBoost;
    const nextComp =
      next.compressorEnabled !== undefined
        ? Boolean(next.compressorEnabled)
        : this.config.compressorEnabled;

    if (
      Math.abs(nextBoost - this.config.volumeBoost) < 0.001 &&
      nextComp === this.config.compressorEnabled
    ) {
      return;
    }

    this.config = {
      volumeBoost: nextBoost,
      compressorEnabled: nextComp,
    };
    this.apply();
  }

  public getConfig(): AudioProcessingConfig {
    return { ...this.config };
  }

  public isGraphInitialized(): boolean {
    return this.ctx !== null;
  }

  public destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.video.removeEventListener('play', this.onMediaPlay);
    this.video.removeEventListener('playing', this.onMediaPlay);

    try {
      this.sourceNode?.disconnect();
      this.compressorNode?.disconnect();
      this.gainNode?.disconnect();
    } catch {
      // Ignore disconnect errors.
    }

    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => {});
    }

    this.sourceNode = null;
    this.compressorNode = null;
    this.gainNode = null;
    this.ctx = null;
    this.compressorWired = false;
  }

  private clampBoost(raw: number): number {
    if (!Number.isFinite(raw)) {
      return 1;
    }
    return Math.max(1, Math.min(3, raw));
  }

  private needsProcessing(): boolean {
    return this.config.volumeBoost > 1.001 || this.config.compressorEnabled;
  }

  private ensureGraph(): boolean {
    if (this.ctx && this.sourceNode && this.compressorNode && this.gainNode) {
      return true;
    }
    if (this.destroyed || typeof window === 'undefined') {
      return false;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) {
      return false;
    }

    try {
      const ctx = new AudioCtx();
      const source = ctx.createMediaElementSource(this.video);
      const compressor = ctx.createDynamicsCompressor();
      // Tuned for speech/stream loudness normalization: lifts quiet voices & tames screams
      compressor.threshold.value = -26;
      compressor.knee.value = 18;
      compressor.ratio.value = 6;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.22;

      const gain = ctx.createGain();
      gain.gain.value = 1;

      source.connect(gain);
      gain.connect(ctx.destination);

      this.ctx = ctx;
      this.sourceNode = source;
      this.compressorNode = compressor;
      this.gainNode = gain;
      this.compressorWired = false;
      return true;
    } catch {
      return false;
    }
  }

  private resumeIfNeeded(): void {
    if (this.destroyed) {
      return;
    }
    if (!this.ctx && this.needsProcessing()) {
      this.apply();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  private apply(): void {
    if (this.destroyed) {
      return;
    }

    // Do not allocate an AudioContext until user actually enables boost or compressor.
    if (!this.ctx && !this.needsProcessing()) {
      return;
    }

    if (!this.ensureGraph() || !this.ctx || !this.sourceNode || !this.compressorNode || !this.gainNode) {
      return;
    }

    if (this.config.compressorEnabled !== this.compressorWired) {
      try {
        this.sourceNode.disconnect();
        this.compressorNode.disconnect();
        if (this.config.compressorEnabled) {
          this.sourceNode.connect(this.compressorNode);
          this.compressorNode.connect(this.gainNode);
          this.compressorWired = true;
        } else {
          this.sourceNode.connect(this.gainNode);
          this.compressorWired = false;
        }
      } catch {
        // Ignore graph rewiring failures.
      }
    }

    const effectiveGain =
      this.config.volumeBoost *
      (this.config.compressorEnabled ? COMPRESSOR_MAKEUP_GAIN : 1);

    try {
      this.gainNode.gain.setTargetAtTime(
        effectiveGain,
        this.ctx.currentTime,
        0.015
      );
    } catch {
      this.gainNode.gain.value = effectiveGain;
    }

    if (!this.video.paused && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }
}
