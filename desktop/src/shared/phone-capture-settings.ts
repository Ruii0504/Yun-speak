import type { PhoneCapturePreset } from "./types";

/** Read-only compatibility for schema v1 recordings. Never merge into live settings. */
export function historicalPhonePreset(value: unknown): PhoneCapturePreset | undefined {
  return value === "legacy" || value === "effects-off" || value === "optimized" ? value : undefined;
}

export function validFixedGainDb(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 30;
}
