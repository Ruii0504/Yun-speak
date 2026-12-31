import { expect, it, vi } from "vitest";
import { buildStartSessionPayload, buildWsUrl, decodeFrame } from "../shared/doubao-protocol";
import { startDoubaoSession } from "./doubao";

const bridge = vi.hoisted(() => ({ receive: vi.fn(), send: vi.fn() }));
vi.mock("../shared/doubao-protocol", async importOriginal => ({
  ...await importOriginal<typeof import("../shared/doubao-protocol")>(),
  decodeFrame: vi.fn(),
}));
vi.mock("electron", () => ({
  ipcMain: { on: (_channel: string, handler: typeof bridge.receive) => { bridge.receive = handler; } },
}));
vi.mock("./windows", () => ({
  createBridgeWindow: () => ({
    isDestroyed: () => false,
    on: vi.fn(),
    webContents: { on: vi.fn(), send: bridge.send },
  }),
}));
vi.mock("./i18n", () => ({ t: vi.fn() }));
vi.mock("./store", () => ({
  DEFAULT_SETTINGS: { language: "auto" },
  LOCALE_DEFAULT_LANGUAGE: "ja",
  getSettings: () => ({ doubaoAppKey: "test-key" }),
}));

const ids = { deviceId: "device", webId: "web", uid: "user", appKey: "test-key" };

it.each(["auto ", " ", "au to", "au\tto"])("uses a concrete language for direct protocol calls with %j", language => {
  expect(new URL(buildWsUrl(ids, language)).searchParams.get("language")).toBe("en");
  expect(buildStartSessionPayload(ids, language).asr.lang).toBe("en");
});

it.each([
  ["auto", "ja"], ["auto ", "ja"], [" ", "ja"], ["", "ja"], [" en ", "en"],
  ["au to", "ja"], ["au\tto", "ja"],
])("sends Doubao language %s as %s", async (language, expected) => {
  const pending = startDoubaoSession(language, vi.fn());
  const open = bridge.send.mock.lastCall![1];
  bridge.receive(null, { type: "open-ok", ids });
  await Promise.resolve();
  vi.mocked(decodeFrame).mockReturnValueOnce({ event: "TaskStarted", connectId: "session" });
  bridge.receive(null, { type: "frame", data: "" });
  await Promise.resolve();
  const start = bridge.send.mock.lastCall![1];
  vi.mocked(decodeFrame).mockReturnValueOnce({ event: "SessionStarted" });
  bridge.receive(null, { type: "frame", data: "" });
  (await pending).cancel();

  expect(open.language).toBe(expected);
  expect(new URL(buildWsUrl(ids, open.language)).searchParams.get("language")).toBe(expected);
  expect(Buffer.from(start.data, "base64").toString()).toContain(`"lang":"${expected}"`);
});
