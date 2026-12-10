import type { PhoneCaptureSettings } from "./types";

export const DEFAULT_PHONE_CAPTURE: Readonly<PhoneCaptureSettings> = Object.freeze({
  echoCancellation: false, noiseSuppression: false, autoGainControl: false,
  comparisonPreset: "optimized", processing: "highpass-fixed", fixedGainDb: 0,
});

export function parsePhoneCaptureSettings(value: unknown): { patch: Partial<PhoneCaptureSettings>; ignored: number } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { patch: {}, ignored: 1 };
  const patch: Partial<PhoneCaptureSettings> = {};
  let ignored = 0;
  for (const [key, field] of Object.entries(value)) {
    if ((key === "echoCancellation" || key === "noiseSuppression" || key === "autoGainControl") && typeof field === "boolean") patch[key] = field;
    else if (key === "comparisonPreset" && (field === "legacy" || field === "effects-off" || field === "optimized")) patch[key] = field;
    else if (key === "processing" && (field === "raw" || field === "highpass" || field === "highpass-fixed" || field === "highpass-gain")) patch[key] = field;
    else if (key === "fixedGainDb" && typeof field === "number" && Number.isFinite(field) && field >= 0 && field <= 30) patch[key] = field;
    else ignored++;
  }
  return { patch, ignored };
}
