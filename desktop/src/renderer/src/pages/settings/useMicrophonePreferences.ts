import { useTranslation } from "../../TranslationContext";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type MicDevice } from "../../api";
import type { PrototypeAudioState } from "./prototypeTypes";

type AudioChange = (value: PrototypeAudioState) => void | Promise<void>;
type Phase = "idle" | "saving" | "starting" | "testing" | "stopping" | "stopError";
type DeviceStatus = "loading" | "ready" | "error";
interface TestSession {
  deviceId: string;
  cancelled: boolean;
  requested: boolean;
  stopping?: Promise<void>;
}

// Keep an old page's pending stop ahead of a new page's start.
let microphoneQueue: Promise<void> = Promise.resolve();
function queueMicrophone(action: () => Promise<void>): Promise<void> {
  const result = microphoneQueue.catch(() => undefined).then(action);
  microphoneQueue = result;
  return result;
}

function microphoneError(t: ReturnType<typeof useTranslation>, error: unknown, fallback: string): string {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? "");
  if (/@micDenied|NotAllowedError|PermissionDenied|permission[\s_-]*denied|permission dismissed|SecurityError|权限|拒绝访问/i.test(detail)) {
    return t("ui.micDenied");
  }
  if (/@micNotFound|NotFoundError|DevicesNotFound|OverconstrainedError|ConstraintNotSatisfied|device.*not.*found|设备.*(断开|不存在|不可用)/i.test(detail)) {
    return t("ui.micRemoved");
  }
  if (/@micBusy|@micInUse|NotReadableError|TrackStartError|could not start audio|device.*(busy|in use)|占用/i.test(detail)) {
    return t("ui.micBusy");
  }
  if (/recording|dictation|口述|正在.*(录音|语音输入)/i.test(detail)) {
    return t("ui.micInUse");
  }
  if (/@micUnavailable|recorder.*(unavailable|not.*ready)|录音(服务|窗口|设备).*(未就绪|不可用)/i.test(detail)) {
    return t("ui.micNotReady");
  }
  if (/timeout|timed out|超时/i.test(detail)) {
    return t("ui.micTimeout");
  }
  return fallback;
}

export function useMicrophonePreferences(value: PrototypeAudioState, onChange: AudioChange) {
  const t = useTranslation();
  const [devices, setDevices] = useState<MicDevice[]>([]);
  const [deviceStatus, setDeviceStatus] = useState<DeviceStatus>("loading");
  const [deviceError, setDeviceError] = useState("");
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [level, setLevel] = useState<number | null>(null);
  const [isDictating, setIsDictating] = useState(false);
  const dictationBusy = useRef(false);
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  const mounted = useRef(false);
  const operation = useRef(0);
  const busy = useRef(false);
  const listRequest = useRef(0);
  const session = useRef<TestSession | null>(null);
  const levelTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const clearLevel = useCallback(() => {
    clearTimeout(levelTimer.current);
    levelTimer.current = undefined;
    if (mounted.current) setLevel(null);
  }, []);

  const stopSession = useCallback((current: TestSession | null): Promise<void> => {
    if (!current) return Promise.resolve();
    current.cancelled = true;
    clearLevel();
    if (!current.requested) {
      if (session.current === current) session.current = null;
      return Promise.resolve();
    }
    if (!current.stopping) {
      current.stopping = queueMicrophone(async () => {
        if (current.requested && !dictationBusy.current) await api.micTest(false);
      }).then(() => {
        current.requested = false;
        if (session.current === current) session.current = null;
      }).catch((failure: unknown) => {
        current.stopping = undefined;
        throw failure;
      });
    }
    return current.stopping;
  }, [clearLevel]);

  const loadDevices = useCallback(async () => {
    const request = ++listRequest.current;
    if (mounted.current) {
      setDeviceStatus("loading");
      setDeviceError("");
    }
    try {
      const list = await api.micList();
      const unique = Array.from(new Map(list.filter(device => device.deviceId).map(device => [device.deviceId, device])).values());
      if (mounted.current && request === listRequest.current) {
        setDevices(unique);
        setDeviceStatus("ready");
      }
      return unique;
    } catch (failure) {
      if (mounted.current && request === listRequest.current) {
        setDeviceStatus("error");
        setDeviceError(microphoneError(t, failure, t("ui.micListError")));
      }
      throw failure;
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    const unsubscribe = api.onLevel(sample => {
      const current = session.current;
      if (!mounted.current || !current?.requested || current.cancelled || !Number.isFinite(sample)) return;
      setLevel(Math.max(0, Math.min(1, sample)));
      clearTimeout(levelTimer.current);
      levelTimer.current = setTimeout(() => {
        if (mounted.current && session.current === current && !current.cancelled) setLevel(null);
      }, 1500);
    });
    const unsubscribeStatus = api.onStatus(({ state }) => {
      const occupied = state !== "idle" && state !== "error";
      dictationBusy.current = occupied;
      setIsDictating(occupied);
      const current = session.current;
      if (!occupied || !current) return;
      // Dictation now owns the recorder. Never send a stop for the former test.
      current.cancelled = true;
      current.requested = false;
      session.current = null;
      ++operation.current;
      busy.current = false;
      clearLevel();
      setError("");
      setPhase("idle");
    });
    void loadDevices().catch(() => undefined);
    return () => {
      mounted.current = false;
      ++operation.current;
      ++listRequest.current;
      unsubscribe();
      unsubscribeStatus();
      clearLevel();
      void stopSession(session.current).catch(() => undefined);
    };
  }, [clearLevel, loadDevices, stopSession]);

  // A settings update from outside this control must also release the old device.
  useEffect(() => {
    const current = session.current;
    if (!current || current.deviceId === value.deviceId) return;
    const task = ++operation.current;
    busy.current = true;
    setPhase("stopping");
    void stopSession(current).then(() => {
      if (mounted.current && task === operation.current) setPhase("idle");
    }).catch((failure: unknown) => {
      if (mounted.current && task === operation.current) {
        setError(microphoneError(t, failure, t("ui.stopError")));
        setPhase("stopError");
      }
    }).finally(() => {
      if (task === operation.current) busy.current = false;
    });
  }, [value.deviceId, stopSession]);

  async function selectDevice(deviceId: string) {
    if (busy.current || deviceId === latest.current.value.deviceId) return;
    const task = ++operation.current;
    busy.current = true;
    setPhase("saving");
    setError("");
    try {
      await stopSession(session.current);
      if (!mounted.current || task !== operation.current) return;
      await latest.current.onChange({ ...latest.current.value, deviceId });
      if (mounted.current && task === operation.current) setPhase("idle");
    } catch (failure) {
      if (mounted.current && task === operation.current) {
        setError(microphoneError(t, failure, session.current?.requested ? t("ui.stopError") : t("ui.micSaveError")));
        setPhase(session.current?.requested ? "stopError" : "idle");
      }
    } finally {
      if (task === operation.current) busy.current = false;
    }
  }

  const toggleTest = useCallback(async () => {
    if (busy.current || dictationBusy.current) return;
    const task = ++operation.current;
    busy.current = true;
    setError("");
    clearLevel();
    const previous = session.current;
    let failureMessage = t("ui.startError");
    setPhase(previous?.requested ? "stopping" : "starting");
    try {
      if (previous?.requested) {
        await stopSession(previous);
        if (mounted.current && task === operation.current) setPhase("idle");
        return;
      }
      const current: TestSession = { deviceId: latest.current.value.deviceId, cancelled: false, requested: false };
      session.current = current;
      const list = await loadDevices();
      if (!mounted.current || task !== operation.current || current.cancelled) return;
      if (current.deviceId && !list.some(device => device.deviceId === current.deviceId)) {
        throw new Error(t("ui.micDetached"));
      }
      failureMessage = t("ui.notStarted");
      await latest.current.onChange({ ...latest.current.value, deviceId: current.deviceId });
      failureMessage = t("ui.startError");
      if (!mounted.current || task !== operation.current || current.cancelled) return;
      await queueMicrophone(async () => {
        if (!mounted.current || current.cancelled || task !== operation.current) return;
        current.requested = true;
        try {
          await api.micTest(true);
        } catch (failure) {
          // A rejected start is guaranteed inactive by the main process.
          current.requested = false;
          throw failure;
        }
      });
      if (mounted.current && task === operation.current && !current.cancelled) setPhase("testing");
    } catch (failure) {
      if (!mounted.current || task !== operation.current) return;
      if (previous?.requested) {
        setError(microphoneError(t, failure, t("ui.stopError")));
        setPhase("stopError");
        return;
      }
      let cleanupFailed = false;
      try {
        await stopSession(session.current);
      } catch {
        cleanupFailed = true;
      }
      if (mounted.current && task === operation.current) {
        const message = microphoneError(t, failure, failureMessage);
        setError(cleanupFailed ? `${message} ${t("ui.stopError")}` : message);
        setPhase(cleanupFailed ? "stopError" : "idle");
      }
    } finally {
      if (task === operation.current) busy.current = false;
    }
  }, [clearLevel, loadDevices, stopSession]);

  useEffect(() => {
    if (phase !== "testing") return;
    const current = session.current;
    const timer = setTimeout(() => {
      if (current && session.current === current && !current.cancelled && !dictationBusy.current) void toggleTest();
    }, 15_000);
    return () => clearTimeout(timer);
  }, [phase, toggleTest]);

  async function refreshDevices() {
    if (busy.current || session.current?.requested) return;
    busy.current = true;
    setError("");
    try {
      await loadDevices();
    } catch {
      // loadDevices exposes the actionable error next to the control.
    } finally {
      busy.current = false;
    }
  }

  return { devices, deviceStatus, deviceError, error, phase, level, isDictating, selectDevice, toggleTest, refreshDevices };
}
