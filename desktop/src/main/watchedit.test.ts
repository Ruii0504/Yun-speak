import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawnMocks = vi.hoisted(() => ({
  children: [] as Array<EventEmitter & { stdout: EventEmitter; kill: ReturnType<typeof vi.fn> }>,
  spawn: vi.fn(),
}));

vi.mock("electron-log/main.js", () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("node:child_process", () => ({
  spawn: (...args: unknown[]) => spawnMocks.spawn(...args),
}));

import { extractCorrections, stopWatch, watchPastedText } from "./watchedit";

describe("extractCorrections", () => {
  it("无改动返回空", () => {
    expect(extractCorrections("完全一样", "完全一样")).toEqual([]);
  });
  it("两字中文词整词替换（无共享边界字）产生一处学习项", () => {
    expect(extractCorrections("给我答复", "给我回执")).toEqual([{ wrong: "答复", right: "回执" }]);
  });
  it("被逗号隔开的两处小改动按处拆分为两条", () => {
    // LCS 对齐会把改动归到左词上（开会→开慧），要点是「按处拆分」而非合并成一整段
    expect(extractCorrections("开会，预备一下", "开慧，预域一下")).toEqual([
      { wrong: "开会", right: "开慧" },
      { wrong: "备", right: "域" },
    ]);
  });
  it("共享边界字的中文改动经分词回扩学整词（方案→草案，#392 行为）", () => {
    expect(extractCorrections("方案需要改", "草案需要改")).toEqual([{ wrong: "方案", right: "草案" }]);
  });
  it("英文单词整词替换且边界外扩到完整单词", () => {
    expect(extractCorrections("send the bericht now", "send the report now")).toEqual([
      { wrong: "bericht", right: "report" },
    ]);
  });
  it("实际改动占原文过半视为重写，不产生学习项", () => {
    const before = "今天下午三点在会议室讨论项目进度和预算安排";
    const after = "明天上午十点于大礼堂宣布年度计划与人事调整";
    expect(extractCorrections(before, after)).toEqual([]);
  });
});

describe("stopWatch", () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

  beforeEach(() => {
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    vi.useFakeTimers();
    spawnMocks.children = [];
    spawnMocks.spawn.mockReset();
    spawnMocks.spawn.mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        kill: vi.fn(),
      });
      spawnMocks.children.push(child);
      return child;
    });
  });

  afterEach(() => {
    stopWatch();
    if (originalPlatform) Object.defineProperty(process, "platform", originalPlatform);
    vi.useRealTimers();
  });

  it("kills the active watcher, clears settleTimer, suppresses close-time learning, and is idempotent", () => {
    const onLearn = vi.fn();
    watchPastedText("给我答复", onLearn);
    expect(spawnMocks.children).toHaveLength(1);
    const child = spawnMocks.children[0]!;

    const emitSample = (text: string) => {
      child.stdout.emit("data", Buffer.from(`ctrl-1|${Buffer.from(text, "utf8").toString("base64")}\n`, "utf8"));
    };
    emitSample("给我答复");
    emitSample("给我回执");
    expect(vi.getTimerCount()).toBe(1);

    stopWatch();
    expect(child.kill).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);

    // Child closing after stopWatch must not flush the pending edit into onLearn.
    child.emit("close");
    vi.advanceTimersByTime(5000);
    expect(onLearn).not.toHaveBeenCalled();

    // Repeated calls when idle or when kill throws remain safe and idempotent.
    expect(() => stopWatch()).not.toThrow();

    watchPastedText("给我答复", onLearn);
    const throwingChild = spawnMocks.children[1]!;
    throwingChild.kill.mockImplementation(() => {
      throw new Error("ESRCH");
    });
    expect(() => stopWatch()).not.toThrow();
    expect(() => stopWatch()).not.toThrow();
  });

  it("is wired into applySettingsPatch when autoLearn is disabled", () => {
    const main = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    expect(main).toMatch(/if\s*\(\s*"autoLearn"\s+in\s+patch\s*&&\s*!next\.autoLearn\s*\)\s*stopWatch\(\s*\)/);
  });
});
