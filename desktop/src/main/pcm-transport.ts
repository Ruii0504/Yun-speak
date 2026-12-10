import type { CaptureDiagnostics } from "../shared/types";
type Control = Partial<CaptureDiagnostics> & { kind: "start" | "first"; captureToken: number };
interface Handlers {
  control: (value: Control) => void;
  pcm: (frame: Int16Array, peak: number, token: number, sequence: number) => void;
  drain: (id: number, token: number, samples: number) => void;
  invalid: () => void;
}
/** A connection never silently skips a malformed packet and resumes at an arbitrary byte. */
export class PcmPipeDecoder {
  private pending: Buffer = Buffer.alloc(0);
  private broken = false;
  constructor(private handlers: Handlers) {}
  push(chunk: Buffer): void {
    if (this.broken) return;
    this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    try {
      while (this.pending.length >= 16) {
        const size = this.pending.readUInt32LE(0), token = this.pending.readUInt32LE(8), sequence = this.pending.readUInt32LE(12);
        if (size === 0) {
          const id = this.pending.readUInt32LE(4); this.pending = this.pending.subarray(16);
          this.handlers.drain(id, token, sequence); continue;
        }
        const control = size === 0xffffffff;
        const bytes = control ? this.pending.readUInt32LE(4) : size;
        if (bytes > (control ? 8192 : 1024 * 1024) || (!control && bytes % 2)) throw new Error("Invalid packet");
        if (this.pending.length < 16 + bytes) return;
        const body = this.pending.subarray(16, 16 + bytes), peak = this.pending.readFloatLE(4);
        this.pending = this.pending.subarray(16 + bytes);
        if (control) {
          const value = JSON.parse(body.toString("utf8")) as Control;
          if (!["start", "first"].includes(value.kind) || !Number.isInteger(value.captureToken)) throw new Error("Invalid metadata");
          this.handlers.control(value);
        } else {
          const frame = new Int16Array(bytes / 2);
          for (let i = 0; i < frame.length; i++) frame[i] = body.readInt16LE(i * 2);
          this.handlers.pcm(frame, Number.isFinite(peak) ? peak : 0, token, sequence);
        }
      }
    } catch { this.broken = true; this.pending = Buffer.alloc(0); this.handlers.invalid(); }
  }
  close(): void { if (this.pending.length && !this.broken) this.handlers.invalid(); }
}
