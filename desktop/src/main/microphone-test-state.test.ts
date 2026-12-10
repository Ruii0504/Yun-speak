import { describe, expect, it, vi } from "vitest";
import { MicrophoneTestState } from "./microphone-test-state";
import { registerDiagnosisIpc } from "./diagnosis-ipc";
import { createRecognitionDiagnostics } from "./recognition-diagnostics";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function setup(respectAbort = true) {
  const ready = deferred<void>();
  const stopped = deferred<void>();
  const unavailable = vi.fn(() => false);
  const start = vi.fn((signal: AbortSignal) => {
    if (!respectAbort) return ready.promise;
    return new Promise<void>((resolve, reject) => {
      const abort = () => { signal.removeEventListener("abort", abort); reject(signal.reason); };
      signal.addEventListener("abort", abort, { once: true });
      void ready.promise.then(() => { signal.removeEventListener("abort", abort); resolve(); }, error => {
        signal.removeEventListener("abort", abort); reject(error);
      });
    });
  });
  const stop = vi.fn(() => stopped.promise);
  const reset = vi.fn(() => undefined);
  const state = new MicrophoneTestState({ unavailable, start, stop, reset });
  return { state, ready, stopped, unavailable, start, stop, reset };
}

function diagnosis(state: MicrophoneTestState) {
  type Deps = Parameters<typeof registerDiagnosisIpc>[0];
  type Listener = Parameters<Deps["handle"]>[1];
  const listeners = new Map<string, Listener>();
  // The factory does no I/O. None of its methods may be reached while the test owns the recorder.
  const diagnostics = createRecognitionDiagnostics("unused-microphone-test-diagnostics");
  const read = vi.spyOn(diagnostics, "readWav");
  const hold = vi.spyOn(diagnostics, "holdRecord");
  const arm = vi.fn(() => ({ armed: true }));
  const recognize = vi.fn(async () => "unexpected recognition");
  registerDiagnosisIpc({
    handle: (channel, listener) => { listeners.set(channel, listener); },
    diagnostics,
    dictation: { isBusy: () => false, diagnosisStatus: () => ({ armed: false }), armDiagnosis: arm, recognizeDiagnosis: recognize },
    settings: () => { throw new Error("must not read credentials while microphone testing"); },
    microphoneTesting: () => state.isOccupied(),
    chooseExportDirectory: async () => undefined,
  });
  const call = async (channel: string, ...args: unknown[]) => {
    const listener = listeners.get(channel);
    if (!listener) throw new Error(`Missing handler: ${channel}`);
    return listener(undefined, ...args);
  };
  return { call, arm, recognize, read, hold };
}

describe("MicrophoneTestState: recorder ownership across delayed replies", () => {
  it.each(["starting", "testing", "stopping"] as const)("blocks diagnosis and desktop/phone recording throughout %s", async phase => {
    const f = setup();
    const started = f.state.start();
    expect(f.state.phase).toBe("starting");
    expect(f.state.isOccupied()).toBe(true);
    if (phase !== "starting") { f.ready.resolve(); await started; }
    const stopping = phase === "stopping" ? f.state.stop() : undefined;
    expect(f.state.phase).toBe(phase);

    const ipc = diagnosis(f.state);
    await expect(ipc.call("diagnosis:arm")).rejects.toThrow("麦克风测试");
    await expect(ipc.call("diagnosis:recognize", "selected-record", "raw")).rejects.toThrow("麦克风测试");
    expect(ipc.arm).not.toHaveBeenCalled();
    expect(ipc.recognize).not.toHaveBeenCalled();
    expect(ipc.read).not.toHaveBeenCalled();
    expect(ipc.hold).not.toHaveBeenCalled();
    for (const source of ["desktop", "rewrite", "phone", "history retry"]) {
      const record = vi.fn(() => source);
      await expect(f.state.runRecording(record)).rejects.toThrow("麦克风测试");
      expect(record).not.toHaveBeenCalled();
    }
    await expect(f.state.start()).rejects.toThrow("正在启动、运行或停止");
    expect(f.start).toHaveBeenCalledOnce();

    if (phase === "starting") { f.ready.resolve(); await started; }
    const done = stopping ?? f.state.stop();
    f.stopped.resolve(); await done;
    expect(f.state.phase).toBe("idle");
  });

  it("cancels a start whose ready is suppressed by recorder:stop", async () => {
    const f = setup();
    const rejected = expect(f.state.start()).rejects.toThrow("已取消");
    const stopping = f.state.stop();
    expect(f.state.phase).toBe("stopping");
    expect(f.start.mock.calls[0]?.[0].aborted).toBe(true);
    // No ready reply is ever delivered, just as when preload sees stopWhileStarting.
    f.stopped.resolve();
    await stopping; await rejected;
    expect(f.stop).toHaveBeenCalledOnce();
    expect(f.reset).not.toHaveBeenCalled();
    expect(f.state.isOccupied()).toBe(false);
  });

  it("does not settle a cancelled start until stop confirms inactivity", async () => {
    const f = setup();
    let settled = false;
    const rejected = expect(f.state.start().finally(() => { settled = true; })).rejects.toThrow("已取消");
    const stopping = f.state.stop();
    await vi.waitFor(() => expect(f.stop).toHaveBeenCalledOnce());
    expect(settled).toBe(false);
    expect(f.state.isOccupied()).toBe(true);
    f.ready.resolve(); // Late ready cannot change stopping to testing.
    await Promise.resolve();
    expect(f.state.phase).toBe("stopping");
    f.stopped.resolve(); await stopping; await rejected;
    expect(settled).toBe(true);
  });

  it("never resurrects an old start or stops a newer test after a late ready", async () => {
    const f = setup(false);
    const firstReady = f.ready;
    const first = expect(f.state.start()).rejects.toThrow("已取消");
    const stopping = f.state.stop();
    f.stopped.resolve(); await stopping;
    const secondReady = deferred<void>();
    f.start.mockImplementationOnce(() => secondReady.promise);
    const second = f.state.start();
    expect(f.state.phase).toBe("starting");
    firstReady.resolve(); await first;
    expect(f.state.phase).toBe("starting");
    expect(f.stop).toHaveBeenCalledOnce();
    secondReady.resolve(); await second;
    expect(f.state.phase).toBe("testing");
    await f.state.stop();
    expect(f.stop).toHaveBeenCalledTimes(2);
  });

  it("ignores a stale failed start after a newer test owns the recorder", async () => {
    const f = setup(false);
    const first = expect(f.state.start()).rejects.toThrow("old recorder failure");
    const stopping = f.state.stop();
    f.stopped.resolve(); await stopping;
    f.start.mockResolvedValueOnce(undefined);
    await f.state.start();
    f.ready.reject(new Error("old recorder failure")); await first;
    expect(f.state.phase).toBe("testing");
    expect(f.stop).toHaveBeenCalledOnce();
    await f.state.stop();
  });

  it.each(["ready timeout", "device permission denied", "recorder closed"])("holds ownership through cleanup after %s", async message => {
    const f = setup();
    const rejected = expect(f.state.start()).rejects.toThrow(message);
    f.ready.reject(new Error(message));
    await vi.waitFor(() => expect(f.stop).toHaveBeenCalledOnce());
    expect(f.state.phase).toBe("stopping");
    await expect(f.state.runRecording(() => undefined)).rejects.toThrow("麦克风测试");
    f.stopped.resolve(); await rejected;
    expect(f.state.isOccupied()).toBe(false);
    expect(f.reset).not.toHaveBeenCalled();
  });

  it("destroys the recorder before unlocking when stop cannot be confirmed", async () => {
    const f = setup();
    f.ready.resolve(); await f.state.start();
    f.reset.mockImplementation(() => { expect(f.state.phase).toBe("stopping"); });
    const rejected = expect(f.state.stop()).rejects.toThrow("stop timeout");
    f.stopped.reject(new Error("stop timeout")); await rejected;
    expect(f.reset).toHaveBeenCalledOnce();
    expect(f.state.isOccupied()).toBe(false);
    // A failed-stop cleanup must not poison the next session.
    f.stop.mockResolvedValueOnce(undefined);
    await f.state.start(); await f.state.stop();
    expect(f.state.phase).toBe("idle");
  });

  it("retains ownership and supports retry if even recorder destruction fails", async () => {
    const f = setup();
    f.ready.resolve(); await f.state.start();
    f.reset.mockImplementationOnce(() => { throw new Error("destroy failed"); });
    const rejected = expect(f.state.stop()).rejects.toThrow("destroy failed");
    f.stopped.reject(new Error("stop failed")); await rejected;
    expect(f.state.phase).toBe("stopping");
    await expect(f.state.start()).rejects.toThrow("正在启动、运行或停止");
    f.stop.mockResolvedValueOnce(undefined);
    await f.state.stop();
    expect(f.state.isOccupied()).toBe(false);
  });

  it("deduplicates concurrent cancellation, page cleanup and stop requests", async () => {
    const f = setup();
    const start = expect(f.state.start()).rejects.toThrow("已取消");
    const one = f.state.stop();
    const two = f.state.stop();
    expect(two).toBe(one);
    f.stopped.resolve(); await Promise.all([one, two, start]);
    await f.state.stop(); // A late page cleanup must not stop an unrelated recording.
    expect(f.stop).toHaveBeenCalledOnce();
  });

  it("rejects testing while dictation, recognition or armed capture owns the device", async () => {
    const f = setup();
    f.unavailable.mockReturnValue(true);
    await expect(f.state.start()).rejects.toThrow("结束本次口述或取消等待诊断");
    expect(f.state.isOccupied()).toBe(false);
    expect(f.start).not.toHaveBeenCalled();
    expect(f.stop).not.toHaveBeenCalled();
  });

  it("reserves asynchronous recording entry before dictation can set its own busy flag", async () => {
    const f = setup();
    const selection = deferred<string>();
    const recording = f.state.runRecording(() => selection.promise);
    expect(f.state.isOccupied()).toBe(true);
    await expect(f.state.start()).rejects.toThrow("正在启动、运行或停止");
    const ipc = diagnosis(f.state);
    await expect(ipc.call("diagnosis:arm")).rejects.toThrow("麦克风测试");
    await expect(ipc.call("diagnosis:recognize", "selected-record", "gain")).rejects.toThrow("麦克风测试");
    selection.resolve("recording started");
    await expect(recording).resolves.toBe("recording started");
    expect(f.state.isOccupied()).toBe(false);
    f.ready.resolve(); await f.state.start();
    f.stopped.resolve(); await f.state.stop();
  });

  it("releases a failed recording entry without touching the recorder", async () => {
    const f = setup();
    await expect(f.state.runRecording(() => { throw new Error("copy failed"); })).rejects.toThrow("copy failed");
    expect(f.state.isOccupied()).toBe(false);
    expect(f.stop).not.toHaveBeenCalled();
    f.ready.resolve(); await f.state.start();
    f.stopped.resolve(); await f.state.stop();
  });
});
