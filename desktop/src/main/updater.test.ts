import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixtures = vi.hoisted(() => ({
  readFileSync: vi.fn(), writeFileSync: vi.fn(), existsSync: vi.fn(), rmSync: vi.fn(),
  hashFile: vi.fn(), downloadFile: vi.fn(), spawn: vi.fn(), quit: vi.fn(),
  warn: vi.fn(), error: vi.fn(), info: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { isPackaged: true, getVersion: () => "0.20.1", getPath: () => "updater-test-user-data", quit: fixtures.quit },
  shell: { showItemInFolder: vi.fn() },
}));
vi.mock("electron-log/main.js", () => ({ default: { warn: fixtures.warn, error: fixtures.error, info: fixtures.info } }));
vi.mock("node:fs", () => ({
  readFileSync: fixtures.readFileSync, writeFileSync: fixtures.writeFileSync,
  existsSync: fixtures.existsSync, rmSync: fixtures.rmSync,
  readdirSync: () => [], statSync: () => ({ size: 123 }),
}));
vi.mock("node:child_process", () => ({ spawn: fixtures.spawn }));
vi.mock("./download", () => ({
  downloadFile: fixtures.downloadFile, hashFile: fixtures.hashFile,
  partialProgress: () => null, DownloadCancelled: class extends Error {},
}));

const REPOSITORY = "Ruii0504/Yun-speak";
const RELEASE_API = `https://api.github.com/repos/${REPOSITORY}/releases?per_page=100`;
const FILE_NAME = "Qingshuo-Setup-0.20.4.exe";
const SHA256 = "a".repeat(64);
const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;

function release(fileName = FILE_NAME, digest: string | undefined = `sha256:${SHA256}`, tag = "v0.20.4"): {
  tag_name: string;
  assets: { name: string; browser_download_url: string; size: number; digest?: string }[];
} {
  return { tag_name: tag, assets: [{ name: fileName, browser_download_url: `https://github.com/${REPOSITORY}/releases/download/${tag}/${fileName}`, size: 123, digest }] };
}
function respondWithRelease(value = release()): void {
  fetcher.mockResolvedValue(new Response(JSON.stringify([value]), { status: 200 }));
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  Object.defineProperty(process, "platform", { value: "win32" });
  vi.stubEnv("PORTABLE_EXECUTABLE_DIR", "");
  fixtures.readFileSync.mockImplementation(() => { throw new Error("no cache"); });
  fixtures.existsSync.mockReturnValue(false);
  fixtures.hashFile.mockResolvedValue(SHA256);
  fixtures.spawn.mockReturnValue({ unref: vi.fn() });
  fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  Object.defineProperty(process, "platform", platformDescriptor);
});

describe("latest release checks", () => {
  it("treats 404 as no release, up to date and no startup notification or error log", async () => {
    const json = vi.fn();
    fetcher.mockResolvedValue({ ok: false, status: 404, json } as unknown as Response);
    const updater = await import("./updater");
    const notify = vi.fn();
    updater.onUpdateState(notify);
    await expect(updater.fetchLatestRelease()).resolves.toBeNull();
    await expect(updater.latestReleaseTag()).resolves.toBe("");
    await expect(updater.checkUpdate()).resolves.toEqual({ status: "upToDate", tag: "" });
    expect(updater.updateState()).toBeNull();
    const showToast = vi.fn();
    updater.announceUpdateIfNewer(await updater.latestReleaseTag(), showToast);
    expect(showToast).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(json).not.toHaveBeenCalled();
    expect(fixtures.warn).not.toHaveBeenCalled();
    expect(fixtures.error).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(RELEASE_API, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });
  it("selects the application installer alongside models-v1", async () => {
    const fileName = "Qingshuo-Setup-1.0.0.exe";
    const app = release(fileName, `sha256:${SHA256}`, "v1.0.0");
    fetcher.mockResolvedValue(Response.json([{ tag_name: "models-v1" }, app]));
    const updater = await import("./updater");
    await expect(updater.latestReleaseTag()).resolves.toBe("v1.0.0");
    await expect(updater.checkUpdate()).resolves.toMatchObject({ status: "available", info: { fileName, sha256: SHA256 } });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(RELEASE_API, expect.any(Object));
  });
  it.each([[], ["models-v1"], ["beta", "v3.0.0-rc.1", "1.2", "x9.0.0"]].map(tags => ({ tags })))(
    "caches no update for a list without application releases: $tags", async ({ tags }) => {
      fetcher.mockResolvedValue(Response.json(tags.map(tag_name => ({ tag_name }))));
      const updater = await import("./updater");
      await expect(updater.latestReleaseTag()).resolves.toBe("");
      await expect(updater.checkUpdate()).resolves.toEqual({ status: "upToDate", tag: "" });
      const notify = vi.fn();
      updater.announceUpdateIfNewer(await updater.latestReleaseTag(), notify);
      expect(notify).not.toHaveBeenCalled();
      await updater.downloadUpdate();
      expect(fixtures.downloadFile).not.toHaveBeenCalled();
      expect(fixtures.warn).not.toHaveBeenCalled();
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it("takes the highest stable numeric version across pages, ignoring drafts and prereleases", async () => {
    fetcher.mockResolvedValueOnce(Response.json([
      { tag_name: "v2.9.10" }, { tag_name: "v9.0.0", draft: true }, { tag_name: "8.0.0", prerelease: true },
    ], { headers: { Link: `<${RELEASE_API}&page=2>; rel="next", <${RELEASE_API}&page=2>; rel="last"` } }))
      .mockResolvedValueOnce(Response.json([
        { tag_name: "2.10.11" }, { tag_name: "v2.10.9" }, { tag_name: "v1.12.20" },
      ], { headers: { Link: `<${RELEASE_API}>; rel="prev"` } }));
    const updater = await import("./updater");
    await expect(updater.latestReleaseTag()).resolves.toBe("2.10.11");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenLastCalledWith(`${RELEASE_API}&page=2`, expect.any(Object));
  });
  it("does not cache a partial list when pagination fails", async () => {
    fetcher.mockResolvedValueOnce(Response.json([release()], { headers: { Link: `<${RELEASE_API}&page=2>; rel="next"` } }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json([]));
    const updater = await import("./updater");
    await expect(updater.checkUpdate()).resolves.toEqual({ status: "failed", error: "HTTP 503" });
    await expect(updater.checkUpdate()).resolves.toEqual({ status: "upToDate", tag: "" });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("deduplicates simultaneous requests and shares a successful release", async () => {
    respondWithRelease();
    const updater = await import("./updater");
    const [first, second] = await Promise.all([updater.fetchLatestRelease(), updater.fetchLatestRelease()]);
    expect(first).toEqual(release());
    expect(second).toBe(first);
    await updater.checkUpdate();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("keeps real HTTP failures distinct from the expected no-release 404", async () => {
    fetcher.mockResolvedValue(new Response("unavailable", { status: 503 }));
    const updater = await import("./updater");
    await expect(updater.fetchLatestRelease()).rejects.toThrow("HTTP 503");
    await expect(updater.checkUpdate()).resolves.toEqual({ status: "failed", error: "HTTP 503" });
    expect(fixtures.warn).toHaveBeenCalledWith("update check failed", expect.any(Error));
  });
  it.each(["v0.20.0", "v0.20.1", "0.20.1"])("does not offer a release that is not newer: %s", async tag => {
    respondWithRelease(release(FILE_NAME, `sha256:${SHA256}`, tag));
    const updater = await import("./updater");
    await expect(updater.checkUpdate()).resolves.toEqual({ status: "upToDate", tag });
    expect(updater.updateState()).toBeNull();
    const showToast = vi.fn();
    updater.announceUpdateIfNewer(tag, showToast);
    expect(showToast).not.toHaveBeenCalled();
  });
  it("announces only a newer release on Windows", async () => {
    const updater = await import("./updater");
    const showToast = vi.fn();
    updater.announceUpdateIfNewer("v0.20.4", showToast);
    expect(showToast).toHaveBeenCalledExactlyOnceWith("v0.20.4");
    showToast.mockClear();
    Object.defineProperty(process, "platform", { value: "darwin" });
    updater.announceUpdateIfNewer("v0.20.4", showToast);
    expect(showToast).not.toHaveBeenCalled();
  });
});

describe("startup release cache provenance", () => {
  it.each([
    ["legacy tag-only upstream cache", { tag: "v0.20.4" }],
    ["upstream repository", { repository: "wookat/speaktype", tag: "v0.20.4", assetName: FILE_NAME }],
    ["upstream installer name", { repository: REPOSITORY, tag: "v0.20.4", assetName: "SpeakType-Setup-0.20.4.exe" }],
    ["missing installer name", { repository: REPOSITORY, tag: "v0.20.4" }],
    ["wrong installer version", { repository: REPOSITORY, tag: "v0.20.4", assetName: "Qingshuo-Setup-0.20.5.exe" }],
    ["invalid tag", { repository: REPOSITORY, tag: "not-a-version", assetName: FILE_NAME }],
  ])("discards %s and refetches without suggesting an upstream version", async (_name, cached) => {
    fixtures.readFileSync.mockReturnValue(JSON.stringify({ ...cached, at: Date.now() }));
    fetcher.mockResolvedValue(new Response("not found", { status: 404 }));
    const updater = await import("./updater");
    await expect(updater.latestReleaseTag()).resolves.toBe("");
    await expect(updater.checkUpdate()).resolves.toEqual({ status: "upToDate", tag: "" });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(RELEASE_API, expect.any(Object));
    expect(fixtures.writeFileSync).toHaveBeenCalledWith(expect.stringContaining("latest-release.json"), expect.any(String));
    const written = JSON.parse(fixtures.writeFileSync.mock.calls[0]![1] as string);
    expect(written).toEqual({ repository: REPOSITORY, tag: "", assetName: null, at: expect.any(Number) });
    expect(fixtures.rmSync).not.toHaveBeenCalled();
    expect(fixtures.warn).not.toHaveBeenCalled();
    expect(fixtures.error).not.toHaveBeenCalled();
  });
  it("accepts an unexpired cache only for this repository and the matching installer", async () => {
    fixtures.readFileSync.mockReturnValue(JSON.stringify({ repository: REPOSITORY, tag: "v0.20.4", assetName: FILE_NAME, at: Date.now() }));
    const updater = await import("./updater");
    await expect(updater.latestReleaseTag()).resolves.toBe("v0.20.4");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("persists new cache provenance from the actual release asset", async () => {
    respondWithRelease();
    const updater = await import("./updater");
    await expect(updater.latestReleaseTag()).resolves.toBe("v0.20.4");
    expect(JSON.parse(fixtures.writeFileSync.mock.calls[0]![1] as string)).toEqual({ repository: REPOSITORY, tag: "v0.20.4", assetName: FILE_NAME, at: expect.any(Number) });
  });
  it("caches the no-release result without a suggestible tag", async () => {
    fixtures.readFileSync.mockReturnValue(JSON.stringify({ repository: REPOSITORY, tag: "", assetName: null, at: Date.now() }));
    const updater = await import("./updater");
    await expect(updater.latestReleaseTag()).resolves.toBe("");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(["expired", "future", "invalid timestamp", "malformed JSON"])("ignores an unusable cache: %s", async kind => {
    const at = kind === "expired" ? Date.now() - 24 * 3600_000 : kind === "future" ? Date.now() + 60_000 : "now";
    fixtures.readFileSync.mockReturnValue(kind === "malformed JSON" ? "{" : JSON.stringify({ repository: REPOSITORY, tag: "v0.20.4", assetName: FILE_NAME, at }));
    fetcher.mockResolvedValue(new Response("not found", { status: 404 }));
    const updater = await import("./updater");
    await expect(updater.latestReleaseTag()).resolves.toBe("");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("does not turn cache write failures into failed checks", async () => {
    fixtures.writeFileSync.mockImplementation(() => { throw new Error("read-only fixture"); });
    fetcher.mockResolvedValue(new Response("not found", { status: 404 }));
    const updater = await import("./updater");
    await expect(updater.latestReleaseTag()).resolves.toBe("");
    expect(fixtures.warn).not.toHaveBeenCalled();
    expect(fixtures.error).not.toHaveBeenCalled();
  });
});

describe("installer selection and integrity", () => {
  it.each([
    ["SpeakType-Setup-0.20.4.exe", "releaseOnly"], [FILE_NAME, "available"],
    ["Qingshuo-Setup-0.20.5.exe", "releaseOnly"], ["Qingshuo-0.20.4-portable.exe", "releaseOnly"],
  ])("selects only the configured versioned NSIS installer: %s -> %s", async (fileName, status) => {
    respondWithRelease(release(fileName));
    const updater = await import("./updater");
    const result = await updater.checkUpdate();
    expect(result.status).toBe(status);
    if (result.status === "available") expect(result.info).toMatchObject({ fileName, sha256: SHA256 });
    else expect(result).not.toHaveProperty("info");
  });
  it("matches the NSIS artifactName from electron-builder.yml", async () => {
    const config = await readFile(new URL("../../electron-builder.yml", import.meta.url), "utf8");
    const artifactName = config.match(/^nsis:\s*\r?\n(?:(?:[ \t]+.*|[ \t]*)\r?\n)*?[ \t]+artifactName:[ \t]*(.+)$/m)?.[1]?.trim();
    expect(artifactName).toBeDefined();
    const fileName = artifactName!.replace("${version}", "0.20.4");
    respondWithRelease(release(fileName));
    const updater = await import("./updater");
    await expect(updater.checkUpdate()).resolves.toMatchObject({ status: "available", info: { fileName } });
  });
  it("falls back to SHA256SUMS when the asset digest is absent", async () => {
    const value = release();
    delete value.assets[0]!.digest;
    value.assets.push({ name: "SHA256SUMS.txt", browser_download_url: `https://github.com/${REPOSITORY}/releases/download/v0.20.4/SHA256SUMS.txt`, size: 80, digest: undefined });
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify([value]))).mockResolvedValueOnce(new Response(`${SHA256}  ${FILE_NAME}\n`));
    const updater = await import("./updater");
    await expect(updater.checkUpdate()).resolves.toMatchObject({ status: "available", info: { sha256: SHA256 } });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("refuses in-app updates without a digest or SHA256SUMS hash", async () => {
    const value = release();
    delete value.assets[0]!.digest;
    respondWithRelease(value);
    const updater = await import("./updater");
    await expect(updater.checkUpdate()).resolves.toEqual({ status: "releaseOnly", tag: "v0.20.4" });
    await updater.downloadUpdate();
    expect(fixtures.downloadFile).not.toHaveBeenCalled();
  });
  it("passes the digest and host restriction to the downloader", async () => {
    respondWithRelease();
    const updater = await import("./updater");
    await updater.checkUpdate();
    await updater.downloadUpdate();
    expect(fixtures.downloadFile).toHaveBeenCalledWith(
      [release().assets[0]!.browser_download_url], expect.stringContaining(FILE_NAME), expect.any(Function),
      expect.any(AbortSignal), expect.any(Function), SHA256, updater.trustedUpdateHost,
    );
  });
  it("rehashes before installation and refuses a tampered installer without spawning", async () => {
    respondWithRelease();
    fixtures.existsSync.mockReturnValue(true);
    fixtures.hashFile.mockResolvedValue("b".repeat(64));
    const updater = await import("./updater");
    await updater.checkUpdate();
    await updater.installUpdate();
    expect(fixtures.hashFile).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(FILE_NAME));
    expect(updater.updateState()).toMatchObject({ phase: "error", error: "sha256 mismatch (installer)" });
    expect(fixtures.spawn).not.toHaveBeenCalled();
    expect(fixtures.quit).not.toHaveBeenCalled();
  });
});
