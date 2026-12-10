import { describe, expect, it } from "vitest";
import { DIAGNOSIS_EXPORT_COPY, getT } from "../i18n";
describe("diagnostics export translations", () => {
  it("has the same five nonempty keys in every supported locale and interpolates paths", () => {
    const expected = ["diagnosis.export.fixed", "diagnosis.export.change", "diagnosis.export.directory", "diagnosis.export.saved", "diagnosis.export.changed"].sort();
    expect(Object.keys(DIAGNOSIS_EXPORT_COPY).sort()).toEqual(["zh-CN", "zh-TW", "en", "ja", "ko"].sort());
    for (const lang of Object.keys(DIAGNOSIS_EXPORT_COPY) as (keyof typeof DIAGNOSIS_EXPORT_COPY)[]) {
      expect(Object.keys(DIAGNOSIS_EXPORT_COPY[lang]).sort()).toEqual(expected);
      for (const value of Object.values(DIAGNOSIS_EXPORT_COPY[lang])) expect(value.trim().length).toBeGreaterThan(0);
      expect(getT(lang, lang)("diagnosis.export.saved", { path: "C:/export/20261208-010203" })).toContain("C:/export/20261208-010203");
    }
  });
});
