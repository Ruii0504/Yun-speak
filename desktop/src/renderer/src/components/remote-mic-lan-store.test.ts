import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "../../../shared/types";

const fixtures = vi.hoisted(() => ({ stores: new Map<string, { data: Record<string, any> }>(), failWrites: false }));
vi.mock("electron", () => ({ app: { getPath: () => "unused-test-data", getLocale: () => "zh-CN" } }));
vi.mock("electron-log/main.js", () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("node:fs", () => ({ copyFileSync: vi.fn(), existsSync: () => false, readFileSync: vi.fn(), renameSync: vi.fn(), writeFileSync: vi.fn() }));
vi.mock("electron-store", () => ({ default: class {
  data: Record<string, any>;
  constructor(options: { name: string; defaults: Record<string, any> }) { this.data = structuredClone(options.defaults); fixtures.stores.set(options.name, this); }
  get store() { return this.data; }
  get(key: string) { return this.data[key]; }
  set(key: string | Record<string, unknown>, value?: unknown) { if (fixtures.failWrites) throw new Error("read-only"); if (typeof key === "string") this.data[key] = value; else Object.assign(this.data, key); }
  delete(key: string) { delete this.data[key]; }
} }));
import { DEFAULT_SETTINGS, buildConfigExport, getSettings, parseConfigImport, resetSettingsToDefaults, setSettings } from "../../../main/store";
const original = new Map(Array.from(fixtures.stores, ([key, value]) => [key, structuredClone(value.data)]));
beforeEach(() => { fixtures.failWrites = false; for (const [key, data] of original) fixtures.stores.get(key)!.data = structuredClone(data); });
const archived = { remoteRelayUrl: "https://my-relay.example/path/?keep=exact", remoteRelayRoom: "private-room-123" };
function legacy() { const saved = fixtures.stores.get("qingshuo")!.data.settings as Settings; Object.assign(saved, archived, { remoteMicEnabled: true, remoteMicMode: "relay" }); return saved; }

describe("LAN product settings compatibility", () => {
  it("defaults to LAN with the phone microphone disabled", () => { expect(DEFAULT_SETTINGS).toMatchObject({ remoteMicMode: "lan", remoteMicEnabled: false }); });
  it("uses LAN when reading an enabled legacy relay without deleting its URL or room", () => { const raw = legacy(); expect(getSettings()).toMatchObject({ ...archived, remoteMicEnabled: true, remoteMicMode: "lan" }); expect(raw.remoteMicMode).toBe("relay"); });
  it("handles old settings without a connection mode", () => { const raw = legacy() as Partial<Settings>; delete raw.remoteMicMode; expect(getSettings()).toMatchObject({ ...archived, remoteMicMode: "lan" }); });
  it("ignores stale relay activation while saving the archived fields", () => { expect(setSettings({ ...archived, remoteMicMode: "relay", remoteMicEnabled: true })).toMatchObject({ ...archived, remoteMicMode: "lan", remoteMicEnabled: true }); expect(fixtures.stores.get("qingshuo")!.data.settings.remoteMicMode).toBe("lan"); });
  it("keeps LAN on a read-only store", () => { legacy(); fixtures.failWrites = true; expect(getSettings()).toMatchObject({ ...archived, remoteMicMode: "lan" }); });
  it("retains URL and room when changing another preference or resetting", () => { legacy(); expect(setSettings({ theme: "dark" })).toMatchObject({ ...archived, remoteMicMode: "lan", theme: "dark" }); expect(resetSettingsToDefaults()).toMatchObject({ ...archived, remoteMicMode: "lan", remoteMicEnabled: false }); });
  it("normalizes imported old settings and exports the archived fields", () => { const parsed = parseConfigImport(JSON.stringify({ app: "qingshuo", configVersion: 1, settings: { ...archived, remoteMicMode: "relay" } })); expect(parsed).not.toBeNull(); expect(setSettings(parsed!.settings)).toMatchObject({ ...archived, remoteMicMode: "lan" }); expect(buildConfigExport().settings).toMatchObject({ ...archived, remoteMicMode: "lan" }); });
});
