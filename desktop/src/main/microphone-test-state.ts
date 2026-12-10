export type MicrophoneTestPhase = "idle" | "starting" | "testing" | "stopping";

interface MicrophoneTestDriver {
  /** Includes dictation, recognition and an armed diagnosis capture. */
  unavailable: () => boolean;
  start: (signal: AbortSignal) => Promise<void>;
  stop: () => Promise<void>;
  /** Synchronously destroy the recorder if stopping cannot be confirmed. */
  reset: () => void;
}

interface TestSession {
  phase: Exclude<MicrophoneTestPhase, "idle">;
  abort: AbortController;
  stopping?: Promise<void>;
}

/** Owns the recorder before the first await and until stop or destruction is confirmed. */
export class MicrophoneTestState {
  private session: TestSession | undefined;
  private recordingEntries = 0;

  constructor(private readonly driver: MicrophoneTestDriver) {}

  get phase(): MicrophoneTestPhase { return this.session?.phase ?? "idle"; }
  isTesting(): boolean { return this.session !== undefined; }
  isOccupied(): boolean { return this.isTesting() || this.recordingEntries > 0; }

  start(): Promise<void> {
    if (this.isOccupied()) return Promise.reject(new Error("麦克风测试或录音正在启动、运行或停止，请稍后重试。"));
    if (this.driver.unavailable()) return Promise.reject(new Error("请先结束本次口述或取消等待诊断采集，再测试麦克风。"));
    const session: TestSession = { phase: "starting", abort: new AbortController() };
    this.session = session;
    return this.startSession(session);
  }

  private async startSession(session: TestSession): Promise<void> {
    try {
      await this.driver.start(session.abort.signal);
      // A late ready belongs only to this session, even if another test has since started.
      if (this.session !== session || session.abort.signal.aborted) throw new Error("麦克风测试已取消。");
      session.phase = "testing";
    } catch (error) {
      await this.stopSession(session);
      throw error;
    }
  }

  stop(): Promise<void> {
    return this.session ? this.stopSession(this.session) : Promise.resolve();
  }

  private stopSession(session: TestSession): Promise<void> {
    if (this.session !== session) return Promise.resolve();
    if (session.stopping) return session.stopping;
    session.phase = "stopping";
    session.stopping = Promise.resolve().then(async () => {
      let inactive = false;
      try {
        try { await this.driver.stop(); }
        catch (error) {
          this.driver.reset();
          inactive = true;
          throw error;
        }
        inactive = true;
      } finally {
        // A failed reset retains the lock; a subsequent stop can retry safely.
        if (inactive && this.session === session) this.session = undefined;
        session.stopping = undefined;
      }
    });
    // Abort the pending ready listener immediately. It may never fire after recorder:stop.
    session.abort.abort(new Error("麦克风测试已取消。"));
    return session.stopping;
  }

  /** Also reserves asynchronous entry work, such as copying a rewrite selection. */
  async runRecording<T>(action: () => T | Promise<T>): Promise<T> {
    if (this.isTesting()) throw new Error("请先关闭麦克风测试，再开始录音或识别。");
    this.recordingEntries++;
    try { return await action(); }
    finally { this.recordingEntries--; }
  }
}
