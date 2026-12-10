export type VideoCodecKind = 'H264' | 'H265' | 'AV1' | 'VP9';

const CODEC_CONFIGS: Record<VideoCodecKind, string> = {
  H264: 'avc1.42E028',
  H265: 'hvc1.1.6.L120.90',
  AV1: 'av01.0.04M.08',
  VP9: 'vp09.00.10.08',
};

export interface SupportedVideoCodecs {
  h264: boolean;
  h265: boolean;
  av1: boolean;
  vp9: boolean;
}

export async function probeSupportedVideoCodecs(): Promise<SupportedVideoCodecs> {
  const result: SupportedVideoCodecs = { h264: false, h265: false, av1: false, vp9: false };
  if (typeof window === 'undefined' || !('VideoDecoder' in window)) {
    return result;
  }
  const probe = async (codec: string): Promise<boolean> => {
    try {
      const support = await VideoDecoder.isConfigSupported({
        codec,
        optimizeForLatency: true,
      });
      return Boolean(support.supported);
    } catch {
      return false;
    }
  };
  const [h264, h265, av1, vp9] = await Promise.all([
    probe(CODEC_CONFIGS.H264),
    probe(CODEC_CONFIGS.H265),
    probe(CODEC_CONFIGS.AV1),
    probe(CODEC_CONFIGS.VP9),
  ]);
  result.h264 = h264;
  result.h265 = h265;
  result.av1 = av1;
  result.vp9 = vp9;
  return result;
}

export interface MediaDecoderStats {
  codec: string;
  width: number;
  height: number;
  decodedFrames: number;
}

/**
 * Hardware-accelerated WebCodecs video decoder (H.264 / H.265 / AV1 / VP9) + Canvas renderer.
 * Always draws into (0, 0, canvas.width, canvas.height) to prevent H.265 codedWidth cropping.
 */
export class WebCodecsRenderer {
  private decoder: VideoDecoder | null = null;
  private currentCodec: VideoCodecKind | null = null;
  private waitingForKey = true;
  private width = 0;
  private height = 0;
  private decodedFrames = 0;
  private ctx: CanvasRenderingContext2D | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly onFrameSize?: (width: number, height: number) => void,
  ) {
    this.ctx = canvas.getContext('2d', { alpha: false });
  }

  static isSupported(): boolean {
    return typeof window !== 'undefined' && 'VideoDecoder' in window;
  }

  feed(codec: VideoCodecKind, data: Uint8Array, isKey: boolean, timestampUs: number): void {
    if (!WebCodecsRenderer.isSupported() || data.length === 0) return;

    if (this.currentCodec !== codec || !this.decoder || this.decoder.state === 'closed') {
      this.initDecoder(codec);
    }
    if (!this.decoder || this.decoder.state !== 'configured') return;

    if (this.waitingForKey) {
      if (!isKey) return;
      this.waitingForKey = false;
    }

    try {
      const chunk = new EncodedVideoChunk({
        type: isKey ? 'key' : 'delta',
        timestamp: timestampUs,
        data,
      });
      this.decoder.decode(chunk);
    } catch {
      this.waitingForKey = true;
    }
  }

  private initDecoder(codec: VideoCodecKind): void {
    this.close();
    this.currentCodec = codec;
    this.waitingForKey = true;

    const decoder = new VideoDecoder({
      output: (frame: VideoFrame) => {
        try {
          const w = frame.displayWidth || frame.codedWidth;
          const h = frame.displayHeight || frame.codedHeight;
          if (w > 0 && h > 0) {
            if (this.canvas.width !== w || this.canvas.height !== h) {
              this.canvas.width = w;
              this.canvas.height = h;
              this.width = w;
              this.height = h;
              this.onFrameSize?.(w, h);
            }
          }
          if (this.ctx && this.canvas.width > 0 && this.canvas.height > 0) {
            this.ctx.drawImage(frame, 0, 0, this.canvas.width, this.canvas.height);
          }
          this.decodedFrames += 1;
        } finally {
          frame.close();
        }
      },
      error: () => {
        this.waitingForKey = true;
      },
    });

    decoder.configure({
      codec: CODEC_CONFIGS[codec],
      optimizeForLatency: true,
      hardwareAcceleration: 'prefer-hardware',
    });
    this.decoder = decoder;
  }

  getStats(): MediaDecoderStats {
    return {
      codec: this.currentCodec || '-',
      width: this.width,
      height: this.height,
      decodedFrames: this.decodedFrames,
    };
  }

  resetDecodedCount(): number {
    const n = this.decodedFrames;
    this.decodedFrames = 0;
    return n;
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
