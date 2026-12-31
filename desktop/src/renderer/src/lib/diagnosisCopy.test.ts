import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import { makeTranslator, type LocaleKey } from "../../../shared/i18n";
import { zhCN } from "../../../shared/locales/zh-CN";
import { zhTW } from "../../../shared/locales/zh-TW";
import { en } from "../../../shared/locales/en";
import { ja } from "../../../shared/locales/ja";
import { ko } from "../../../shared/locales/ko";
import type { DiagnosisSettings } from "../../../shared/recognition-diagnostics";
import { streamsQuietAudio } from "../../../main/quiet-audio";
import type { Translator } from "../i18n";
import { diagnosisTrackCopy } from "./diagnosisCopy";

describe("diagnosis localization", () => {
  it("keeps Han text out of string literals and JSX in Diagnosis.tsx (comments allowed)", () => {
    const source = ts.createSourceFile("Diagnosis.tsx", readFileSync(new URL("../pages/Diagnosis.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const literals: number[] = [];
    function visit(node: ts.Node) {
      if ((ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && /\p{Script=Han}/u.test(node.text)) {
        literals.push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    expect(literals.length, `Hardcoded Han text on lines: ${[...new Set(literals)].join(", ")}`).toBe(0);
  });
});

const languages = ["zh-CN", "zh-TW", "en", "ja", "ko"] as const;
const dictionaries = { "zh-CN": zhCN, "zh-TW": zhTW, en, ja, ko };
const captured: DiagnosisSettings = { quietMode: true, echoCancellation: false, processing: "highpass-gain", provider: "seed-asr", model: "fixture" };
const providers = ["seed-asr", "doubao", "openai", "chatgpt", "local"] as const;

describe("new diagnosis track copy", () => {
  it.each(languages)("has explicit %s entries for both new modes, their actions, notices and every gain basis", language => {
    const keys = Object.keys(zhCN).filter(key => key.startsWith("diagnosis.") && !key.startsWith("diagnosis.legacy.")) as LocaleKey[];
    expect(keys).toHaveLength(22);
    for (const key of keys) {
      expect(Object.hasOwn(dictionaries[language], key)).toBe(true);
      expect(dictionaries[language][key].trim()).not.toBe("");
      expect(makeTranslator(language)(key, { track: "fixture" })).not.toMatch(/diagnosis\.|\{\{/);
      expect(dictionaries[language][key].match(/\{\{\w+\}\}/g) ?? []).toEqual(zhCN[key].match(/\{\{\w+\}\}/g) ?? []);
    }
  });

  it.each(languages)("localizes both new and legacy actions in %s, preserving the original Simplified Chinese wording", language => {
    const t = makeTranslator(language);
    for (const mode of ["stream-replica", "highpass-gain-streaming"] as const) {
      const copy = diagnosisTrackCopy(t, mode, captured);
      expect(copy.title).toBe(t(mode === "stream-replica" ? "diagnosis.streamReplica" : "diagnosis.adaptiveStreaming"));
      expect(copy.listen).toBe(t("diagnosis.listenTrack", { track: copy.title }));
      expect(copy.playback).toBe(t("diagnosis.playbackTrack", { track: copy.title }));
      expect(copy.recognize).toBe(t("diagnosis.recognizeTrack"));
      expect(copy.loading).toBe(t("diagnosis.loadingAudio"));
      expect(copy.recognizing).toBe(t("diagnosis.recognizingAudio"));
      expect(copy.complete).toBe(t("diagnosis.recognitionComplete", { track: copy.title }));
      for (const value of Object.values(copy)) expect(value).not.toMatch(/diagnosis\.|\{\{/);
      if (language === "en" || language === "ko") for (const value of Object.values(copy)) expect(value).not.toMatch(/\p{Script=Han}/u);
    }
    const [raw, gain, highpass, prefix, suffix, recognize, loading, recognizing, complete] = ({
      "zh-CN": ["原音", "增益增强", "高通 + 增益增强", "加载", "回听", "用当前模型识别", "加载中…", "正在识别…", "识别完成。"],
      "zh-TW": ["原音", "增益增強", "高通 + 增益增強", "載入", "回聽", "用當前模型識別", "載入中…", "正在識別…", "識別完成。"],
      en: ["Original", "Gain boost", "High-pass + gain", "Load ", " playback", "Recognize with current model", "Loading…", "Recognizing…", " recognition complete."],
      ja: ["原音", "ゲイン強調", "ハイパス＋ゲイン", "読み込み：", "の再生", "現在のモデルで認識", "読み込み中…", "認識中…", "の認識が完了しました。"],
      ko: ["원음", "게인 증폭", "고역 통과 + 게인", "불러오기: ", " 재생", "현재 모델로 인식", "불러오는 중…", "인식 중…", " 인식 완료."],
    } as const)[language];
    for (const [mode, title] of [["raw", raw], ["gain", gain], ["highpass-gain", highpass]] as const) {
      expect(diagnosisTrackCopy(t, mode, captured)).toMatchObject({ title, listen: prefix + title + suffix, playback: title + suffix, recognize, loading, recognizing, complete: title + complete });
    }
  });

  it("gets all newly added track copy through translated keys without legacy Chinese suffixes", () => {
    for (const processing of ["stream-replica", "highpass-gain-streaming"] as const) {
      const requested: string[] = [];
      const t: Translator = key => { requested.push(key); return key; };
      diagnosisTrackCopy(t, processing, captured);
      expect(requested).toHaveLength(8);
      expect(requested.every(key => key.startsWith("diagnosis.") && !key.startsWith("diagnosis.legacy."))).toBe(true);
    }
  });
});

describe("diagnosis gain bases (labels only)", () => {
  const t = makeTranslator("en");
  it.each([
    ["raw", "diagnosis.gain.raw"], ["gain", "diagnosis.gain.input"],
    ["highpass-gain", "diagnosis.gain.highpass"], ["highpass-gain-streaming", "diagnosis.gain.equivalent"],
  ] as const)("marks the %s track's actual gain baseline", (processing, key) => {
    expect(diagnosisTrackCopy(t, processing, captured).gainLabel).toBe(t(key));
  });

  it.each(providers)("distinguishes %s streaming end-state and buffered utterance snapshots", provider => {
    for (const [processing, suffix] of [["gain", "Input"], ["highpass-gain", "Highpass"], ["adaptive", "Highpass"]] as const) {
      const key = ("diagnosis.gain." + (processing === "adaptive" || streamsQuietAudio(provider) ? "final" : "utterance") + suffix) as LocaleKey;
      const copy = diagnosisTrackCopy(t, "stream-replica", { ...captured, provider, processing });
      expect(copy.gainLabel).toBe(t(key));
      if (!streamsQuietAudio(provider) && processing !== "adaptive") expect(copy.gainLabel).not.toContain("Final-state");
    }
  });

  it.each(providers)("labels fixed gain as configured gain even for %s", provider => {
    expect(diagnosisTrackCopy(t, "stream-replica", { ...captured, provider, processing: "highpass-fixed", fixedGainDb: 16 }).gainLabel).toBe(t("diagnosis.gain.fixed"));
  });

  it("handles unprocessed, filter-only and unknown historical snapshots without inventing a final gain", () => {
    expect(diagnosisTrackCopy(t, "stream-replica", { ...captured, quietMode: false }).gainLabel).toBe(t("diagnosis.gain.raw"));
    expect(diagnosisTrackCopy(t, "stream-replica", { ...captured, processing: "raw" }).gainLabel).toBe(t("diagnosis.gain.raw"));
    expect(diagnosisTrackCopy(t, "stream-replica", { ...captured, processing: "highpass" }).gainLabel).toBe(t("diagnosis.gain.highpass"));
    expect(diagnosisTrackCopy(t, "stream-replica", { ...captured, processing: "unknown-historical-mode" }).gainLabel).toBe(t("diagnosis.gain.unknown"));
    const snapshot = Object.freeze({ ...captured });
    diagnosisTrackCopy(t, "stream-replica", snapshot);
    expect(snapshot).toEqual(captured);
  });
});
