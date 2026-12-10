import { describe, expect, it, vi } from "vitest";
import { DiagnosisPlayback } from "./diagnosisPlayback";
import { SettingsSaveGuard } from "./settingsSaveGuard";
import { redactRecognitionError } from "./recognitionConfig";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const wav = "data:audio/wav;base64,AAAA";

describe("diagnosis playback lifetime", () => {
  it("releases each media source and ignores a late disk read even after returning to the page", async () => {
    const playback = new DiagnosisPlayback();
    const disk = deferred<string>();
    const players = Array.from({ length: 3 }, () => ({ pause: vi.fn(), removeAttribute: vi.fn(), load: vi.fn() }));
    const read = playback.read(() => disk.promise, () => true);
    playback.release(players);
    disk.resolve(wav);
    expect(await read).toBeUndefined();
    for (const player of players) {
      expect(player.pause).toHaveBeenCalledOnce();
      expect(player.removeAttribute).toHaveBeenCalledExactlyOnceWith("src");
      expect(player.load).toHaveBeenCalledOnce();
      expect(player.pause.mock.invocationCallOrder[0]!).toBeLessThan(player.removeAttribute.mock.invocationCallOrder[0]!);
      expect(player.removeAttribute.mock.invocationCallOrder[0]!).toBeLessThan(player.load.mock.invocationCallOrder[0]!);
    }
    expect(await playback.read(async () => wav, () => true)).toBe(wav);
  });

  it("does not start a read while hidden or recording and discards a result if recording starts", async () => {
    const playback = new DiagnosisPlayback();
    const load = vi.fn(async () => wav);
    expect(await playback.read(load, () => false)).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
    const disk = deferred<string>();
    let available = true;
    const read = playback.read(() => disk.promise, () => available);
    available = false;
    disk.resolve(wav);
    expect(await read).toBeUndefined();
  });

  it("ignores a stale read failure but surfaces an active read failure and allows retry", async () => {
    const playback = new DiagnosisPlayback();
    const disk = deferred<string>();
    const read = playback.read(() => disk.promise, () => true);
    playback.release();
    disk.reject(new Error("stale local read"));
    await expect(read).resolves.toBeUndefined();
    await expect(playback.read(async () => { throw new Error("local disk unavailable"); }, () => true)).rejects.toThrow("local disk unavailable");
    expect(await playback.read(async () => wav, () => true)).toBe(wav);
  });

  it("rejects non-WAV or network sources without including their contents in the UI error", async () => {
    const playback = new DiagnosisPlayback();
    await expect(playback.read(async () => "https://example.invalid/private-value", () => true)).rejects.toThrow("未收到有效的本地 WAV 音频");
  });
});

describe("settings persistence across page changes", () => {
  it("keeps the committed value unchanged and rejects tests or a second save until disk persistence completes", async () => {
    const guard = new SettingsSaveGuard();
    const disk = deferred<string>();
    let committed = "saved-provider";
    const saving = guard.run(async () => { committed = await disk.promise; });
    expect(committed).toBe("saved-provider");
    expect(() => guard.assertIdle()).toThrow("设置正在保存");
    const secondSave = vi.fn(async () => undefined);
    await expect(guard.run(secondSave)).rejects.toThrow("设置正在保存");
    expect(secondSave).not.toHaveBeenCalled();
    disk.resolve("seed-asr");
    await saving;
    expect(committed).toBe("seed-asr");
    expect(() => guard.assertIdle()).not.toThrow();
  });

  it("keeps the saved value and releases the lock after a failed save so retry is possible", async () => {
    const guard = new SettingsSaveGuard();
    const disk = deferred<string>();
    let committed = "saved-key";
    const saving = guard.run(async () => { committed = await disk.promise; });
    disk.reject(new Error("disk unavailable"));
    await expect(saving).rejects.toThrow("disk unavailable");
    expect(committed).toBe("saved-key");
    expect(() => guard.assertIdle()).not.toThrow();
    await guard.run(async () => { committed = "retry-key"; });
    expect(committed).toBe("retry-key");
  });
});

describe("credential-safe frontend errors", () => {
  it("masks old and draft credentials together, including overlapping values, without leaving a suffix", () => {
    const safe = redactRecognitionError("abc abcdef old-token new-token app-id", { seedAsrApiKey: "abc", seedAsrAccessToken: "old-token", seedAsrAppId: "app-id" }, { asrApiKey: "abcdef", seedAsrAccessToken: "new-token" });
    expect(safe).toBe("[已隐藏] [已隐藏] [已隐藏] [已隐藏] [已隐藏]");
  });

  it("masks literal, URL-encoded and JSON-escaped values containing regex or JSON punctuation", () => {
    const secret = 'key[.*+$]"\\\nvalue';
    const forms = [secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)];
    const message = forms.join(" | ");
    expect(redactRecognitionError(message, { seedAsrApiKey: secret })).toBe("[已隐藏] | [已隐藏] | [已隐藏]");
  });

  it("does not break error handling for an incomplete Unicode credential and truncates only after masking", () => {
    const secret = "prefix\ud800";
    expect(redactRecognitionError(secret + " " + JSON.stringify(secret).slice(1, -1), { seedAsrAccessToken: secret })).toBe("[已隐藏] [已隐藏]");
    const safe = redactRecognitionError("a".repeat(590) + "long-secret-value-0123456789", { seedAsrApiKey: "long-secret-value-0123456789" });
    expect(safe).toHaveLength(595);
    expect(safe.endsWith("[已隐藏]")).toBe(true);
  });
});


