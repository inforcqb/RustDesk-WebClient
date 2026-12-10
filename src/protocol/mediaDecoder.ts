export type VideoCodecKind = 'H264' | 'H265' | 'AV1' | 'VP9';

const CODEC_CONFIGS: Record<VideoCodecKind, string> = {
  H264: 'avc1.42E028',
  H265: 'hvc1.1.6.L120.90',
  AV1: 'av01.0.04M.08',
  VP9: 'vp09.00.10.08',
};

export interface MediaDecoderStats {
  codec: string;
  width: number;
  height: number;
  decodedFrames: number;
}

/**
 * Hardware-accelerated WebCodecs video decoder (H.264 / H.265 / AV1 / VP9) + Canvas renderer.
 */
export class WebCodecsRenderer {
  private decoder: VideoDecoder | null = null;
  private currentCodec: VideoCodecKind | null = null;
  private waitingForKey = true;
  private width = 0;
  private height = 0;
  private decodedFrames = 0;
  private ctx: CanvasRenderingContext2D | null = null;

  constructor(private readonly canvas: HTMLCanvasElement) {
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
          if (frame.displayWidth && frame.displayHeight) {
            if (this.canvas.width !== frame.displayWidth || this.canvas.height !== frame.displayHeight) {
              this.canvas.width = frame.displayWidth;
              this.canvas.height = frame.displayHeight;
            }
            this.width = frame.displayWidth;
            this.height = frame.displayHeight;
          }
          if (this.ctx) {
            this.ctx.drawImage(frame, 0, 0);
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
