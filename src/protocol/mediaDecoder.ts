import { rwcLog } from '@/services/logger';

export type VideoCodecKind = 'H264' | 'H265' | 'AV1' | 'VP9';

// Level 5.1 strings so 2560x1600 / 4K streams do not get clamped to Level 4.0 (1280x720 / 1080p)
// by Chromium's Windows D3D11/MediaFoundation hardware decoder.
const CODEC_CONFIGS: Record<VideoCodecKind, string> = {
  H264: 'avc1.640033',
  H265: 'hvc1.1.6.L153.90',
  AV1: 'av01.0.08M.08',
  VP9: 'vp09.00.41.08',
};

const CODEC_FALLBACKS: Partial<Record<VideoCodecKind, string[]>> = {
  H264: ['avc1.42E033', 'avc1.42E028'],
  H265: ['hev1.1.6.L153.90', 'hvc1.1.6.L120.90'],
};

export type DecoderAccelMode = 'hardware' | 'software' | 'none';

export interface SupportedVideoCodecs {
  h264: boolean;
  h265: boolean;
  av1: boolean;
  vp9: boolean;
  modes?: Record<VideoCodecKind, DecoderAccelMode>;
}

// Tracks codecs where WebCodecs only supports software decoding (e.g. headless KVM / no GPU).
const PROBED_SOFTWARE_ONLY = new Set<VideoCodecKind>();

export async function probeSupportedVideoCodecs(): Promise<SupportedVideoCodecs> {
  const modes: Record<VideoCodecKind, DecoderAccelMode> = {
    H264: 'none',
    H265: 'none',
    AV1: 'none',
    VP9: 'none',
  };
  const result: SupportedVideoCodecs = { h264: false, h265: false, av1: false, vp9: false, modes };
  if (typeof window === 'undefined' || !('VideoDecoder' in window)) {
    return result;
  }
  const probeKind = async (kind: VideoCodecKind): Promise<boolean> => {
    const candidates = [CODEC_CONFIGS[kind], ...(CODEC_FALLBACKS[kind] || [])];
    for (const codec of candidates) {
      try {
        const hwSupport = await VideoDecoder.isConfigSupported({
          codec,
          optimizeForLatency: true,
          hardwareAcceleration: 'prefer-hardware',
        });
        if (hwSupport.supported) {
          CODEC_CONFIGS[kind] = codec;
          PROBED_SOFTWARE_ONLY.delete(kind);
          modes[kind] = 'hardware';
          return true;
        }
      } catch {
        // try next candidate
      }
    }
    for (const codec of candidates) {
      try {
        const swSupport = await VideoDecoder.isConfigSupported({
          codec,
          optimizeForLatency: true,
          hardwareAcceleration: 'prefer-software',
        });
        if (swSupport.supported) {
          CODEC_CONFIGS[kind] = codec;
          PROBED_SOFTWARE_ONLY.add(kind);
          modes[kind] = 'software';
          return true;
        }
      } catch {
        // try next candidate
      }
    }
    PROBED_SOFTWARE_ONLY.delete(kind);
    modes[kind] = 'none';
    return false;
  };
  const [h264, h265, av1, vp9] = await Promise.all([
    probeKind('H264'),
    probeKind('H265'),
    probeKind('AV1'),
    probeKind('VP9'),
  ]);
  result.h264 = h264;
  result.h265 = h265;
  result.av1 = av1;
  result.vp9 = vp9;
  rwcLog.info('decoder', 'Probed WebCodecs support', result);
  return result;
}

export interface MediaDecoderStats {
  codec: string;
  isSoftware: boolean;
  width: number;
  height: number;
  decodedFrames: number;
  receivedFrames: number;
  decodeQueueSize: number;
}

/**
 * Hardware-accelerated WebCodecs video decoder (H.264 / H.265 / AV1 / VP9) + Canvas renderer.
 * Configures explicit codedWidth/codedHeight for H.264/H.265 so Chromium's Windows hardware
 * decoder does not crop high-DPI desktops to a default 1280x720 visibleRect.
 */
export class WebCodecsRenderer {
  private decoder: VideoDecoder | null = null;
  private currentCodec: VideoCodecKind | null = null;
  private waitingForKey = true;
  private width = 0;
  private height = 0;
  private expectedWidth = 0;
  private expectedHeight = 0;
  private configuredWidth = 0;
  private configuredHeight = 0;
  private softwareFallbackCodecs = new Set<VideoCodecKind>();
  private decodedFrames = 0;
  private receivedFramesInWindow = 0;
  private queueOverflowsInWindow = 0;
  private droppedWhileWaitingInWindow = 0;
  private lastCongestionNotifyAt = 0;
  private lastRefreshRequestAt = 0;
  private waitingForKeySince = 0;
  private droppedDeltasWhileWaiting = 0;
  private waitingRefreshAttempts = 0;
  private receivedFramesSinceOutput = 0;
  private firstUnrenderedFrameAt = 0;
  private ctx: CanvasRenderingContext2D | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly onFrameSize?: (width: number, height: number) => void,
    private readonly onNeedRefresh?: () => void,
    private readonly onCongestion?: (queueSize: number, isSoftware: boolean) => void,
  ) {
    this.ctx = canvas.getContext('2d', { alpha: false });
  }

  static isSupported(): boolean {
    return typeof window !== 'undefined' && 'VideoDecoder' in window;
  }

  setExpectedSize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    const changed = this.expectedWidth !== width || this.expectedHeight !== height;
    this.expectedWidth = width;
    this.expectedHeight = height;
    if (
      changed &&
      this.decoder &&
      this.currentCodec &&
      (this.configuredWidth !== width || this.configuredHeight !== height)
    ) {
      const codec = this.currentCodec;
      this.initDecoder(codec);
      this.onNeedRefresh?.();
    }
  }

  /**
   * Unconditionally resets the active VideoDecoder on display switch (even when two monitors
   * share the exact same resolution) so old-display DPB reference frames can never corrupt the
   * new display's stream.
   */
  resetForDisplaySwitch(expectedWidth?: number, expectedHeight?: number): void {
    if (expectedWidth && expectedWidth > 0 && expectedHeight && expectedHeight > 0) {
      this.expectedWidth = expectedWidth;
      this.expectedHeight = expectedHeight;
    }
    if (this.decoder && this.currentCodec) {
      this.initDecoder(this.currentCodec);
    } else {
      this.waitingForKey = true;
      this.waitingForKeySince = performance.now();
      this.droppedDeltasWhileWaiting = 0;
      this.waitingRefreshAttempts = 0;
    }
  }

  private static readonly HW_DECODE_QUEUE_DROP_THRESHOLD = 10;
  private static readonly SOFT_DECODE_QUEUE_DROP_THRESHOLD = 16;
  private static readonly HW_REFRESH_COOLDOWN_MS = 1200;
  private static readonly SOFT_REFRESH_COOLDOWN_MS = 1800;
  private static readonly WAITING_KEY_STARVE_DELTAS = 5;
  private static readonly HW_WAITING_KEY_STARVE_MS = 1500;
  private static readonly SOFT_WAITING_KEY_STARVE_MS = 2000;
  private static readonly SILENT_STALL_MIN_FRAMES = 15;
  private static readonly SILENT_STALL_MS = 2200;
  private static readonly CONGESTION_NOTIFY_COOLDOWN_MS = 800;

  private isCurrentCodecSoftware(): boolean {
    return (
      this.currentCodec !== null &&
      (this.softwareFallbackCodecs.has(this.currentCodec) ||
        PROBED_SOFTWARE_ONLY.has(this.currentCodec))
    );
  }

  private forceRequestRefresh(reason: string): void {
    this.lastRefreshRequestAt = performance.now();
    rwcLog.warn('decoder', `Requesting keyframe refresh (${reason})`);
    this.onNeedRefresh?.();
  }

  private requestRefreshThrottled(reason: string, minIntervalMs?: number): void {
    const now = performance.now();
    const cooldown =
      minIntervalMs ??
      (this.isCurrentCodecSoftware()
        ? WebCodecsRenderer.SOFT_REFRESH_COOLDOWN_MS
        : WebCodecsRenderer.HW_REFRESH_COOLDOWN_MS);
    if (now - this.lastRefreshRequestAt < cooldown) return;
    this.forceRequestRefresh(reason);
  }

  private enterWaitingForKey(reason: string): void {
    const now = performance.now();
    if (!this.waitingForKey) {
      this.waitingForKey = true;
      this.waitingForKeySince = now;
      this.droppedDeltasWhileWaiting = 0;
      this.waitingRefreshAttempts = 0;
    }
    this.requestRefreshThrottled(reason);
  }

  feed(codec: VideoCodecKind, data: Uint8Array, isKey: boolean, timestampUs: number): void {
    if (!WebCodecsRenderer.isSupported() || data.length === 0) return;
    const now = performance.now();
    this.receivedFramesInWindow += 1;

    if (this.currentCodec !== codec || !this.decoder || this.decoder.state === 'closed') {
      this.initDecoder(codec);
    }
    if (!this.decoder || this.decoder.state !== 'configured') return;

    const isSoft = this.isCurrentCodecSoftware();
    const queueThreshold = isSoft
      ? WebCodecsRenderer.SOFT_DECODE_QUEUE_DROP_THRESHOLD
      : WebCodecsRenderer.HW_DECODE_QUEUE_DROP_THRESHOLD;
    const starveMs = isSoft
      ? WebCodecsRenderer.SOFT_WAITING_KEY_STARVE_MS
      : WebCodecsRenderer.HW_WAITING_KEY_STARVE_MS;
    const baseRefreshMs = isSoft
      ? WebCodecsRenderer.SOFT_REFRESH_COOLDOWN_MS
      : WebCodecsRenderer.HW_REFRESH_COOLDOWN_MS;

    if (this.waitingForKey) {
      if (!isKey) {
        this.droppedDeltasWhileWaiting += 1;
        this.droppedWhileWaitingInWindow += 1;
        if (this.waitingForKeySince === 0) {
          this.waitingForKeySince = now;
        }
        // Only fires while host is actively sending delta frames (never on static/idle screen).
        // Re-requests a keyframe with bounded backoff (up to 5s) if a prior refresh was missed.
        const backoffMs = Math.min(
          5000,
          Math.max(baseRefreshMs, 1500 * Math.pow(2, Math.min(2, this.waitingRefreshAttempts))),
        );
        if (
          this.droppedDeltasWhileWaiting >= WebCodecsRenderer.WAITING_KEY_STARVE_DELTAS &&
          now - this.waitingForKeySince >= starveMs &&
          now - this.lastRefreshRequestAt >= backoffMs
        ) {
          this.waitingRefreshAttempts += 1;
          this.requestRefreshThrottled(
            `waitingForKey starvation (dropped=${this.droppedDeltasWhileWaiting}, wait=${Math.round(now - this.waitingForKeySince)}ms)`,
            backoffMs,
          );
        }
        return;
      }
      this.waitingForKey = false;
      this.waitingForKeySince = 0;
      this.droppedDeltasWhileWaiting = 0;
      this.waitingRefreshAttempts = 0;
    }

    const qLen = this.decoder.decodeQueueSize;
    if (isSoft && qLen >= 6 && now - this.lastCongestionNotifyAt >= WebCodecsRenderer.CONGESTION_NOTIFY_COOLDOWN_MS) {
      this.lastCongestionNotifyAt = now;
      this.onCongestion?.(qLen, isSoft);
    }

    if (!isKey && qLen >= queueThreshold) {
      this.queueOverflowsInWindow += 1;
      if (now - this.lastCongestionNotifyAt >= WebCodecsRenderer.CONGESTION_NOTIFY_COOLDOWN_MS) {
        this.lastCongestionNotifyAt = now;
        this.onCongestion?.(qLen, isSoft);
      }
      // Never destroy the decoder into waitingForKey unless we actually send a keyframe refresh:
      // flushing while refresh_video is suppressed by cooldown leaves the decoder silently
      // dropping every delta frame until starvation fires (>2s later).
      const canFlushWithRefresh = now - this.lastRefreshRequestAt >= baseRefreshMs;
      if (canFlushWithRefresh || qLen >= queueThreshold * 2) {
        this.initDecoder(codec);
        this.forceRequestRefresh(
          canFlushWithRefresh
            ? `decodeQueueSize=${qLen} (flushed)`
            : `decodeQueueSize=${qLen} (hard-ceiling flushed)`,
        );
        return;
      }
    }

    if (this.receivedFramesSinceOutput === 0) {
      this.firstUnrenderedFrameAt = now;
    }
    this.receivedFramesSinceOutput += 1;

    // Distinguish genuine silent VideoDecoder stall (active stream arriving, 0 frames emitted
    // for >2.2s across >=15 frames) from static/idle screen (0 frames arriving) and brief jitter.
    if (
      this.receivedFramesSinceOutput >= WebCodecsRenderer.SILENT_STALL_MIN_FRAMES &&
      this.firstUnrenderedFrameAt > 0 &&
      now - this.firstUnrenderedFrameAt >= WebCodecsRenderer.SILENT_STALL_MS
    ) {
      const stalledMs = Math.round(now - this.firstUnrenderedFrameAt);
      const fed = this.receivedFramesSinceOutput;
      rwcLog.warn(
        'decoder',
        `Silent VideoDecoder stall on ${codec} (fed=${fed} frames over ${stalledMs}ms with 0 output); resetting decoder`,
      );
      this.initDecoder(codec);
      this.requestRefreshThrottled(`silent stall (${fed} frames / ${stalledMs}ms)`, 1000);
      return;
    }

    try {
      const chunk = new EncodedVideoChunk({
        type: isKey ? 'key' : 'delta',
        timestamp: timestampUs,
        data,
      });
      this.decoder.decode(chunk);
    } catch (err) {
      rwcLog.warn('decoder', `decode() threw on ${codec} (key=${isKey})`, err);
      this.enterWaitingForKey('decode throw');
    }
  }

  private initDecoder(codec: VideoCodecKind): void {
    this.close();
    this.currentCodec = codec;
    this.waitingForKey = true;
    this.waitingForKeySince = performance.now();
    this.droppedDeltasWhileWaiting = 0;
    this.waitingRefreshAttempts = 0;
    this.receivedFramesSinceOutput = 0;
    this.firstUnrenderedFrameAt = 0;
    const useSoftware = this.softwareFallbackCodecs.has(codec) || PROBED_SOFTWARE_ONLY.has(codec);

    const decoder = new VideoDecoder({
      output: (frame: VideoFrame) => {
        try {
          const w = frame.displayWidth || frame.codedWidth;
          const h = frame.displayHeight || frame.codedHeight;

          // Guard against Chromium Windows D3D11 H.264/H.265 visibleRect cropping (e.g. 1280x720 crop on 2560x1600):
          // if hardware decoder outputs a severely cropped visibleRect vs codedWidth/expectedWidth,
          // switch this codec to software/no-preference and request a fresh keyframe.
          if (
            !useSoftware &&
            (codec === 'H264' || codec === 'H265') &&
            ((frame.codedWidth > 0 && w > 0 && frame.codedWidth - w > 64) ||
              (this.expectedWidth > 0 &&
                w > 0 &&
                w < this.expectedWidth * 0.75 &&
                (frame.codedWidth >= this.expectedWidth * 0.9 ||
                  Math.abs(w / h - this.expectedWidth / this.expectedHeight) > 0.15)))
          ) {
            rwcLog.warn('decoder', `Detected cropped hardware output on ${codec}, switching to software fallback`, {
              displayWidth: w,
              displayHeight: h,
              codedWidth: frame.codedWidth,
              expectedWidth: this.expectedWidth,
              expectedHeight: this.expectedHeight,
            });
            this.softwareFallbackCodecs.add(codec);
            window.setTimeout(() => {
              if (this.currentCodec === codec) {
                this.initDecoder(codec);
                this.requestRefreshThrottled('software fallback');
              }
            }, 0);
            return;
          }

          if (w > 0 && h > 0) {
            const sizeChanged = this.width !== w || this.height !== h;
            if (this.canvas.width !== w || this.canvas.height !== h) {
              this.canvas.width = w;
              this.canvas.height = h;
            }
            if (sizeChanged) {
              this.width = w;
              this.height = h;
              this.onFrameSize?.(w, h);
            }
          }
          if (this.ctx && this.canvas.width > 0 && this.canvas.height > 0) {
            this.ctx.drawImage(frame, 0, 0, this.canvas.width, this.canvas.height);
          }
          this.decodedFrames += 1;
          this.receivedFramesSinceOutput = 0;
          this.firstUnrenderedFrameAt = 0;
          this.droppedDeltasWhileWaiting = 0;
          this.waitingRefreshAttempts = 0;
        } finally {
          frame.close();
        }
      },
      error: (err) => {
        if (!useSoftware) {
          rwcLog.warn('decoder', `Hardware ${codec} decoder failed, falling back to software decoding`, err);
          this.softwareFallbackCodecs.add(codec);
          window.setTimeout(() => {
            if (this.currentCodec === codec) {
              this.initDecoder(codec);
              this.requestRefreshThrottled(`software fallback (${codec})`, 500);
            }
          }, 0);
          return;
        }
        rwcLog.error('decoder', `VideoDecoder error on ${codec}`, err);
        this.enterWaitingForKey(`decoder error on ${codec}`);
      },
    });

    const config: VideoDecoderConfig = {
      codec: CODEC_CONFIGS[codec],
      optimizeForLatency: true,
      hardwareAcceleration: useSoftware ? 'prefer-software' : 'prefer-hardware',
    };
    // Explicit codedWidth/codedHeight/displayAspect* is only needed for H.264/H.265 to prevent
    // Chromium's Windows D3D11 decoder from cropping high-DPI desktops to 1280x720. Leaving
    // displayAspect* unset on AV1/VP9 lets the bitstream's own sequence header control exact
    // display dimensions without stretching across resolution or aspect-ratio changes.
    if (
      (codec === 'H264' || codec === 'H265') &&
      this.expectedWidth > 0 &&
      this.expectedHeight > 0
    ) {
      config.codedWidth = this.expectedWidth;
      config.codedHeight = this.expectedHeight;
      config.displayAspectWidth = this.expectedWidth;
      config.displayAspectHeight = this.expectedHeight;
    }
    this.configuredWidth = this.expectedWidth > 0 ? this.expectedWidth : 0;
    this.configuredHeight = this.expectedHeight > 0 ? this.expectedHeight : 0;

    rwcLog.info('decoder', `Configured ${useSoftware ? 'Soft ' : ''}${codec} decoder`, {
      codec: config.codec,
      hw: config.hardwareAcceleration,
      expected: this.expectedWidth > 0 ? `${this.expectedWidth}x${this.expectedHeight}` : 'auto',
    });
    try {
      decoder.configure(config);
      this.decoder = decoder;
    } catch (err) {
      try {
        decoder.close();
      } catch {
        // ignore
      }
      if (!useSoftware) {
        rwcLog.warn('decoder', `Hardware ${codec} configure() threw, retrying with software decoding`, err);
        this.softwareFallbackCodecs.add(codec);
        this.initDecoder(codec);
        return;
      }
      rwcLog.error('decoder', `Software ${codec} configure() failed`, err);
    }
  }

  getStats(): MediaDecoderStats {
    const isSoftware = this.isCurrentCodecSoftware();
    return {
      codec: this.currentCodec ? (isSoftware ? `Soft ${this.currentCodec}` : this.currentCodec) : '-',
      isSoftware,
      width: this.width,
      height: this.height,
      decodedFrames: this.decodedFrames,
      receivedFrames: this.receivedFramesInWindow,
      decodeQueueSize: this.decoder?.decodeQueueSize ?? 0,
    };
  }

  resetWindowCounts(): {
    decoded: number;
    received: number;
    overflows: number;
    droppedWhileWaiting: number;
  } {
    const decoded = this.decodedFrames;
    const received = this.receivedFramesInWindow;
    const overflows = this.queueOverflowsInWindow;
    const droppedWhileWaiting = this.droppedWhileWaitingInWindow;
    this.decodedFrames = 0;
    this.receivedFramesInWindow = 0;
    this.queueOverflowsInWindow = 0;
    this.droppedWhileWaitingInWindow = 0;
    return { decoded, received, overflows, droppedWhileWaiting };
  }

  resetDecodedCount(): number {
    return this.resetWindowCounts().decoded;
  }

  close(): void {
    if (this.decoder && this.decoder.state !== 'closed') {
      try {
        this.decoder.close();
      } catch {}
    }
    this.decoder = null;
    this.currentCodec = null;
    this.waitingForKey = true;
  }
}

/**
 * WebCodecs Opus audio decoder + WebAudio playback (with iOS/Safari gesture unlock).
 */
export class WebCodecsAudioPlayer {
  private decoder: AudioDecoder | null = null;
  private audioCtx: AudioContext | null = null;
  private nextPlayTime = 0;
  private muted = false;

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  unlock(): void {
    if (!this.audioCtx && typeof AudioContext !== 'undefined') {
      this.audioCtx = new AudioContext({ sampleRate: 48000 });
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().catch(() => {});
    }
  }

  feedOpus(data: Uint8Array, timestampUs: number): void {
    if (this.muted || data.length === 0 || typeof window === 'undefined' || !('AudioDecoder' in window)) {
      return;
    }
    if (!this.decoder || this.decoder.state === 'closed') {
      this.init();
    }
    if (!this.decoder || this.decoder.state !== 'configured') return;
    try {
      const chunk = new EncodedAudioChunk({
        type: 'key',
        timestamp: timestampUs,
        data,
      });
      this.decoder.decode(chunk);
    } catch {
      // ignore corrupted audio chunk
    }
  }

  private init(): void {
    this.close();
    if (!this.audioCtx && typeof AudioContext !== 'undefined') {
      this.audioCtx = new AudioContext({ sampleRate: 48000 });
    }
    const decoder = new AudioDecoder({
      output: (audioData: AudioData) => {
        try {
          if (this.muted || !this.audioCtx || this.audioCtx.state !== 'running') return;
          const channels = Math.min(2, audioData.numberOfChannels || 2);
          const frames = audioData.numberOfFrames;
          const buffer = this.audioCtx.createBuffer(channels, frames, audioData.sampleRate || 48000);
          for (let ch = 0; ch < channels; ch++) {
            const plane = new Float32Array(frames);
            audioData.copyTo(plane, { planeIndex: ch, format: 'f32-planar' });
            buffer.copyToChannel(plane, ch);
          }
          const src = this.audioCtx.createBufferSource();
          src.buffer = buffer;
          src.connect(this.audioCtx.destination);
          const now = this.audioCtx.currentTime;
          if (this.nextPlayTime < now || this.nextPlayTime - now > 0.25) {
            this.nextPlayTime = now + 0.02;
          }
          src.start(this.nextPlayTime);
          this.nextPlayTime += buffer.duration;
        } catch {
          // ignore audio scheduling errors
        } finally {
          audioData.close();
        }
      },
      error: () => {},
    });
    try {
      decoder.configure({
        codec: 'opus',
        sampleRate: 48000,
        numberOfChannels: 2,
      });
      this.decoder = decoder;
    } catch {
      this.decoder = null;
    }
  }

  close(): void {
    if (this.decoder && this.decoder.state !== 'closed') {
      try {
        this.decoder.close();
      } catch {}
    }
    this.decoder = null;
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.nextPlayTime = 0;
  }
}
