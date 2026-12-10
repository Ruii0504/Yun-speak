import { exportToTimestampDirectory } from "./diagnosis-export";
import { performance } from "node:perf_hooks";
import { DIAGNOSIS_PHONE_STAGES, DIAGNOSIS_PROCESSING, type DiagnosisPhoneStage, type DiagnosisProcessing } from "../shared/recognition-diagnostics";
import { recognitionModel } from "../shared/asr-config";
import type { Settings } from "../shared/types";
import type { Dictation } from "./dictation";
import type { RecognitionDiagnostics } from "./recognition-diagnostics";

interface DiagnosisIpcDeps {
  handle: (channel: string, listener: (_event: unknown, ...args: any[]) => unknown) => void;
  diagnostics: RecognitionDiagnostics;
  dictation: Pick<Dictation, "isBusy" | "diagnosisStatus" | "armDiagnosis" | "recognizeDiagnosis">;
  settings: () => Settings;
  microphoneTesting: () => boolean;
  chooseExportDirectory: () => Promise<string | undefined>;
  getExportDirectory?: () => string;
  pickExportDirectory?: () => Promise<string | undefined>;
}

function processing(value: unknown): DiagnosisProcessing {
  if (typeof value !== "string" || !DIAGNOSIS_PROCESSING.includes(value as DiagnosisProcessing)) throw new Error("请选择有效的录音版本。");
  return value as DiagnosisProcessing;
}
function recordId(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(value)) throw new Error("诊断记录编号无效。");
  return value;
}

/** Only the explicit recognize action may send a saved variant to the selected model. */
export function registerDiagnosisIpc(deps: DiagnosisIpcDeps): void {
  const { handle, diagnostics, dictation } = deps;
  let recognizing: string | undefined;
  const idleMic = (): void => {
    if (deps.microphoneTesting()) throw new Error("请先关闭麦克风测试，再使用识别诊断。");
  };
  handle("diagnosis:status", () => dictation.diagnosisStatus());
  handle("diagnosis:arm", (_event, rawPhoneAudio?: unknown) => {
    idleMic();
    if (recognizing) throw new Error("请先完成或取消诊断识别。");
    if (rawPhoneAudio !== undefined && typeof rawPhoneAudio !== "boolean") throw new Error("手机原始音频授权无效。");
    return dictation.armDiagnosis(true, rawPhoneAudio === true);
  });
  handle("diagnosis:disarm", () => dictation.armDiagnosis(false));
  handle("diagnosis:list", () => diagnostics.list());
  handle("diagnosis:get", (_event, id: unknown) => diagnostics.get(recordId(id)));
  handle("diagnosis:audio", async (_event, id: unknown, variant: unknown) => {
    const wav = await diagnostics.readWav(recordId(id), processing(variant));
    return "data:audio/wav;base64," + wav.toString("base64");
  });
  handle("diagnosis:stage-audio", async (_event, value: unknown, input: unknown) => {
    const id = recordId(value);
    const stage = DIAGNOSIS_PHONE_STAGES.find(item => item === input);
    if (!stage) throw new Error("请选择有效的手机音频阶段。");
    const wav = await diagnostics.readPhoneStage(id, stage satisfies DiagnosisPhoneStage);
    return Uint8Array.from(wav).buffer;
  });
  handle("diagnosis:exportDir", () => deps.getExportDirectory?.());
  handle("diagnosis:pickExportDir", () => deps.pickExportDirectory?.());
  handle("diagnosis:export", async (_event, value: unknown) => {
    const id = recordId(value);
    const directory = await deps.chooseExportDirectory();
    if (!directory) return false;
    return exportToTimestampDirectory(directory, dest => diagnostics.exportRecord(id, directory, dest));
  });
  handle("diagnosis:recognize", async (_event, value: unknown, variant: unknown) => {
    const id = recordId(value), mode = variant === "post-quiet" ? variant : processing(variant);
    idleMic();
    if (recognizing || dictation.isBusy() || dictation.diagnosisStatus().armed) throw new Error("请先结束本次录音或识别，或取消等待诊断采集。");
    // Snapshot synchronously before taking the lock; a settings read failure must not strand it.
    const settings = { ...deps.settings() };
    recognizing = id;
    const startedAt = performance.now();
    const elapsedMs = (): number => Math.max(0, performance.now() - startedAt);
    let releaseRecord: (() => Promise<void>) | undefined;
    let recognitionFinished = false;
    try {
      let text: string;
      const sentFrames: Int16Array[] = [];
      let stage4Unreadable = false;
      try {
        // Reserve dictation before the asynchronous read, so no microphone session can start in between.
        text = await dictation.recognizeDiagnosis(async () => {
          releaseRecord = await diagnostics.holdRecord(id);
          if (recognitionFinished) { await releaseRecord(); throw new Error("诊断识别已取消。"); }
          const wav = mode === "post-quiet" ? await diagnostics.readPhoneStage(id, "stage4").catch(() => {
            stage4Unreadable = true;
            throw new Error("无法读取手机阶段 4 音频。");
          }) : await diagnostics.readWav(id, mode);
          const pcm = new Int16Array((wav.length - 44) / 2);
          for (let i = 0; i < pcm.length; i++) pcm[i] = wav.readInt16LE(44 + i * 2);
          return [pcm];
        }, settings, frame => { sentFrames.push(frame); });
        if (!/[\p{L}\p{N}]/u.test(text)) throw new Error("模型未返回有效文字。");
      } catch {
        if (stage4Unreadable) throw new Error("无法读取手机阶段 4 音频，请重新采集手机诊断。");
        // Provider error bodies can contain credentials/URLs. Persist only a safe product message.
        const elapsed = elapsedMs();
        if (sentFrames.length) await diagnostics.savePhoneAsrInput(id, sentFrames, mode);
        return await diagnostics.updateTranscript(id, mode, { error: "识别未完成，请检查模型配置和网络后重试；取消的识别不会输出文字。", elapsedMs: elapsed, provider: settings.asrProvider, model: recognitionModel(settings) });
      }
      const elapsed = elapsedMs();
      if (sentFrames.length) await diagnostics.savePhoneAsrInput(id, sentFrames, mode);
      return await diagnostics.updateTranscript(id, mode, { text, elapsedMs: elapsed, provider: settings.asrProvider, model: recognitionModel(settings) });
    } finally {
      recognitionFinished = true;
      try { await releaseRecord?.(); } finally { recognizing = undefined; }
    }
  });
  handle("diagnosis:expected", (_event, value: unknown, text: unknown) => {
    const id = recordId(value);
    if (recognizing === id) throw new Error("这段录音正在识别，请完成后再保存正确文字。");
    if (typeof text !== "string") throw new Error("正确文字必须是文本。");
    return diagnostics.updateExpectedText(id, text);
  });
  handle("diagnosis:delete", (_event, value: unknown) => {
    const id = recordId(value);
    if (recognizing === id) throw new Error("这段录音正在识别，请完成或取消后再删除。");
    return diagnostics.remove(id);
  });
}
