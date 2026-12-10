import { strict as assert } from "node:assert";
import { EventEmitter } from "node:events";
import { gzipSync, gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DoubaoSession } from "./doubao";

// Primary protocol reference (flags, sequence, payload size, gzip and auth):
// https://docs.volcengine.com/docs/doubao-voice/large-model-streaming-automatic-speech-recognition-api-1?lang=zh
// This peer owns its counter and parses actual startSeedAsr output. It imports
// neither production framing helpers nor anything from seed-asr.test.ts.
const FINAL_TEXT = "offline wire regression passed";
const SAMPLES_PER_PACKET = 3200; // 200 ms of mono PCM16 at 16 kHz.
const MISMATCH = "autoAssignedSequence (2) mismatch sequence in request (1)";

type ClientMessage = {
  kind: number;
  flags: number;
  sequence: number | undefined;
  ordinal: number;
  payload: Buffer;
};

class StrictSeedAsrPeer {
  phase: "configuration" | "audio" | "ended" | "failed" = "configuration";
  received = 0;
  messages: ClientMessage[] = [];
  audio: Buffer[] = [];
  failure?: Error;

  accept(bytes: Buffer): void {
    try {
      assert(this.phase !== "ended" && this.phase !== "failed", "message after terminal state");
      // Count EVERY WebSocket message, including an implicitly numbered config.
      // Deriving this from the client's sequence would conceal the original bug.
      const ordinal = ++this.received;
      assert(bytes.length >= 8, "truncated client header/length");
      assert.equal(bytes[0], 0x11, "expected V1 four-byte header");
      assert.equal(bytes[3], 0, "reserved header byte must be zero");
      const kind = bytes[1]! >>> 4;
      const flags = bytes[1]! & 0x0f;
      assert(kind === 1 || kind === 2, "unexpected client message type");
      assert(flags >= 0 && flags <= 3, "unsupported sequence flags");
      assert.equal(bytes[2]! >>> 4, kind === 1 ? 1 : 0, "JSON config / raw audio serialization");
      assert.equal(bytes[2]! & 0x0f, 1, "expected gzip payload");

      const hasSequence = (flags & 1) !== 0;
      const final = (flags & 2) !== 0;
      const sizeAt = hasSequence ? 8 : 4;
      assert(bytes.length >= sizeAt + 4, "truncated sequence/length");
      const sequence = hasSequence ? bytes.readInt32BE(4) : undefined;
      if (sequence !== undefined) {
        assert(sequence !== 0 && (sequence < 0) === final, "sequence sign disagrees with final flag");
        if (Math.abs(sequence) !== ordinal) {
          throw new Error(`autoAssignedSequence (${ordinal}) mismatch sequence in request (${Math.abs(sequence)})`);
        }
      }
      assert.equal(bytes.readUInt32BE(sizeAt), bytes.length - sizeAt - 4, "payload length mismatch");
      const payload = gunzipSync(bytes.subarray(sizeAt + 4), { maxOutputLength: 1024 * 1024 });

      if (this.phase === "configuration") {
        assert.equal(kind, 1, "first message must configure recognition");
        assert(!final, "configuration cannot finish audio");
        // A sequence-less config is legal on the wire, but still consumes #1.
        // Keep accepting it here so the historic next-audio #1 fails at #2,
        // reproducing the service error instead of masking it with a new error.
        const config = JSON.parse(payload.toString("utf8"));
        assert.deepEqual(config.audio, { format: "pcm", codec: "raw", rate: 16000, bits: 16, channel: 1 });
        assert.equal(config.request.model_name, "bigmodel");
        this.phase = "audio";
      } else {
        assert.equal(kind, 2, "configuration may only appear once");
        assert.equal(payload.length % 2, 0, "PCM16 cannot contain half a sample");
        assert(final || payload.length > 0, "non-final audio must contain samples");
        this.audio.push(payload);
        if (final) this.phase = "ended";
      }
      this.messages.push({ kind, flags, sequence, ordinal, payload });
    } catch (error) {
      this.phase = "failed";
      this.failure = error instanceof Error ? error : new Error(String(error));
      throw this.failure;
    }
  }
}

interface WireSocket extends EventEmitter {
  readyState: number;
  bufferedAmount: number;
  url: string;
  options: { headers: Record<string, string> };
  peer: StrictSeedAsrPeer;
  sent: Buffer[];
  open(): void;
}

const wire = vi.hoisted(() => ({
  sockets: [] as WireSocket[],
  createPeer: undefined as undefined | (() => StrictSeedAsrPeer),
  legacyWriter: false,
}));

vi.mock("ws", async () => {
  const { EventEmitter } = await import("node:events");
  class OfflineWebSocket extends EventEmitter {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 0;
    bufferedAmount = 0;
    peer = wire.createPeer!();
    sent: Buffer[] = [];

    constructor(public url: string, public options: WireSocket["options"]) {
      super();
      wire.sockets.push(this);
    }
    open(): void { this.readyState = 1; this.emit("open"); }
    terminate(): void { this.readyState = 3; this.emit("close", 1006); }
    send(bytes: Buffer, options: { binary: boolean }, callback: (error?: Error) => void): void {
      assert.equal(options.binary, true, "client must send a binary WebSocket message");
      // Deliberately emulate the historic writer for the negative control only.
      // This also works if the production implementation is still unfixed.
      let outbound = Buffer.from(bytes);
      if (wire.legacyWriter && (outbound[1]! & 1)) {
        if ((outbound[1]! >>> 4) === 1) {
          outbound = Buffer.concat([Buffer.from([0x11, 0x10, 0x11, 0]), outbound.subarray(8)]);
        } else {
          const sequence = outbound.readInt32BE(4);
          if (Math.abs(sequence) >= 2) outbound.writeInt32BE(sequence - Math.sign(sequence), 4);
        }
      }
      this.sent.push(outbound);
      queueMicrotask(() => {
        if (this.readyState !== 1) return;
        let reply: Buffer;
        try {
          this.peer.accept(outbound);
          // Server response fixtures are written here, never with the client encoder.
          const final = this.peer.phase === "ended";
          const payload = gzipSync(Buffer.from(JSON.stringify(final
            ? { result: { text: FINAL_TEXT } }
            : { code: 20000000 })));
          const fields = Buffer.alloc(8);
          fields.writeInt32BE(final ? -this.peer.received : this.peer.received, 0);
          fields.writeUInt32BE(payload.length, 4);
          reply = Buffer.concat([Buffer.from([0x11, final ? 0x93 : 0x91, 0x11, 0]), fields, payload]);
        } catch (error) {
          const payload = Buffer.from((error as Error).message);
          const fields = Buffer.alloc(8);
          fields.writeUInt32BE(45000001, 0); // Synthetic parameter-error response.
          fields.writeUInt32BE(payload.length, 4);
          reply = Buffer.concat([Buffer.from([0x11, 0xf0, 0, 0]), fields, payload]);
        }
        callback();
        if (this.readyState === 1) this.emit("message", reply, true);
      });
    }
  }
  return { default: OfflineWebSocket };
});

import { startSeedAsr, type SeedAsrOptions } from "./seed-asr";

// All credentials and PCM are synthetic. The ws module is fully mocked: these
// tests cannot contact the real service or submit a recording / billable call.
const authModes = [
  {
    name: "API key",
    options: { apiKey: " wire-test-api-key ", appId: "", accessToken: "", resourceId: "" },
    headers: { "X-Api-Key": "wire-test-api-key", "X-Api-Resource-Id": "volc.seedasr.sauc.duration" },
    absent: ["X-Api-App-Key", "X-Api-Access-Key"],
  },
  {
    name: "APP ID + Access Token",
    options: { apiKey: "", appId: " wire-test-app ", accessToken: " wire-test-token ", resourceId: "volc.seedasr.sauc.concurrent" },
    headers: { "X-Api-App-Key": "wire-test-app", "X-Api-Access-Key": "wire-test-token", "X-Api-Resource-Id": "volc.seedasr.sauc.concurrent" },
    absent: ["X-Api-Key"],
  },
];
const sessions: DoubaoSession[] = [];
function start(options: SeedAsrOptions = authModes[0]!.options) {
  const session = startSeedAsr(options);
  sessions.push(session);
  assert.equal(wire.sockets.length, 1, "expected one offline connection");
  return { session, socket: wire.sockets[0]! };
}
async function flush(): Promise<void> { for (let i = 0; i < 12; i++) await Promise.resolve(); }
function outcome(pending: Promise<string>): Promise<{ text: string } | { error: string }> {
  return pending.then((text) => ({ text }), (error: Error) => ({ error: error.message }));
}
function samples(length: number): Int16Array {
  return Int16Array.from({ length }, (_, index) => (index * 7919 + 32768) % 65536 - 32768);
}
function littleEndianPcm(input: Int16Array): Buffer {
  const bytes = Buffer.alloc(input.length * 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  input.forEach((sample, index) => view.setInt16(index * 2, sample, true));
  return bytes;
}
function expectComplete(socket: WireSocket, expected: Buffer, sequences: number[]): void {
  expect(socket.peer.failure).toBeUndefined();
  expect(socket.peer.phase).toBe("ended");
  expect(socket.sent).toHaveLength(sequences.length);
  expect(socket.peer.received).toBe(sequences.length);
  expect(socket.peer.messages.map((message) => message.ordinal)).toEqual(sequences.map((_, index) => index + 1));
  expect(socket.peer.messages.map((message) => message.sequence)).toEqual(sequences);
  expect(socket.peer.messages.map((message) => message.kind)).toEqual([1, ...sequences.slice(1).map(() => 2)]);
  expect(socket.peer.messages.map((message) => message.flags)).toEqual(sequences.map((seq) => seq < 0 ? 3 : 1));
  expect(Buffer.concat(socket.peer.audio)).toEqual(expected);
  expect(socket.peer.messages.filter((message) => (message.flags & 2) !== 0)).toHaveLength(1);
  expect(socket.readyState).toBe(3);
  expect(vi.getTimerCount()).toBe(0);
}

// Hand-built client fixtures ONLY calibrate the independent server oracle.
// Production integration tests above/below feed its actual WebSocket output.
function fixture(kind: 1 | 2, sequence?: number, payload = kind === 1
  ? Buffer.from(JSON.stringify({ audio: { format: "pcm", codec: "raw", rate: 16000, bits: 16, channel: 1 }, request: { model_name: "bigmodel" } }))
  : Buffer.from([0x34, 0x12])): Buffer {
  const compressed = gzipSync(payload);
  const fields = Buffer.alloc(sequence === undefined ? 4 : 8);
  if (sequence !== undefined) fields.writeInt32BE(sequence, 0);
  fields.writeUInt32BE(compressed.length, fields.length - 4);
  return Buffer.concat([
    Buffer.from([0x11, (kind << 4) | (sequence === undefined ? 0 : sequence < 0 ? 3 : 1), kind === 1 ? 0x11 : 0x01, 0]),
    fields, compressed,
  ]);
}

beforeEach(() => {
  vi.useFakeTimers();
  wire.sockets = [];
  wire.legacyWriter = false;
  wire.createPeer = () => new StrictSeedAsrPeer();
});
afterEach(() => {
  for (const session of sessions.splice(0)) session.cancel();
  vi.useRealTimers();
});

describe("Seed-ASR independent server sequence oracle", () => {
  it("reproduces the exact reported mismatch after an implicit configuration #1", () => {
    const peer = new StrictSeedAsrPeer();
    peer.accept(fixture(1));
    expect(peer.received).toBe(1);
    expect(peer.phase).toBe("audio");
    expect(() => peer.accept(fixture(2, 1))).toThrow(MISMATCH);
    expect(peer.received).toBe(2);
    expect(peer.phase).toBe("failed");
  });

  it("accepts config #1, audio #2 and terminal audio #-3", () => {
    const peer = new StrictSeedAsrPeer();
    peer.accept(fixture(1, 1));
    peer.accept(fixture(2, 2));
    peer.accept(fixture(2, -3));
    expect(peer.phase).toBe("ended");
    expect(peer.received).toBe(3);
    expect(Buffer.concat(peer.audio)).toEqual(Buffer.from([0x34, 0x12, 0x34, 0x12]));
  });

  it.each([
    { name: "audio restarts at 1", prior: [] as number[], next: 1, ordinal: 2 },
    { name: "audio skips 2", prior: [] as number[], next: 3, ordinal: 2 },
    { name: "audio duplicates 2", prior: [2], next: 2, ordinal: 3 },
    { name: "tail reuses preceding audio sequence", prior: [2], next: -2, ordinal: 3 },
    { name: "configuration is not counted in the tail", prior: [] as number[], next: -1, ordinal: 2 },
  ])("rejects $name", ({ prior, next, ordinal }) => {
    const peer = new StrictSeedAsrPeer();
    peer.accept(fixture(1, 1));
    prior.forEach((sequence) => peer.accept(fixture(2, sequence)));
    expect(() => peer.accept(fixture(2, next))).toThrow(
      `autoAssignedSequence (${ordinal}) mismatch sequence in request (${Math.abs(next)})`,
    );
    expect(peer.phase).toBe("failed");
  });

  it.each([
    { name: "negative sequence without terminal flag", mutate: (frame: Buffer) => { frame[1] = 0x21; }, error: "sequence sign" },
    { name: "positive sequence with terminal flag", mutate: (frame: Buffer) => { frame.writeInt32BE(2, 4); }, error: "sequence sign" },
    { name: "incorrect compressed length", mutate: (frame: Buffer) => { frame.writeUInt32BE(1, 8); }, error: "payload length" },
    { name: "JSON serialization on audio", mutate: (frame: Buffer) => { frame[2] = 0x11; }, error: "serialization" },
  ])("rejects $name", ({ mutate, error }) => {
    const peer = new StrictSeedAsrPeer();
    peer.accept(fixture(1, 1));
    const malformed = fixture(2, -2);
    mutate(malformed);
    expect(() => peer.accept(malformed)).toThrow(error);
  });

  it("rejects a second configuration and any message following terminal audio", () => {
    const duplicateConfig = new StrictSeedAsrPeer();
    duplicateConfig.accept(fixture(1, 1));
    expect(() => duplicateConfig.accept(fixture(1, 2))).toThrow("configuration may only appear once");
    const ended = new StrictSeedAsrPeer();
    ended.accept(fixture(1, 1));
    ended.accept(fixture(2, -2));
    expect(() => ended.accept(fixture(2, 3))).toThrow("message after terminal state");
  });
});

describe.each(authModes)("startSeedAsr outbound wire: $name", ({ options, headers, absent }) => {
  it("authenticates and ends short PCM in audio #-2 after explicit config #1", async () => {
    const { session, socket } = start(options);
    expect(socket.url).toBe("wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async");
    expect(socket.options.headers).toMatchObject(headers);
    absent.forEach((header) => expect(socket.options.headers).not.toHaveProperty(header));
    const input = Int16Array.of(99, 0, 1, -1, 32767, -32768, 0x1234, -12345, 99);
    const expected = littleEndianPcm(input.slice(1, -1));
    session.pushPcm(input.subarray(1, -1));
    input.fill(0); // The recorder may reuse its buffer before the socket opens.
    const pending = session.finish();
    expect(session.finish()).toBe(pending);
    const result = outcome(pending);
    expect(socket.sent).toHaveLength(0);
    socket.open();
    await flush();
    expect(await result).toEqual({ text: FINAL_TEXT });
    expectComplete(socket, expected, [1, -2]);
    expect(socket.peer.audio.map((packet) => packet.length)).toEqual([expected.length]);
  });

  it("counts config and every audio packet while preserving all fragmented PCM", async () => {
    const { session, socket } = start(options);
    const input = samples(SAMPLES_PER_PACKET * 3 + 137);
    const expected = littleEndianPcm(input);
    session.pushPcm(input.subarray(0, 23));
    session.pushPcm(input.subarray(23, 3401));
    socket.open();
    await flush();
    session.pushPcm(input.subarray(3401, 7003));
    session.pushPcm(input.subarray(7003));
    input.fill(0);
    const result = outcome(session.finish());
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toEqual({ text: FINAL_TEXT });
    expectComplete(socket, expected, [1, 2, 3, 4, -5]);
    expect(socket.peer.audio.map((packet) => packet.length)).toEqual([6400, 6400, 6400, 274]);
  });

  it("sends an empty tail with the next negative sequence after an exact full packet", async () => {
    const { session, socket } = start(options);
    const input = samples(SAMPLES_PER_PACKET);
    session.pushPcm(input);
    socket.open();
    await flush();
    const result = outcome(session.finish());
    await vi.advanceTimersByTimeAsync(200);
    expect(await result).toEqual({ text: FINAL_TEXT });
    expectComplete(socket, littleEndianPcm(input), [1, 2, -3]);
    expect(socket.peer.audio.map((packet) => packet.length)).toEqual([6400, 0]);
  });
});

it("negative control: the historic writer makes startSeedAsr surface the user's exact service error", async () => {
  wire.legacyWriter = true;
  const { session, socket } = start();
  // Keep this non-final so the rejected first audio is exactly seq +1.
  session.pushPcm(samples(SAMPLES_PER_PACKET));
  socket.open();
  await flush();
  const result = await outcome(session.finish());
  expect(result).toEqual({ error: expect.stringContaining(MISMATCH) });
  expect(socket.peer.failure?.message).toBe(MISMATCH);
  expect(socket.peer.received).toBe(2);
  expect(socket.peer.messages[0]?.sequence).toBeUndefined();
  expect(socket.sent[1]?.readInt32BE(4)).toBe(1);
  expect(socket.readyState).toBe(3);
  expect(vi.getTimerCount()).toBe(0);
});
