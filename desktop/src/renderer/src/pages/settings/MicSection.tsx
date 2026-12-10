import { useEffect, useRef, useState } from "react";
import { api, type MicDevice } from "../../api";
import type { Translator } from "../../i18n";
import type { Settings } from "../../../../shared/types";
import { Row } from "../../components/Row";
import { RemoteMicPanel } from "../../components/RemoteMicPanel";

function MicSection(props: {
  t: Translator;
  s: Settings;
  update: (patch: Partial<Settings>) => void;
  anchor: string | null;
  clearAnchor: () => void;
}) {
  const { t, s, update } = props;
  // 页内锚点（如 Home 手机麦入口）：滚到手机麦区块并短暂高亮，免得用户在长页里自己找
  const remoteMicRef = useRef<HTMLDivElement | null>(null);
  const [highlight, setHighlight] = useState(false);
  useEffect(() => {
    if (props.anchor !== "remote-mic") return;
    remoteMicRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlight(true);
    // 熄灭后才消费锚点：同步 clearAnchor 会让 effect 立即重跑，cleanup 把熄灭定时器清掉导致 ring 常亮
    const timer = setTimeout(() => {
      setHighlight(false);
      props.clearAnchor();
    }, 1800);
    return () => clearTimeout(timer);
  }, [props.anchor]);
  const [devices, setDevices] = useState<MicDevice[] | null>(null);
  const [testing, setTesting] = useState(false);
  const [level, setLevel] = useState(0);
  const testingRef = useRef(false);

  useEffect(() => {
    void api.micList().then(setDevices);
    const offLevel = api.onLevel((v) => {
      if (testingRef.current) setLevel(v);
    });
    return () => {
      offLevel();
      if (testingRef.current) void api.micTest(false);
    };
  }, []);

  const toggleTest = () => {
    const next = !testing;
    setTesting(next);
    testingRef.current = next;
    if (!next) setLevel(0);
    void api.micTest(next);
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <div className="font-medium">{t("settings.audio")}</div>
      <Row label={t("settings.mic")} hint={t("settings.micHint")}>
        <div className="flex items-center gap-2">
          <select
            className="min-w-0 max-w-[280px] rounded-xl border border-slate-200 px-3 py-1.5 text-sm"
            value={s.micDeviceId}
            onChange={(e) => update({ micDeviceId: e.target.value })}
          >
            <option value="">{t("settings.micDefault")}</option>
            {(devices ?? []).map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label}
              </option>
            ))}
          </select>
          <button
            className={`shrink-0 whitespace-nowrap rounded-xl px-3 py-1.5 text-sm ${
              testing ? "bg-red-500 text-white" : "bg-slate-900 text-white hover:bg-slate-700"
            }`}
            onClick={toggleTest}
          >
            {testing ? t("settings.micStop") : t("settings.micTest")}
          </button>
        </div>
      </Row>
      {testing && (
        <div className="mt-3">
          <div className="text-xs text-slate-400">{t("settings.micTestHint")}</div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-indigo-400 transition-[width] duration-100"
              style={{ width: `${Math.min(100, level * 160)}%` }}
            />
          </div>
        </div>
      )}
      <div
        ref={remoteMicRef}
        className={`rounded-xl transition-shadow duration-500 ${highlight ? "ring-2 ring-indigo-400" : ""}`}
      >
        <RemoteMicPanel t={t} s={s} update={update} variant="settings" />
      </div>
    </section>
  );
}

export { MicSection };
