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

function microphoneError(error: unknown, fallback: string): string {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? "");
  if (/@micDenied|NotAllowedError|PermissionDenied|permission[\s_-]*denied|permission dismissed|SecurityError|权限|拒绝访问/i.test(detail)) {
    return "无法访问麦克风，请在系统隐私设置中允许此应用使用麦克风后重试。";
  }
  if (/@micNotFound|NotFoundError|DevicesNotFound|OverconstrainedError|ConstraintNotSatisfied|device.*not.*found|设备.*(断开|不存在|不可用)/i.test(detail)) {
    return "所选麦克风不可用，请检查连接并刷新设备列表后重新选择。";
  }
  if (/@micBusy|@micInUse|NotReadableError|TrackStartError|could not start audio|device.*(busy|in use)|占用/i.test(detail)) {
    return "无法启动麦克风，请关闭占用设备的应用后重试。";
  }
  if (/recording|dictation|口述|正在.*(录音|语音输入)/i.test(detail)) {
    return "正在语音输入，请结束录音后再测试麦克风。";
  }
  if (/@micUnavailable|recorder.*(unavailable|not.*ready)|录音(服务|窗口|设备).*(未就绪|不可用)/i.test(detail)) {
    return "录音服务尚未就绪，请稍后重试。";
  }
  if (/timeout|timed out|超时/i.test(detail)) {
    return "麦克风响应超时，请检查设备及权限后重试。";
  }
  return fallback;
}

export function useMicrophonePreferences(value: PrototypeAudioState, onChange: AudioChange) {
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
        setDeviceError(microphoneError(failure, "无法读取麦克风列表，请刷新重试。"));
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
        setError(microphoneError(failure, "停止麦克风测试失败，请重试停止。"));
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
        setError(microphoneError(failure, session.current?.requested ? "停止麦克风测试失败，请重试停止。" : "麦克风设置保存失败，请重新选择。"));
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
    let failureMessage = "麦克风测试未能启动，请检查设备及权限后重试。";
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
        throw new Error("所选设备已断开或不可用，请重新选择麦克风。");
      }
      failureMessage = "麦克风设置保存失败，尚未启动测试，请重试。";
      await latest.current.onChange({ ...latest.current.value, deviceId: current.deviceId });
      failureMessage = "麦克风测试未能启动，请检查设备及权限后重试。";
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
        setError(microphoneError(failure, "停止麦克风测试失败，请重试停止。"));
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
        const message = microphoneError(failure, failureMessage);
        setError(cleanupFailed ? `${message} 停止测试失败，请重试停止。` : message);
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
