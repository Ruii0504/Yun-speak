import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ANDROID_UPDATE_APK_PATH, ANDROID_UPDATE_MANIFEST_PATH, androidUpdateRoot, contentDispositionVersion,
  handleAndroidUpdate, parseAndroidUpdateManifest, parseSingleRange, readAndroidUpdateFiles,
} from "./android-update";

const testBase = realpathSync(tmpdir());
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    const resolved = realpathSync(root);
    if (!/^qingshuo-android-update-[A-Za-z0-9]+$/.test(relative(testBase, resolved))) throw new Error("unsafe test cleanup");
    rmSync(resolved, { recursive: true, force: true });
  }
});

function fixture() {
  const root = mkdtempSync(join(testBase, "qingshuo-android-update-")); roots.push(root);
  const apk = Buffer.from("fake signed apk payload");
  const sha256 = createHash("sha256").update(apk).digest("hex");
  const manifest = {
    protocol: 1, available: true, packageName: "com.qingshuo.mic", versionCode: 13, versionName: "1.0.0",
    minAppVersionCode: 12, minSdk: 24, apkSize: apk.length, sha256, certificateSha256: "a".repeat(64),
    downloadPath: ANDROID_UPDATE_APK_PATH, releaseNotes: "修复兼容性问题", publishedAt: "2026-12-23T00:00:00Z",
  };
  const write = (value: unknown) => writeFileSync(join(root, "update.json"), JSON.stringify(value));
  writeFileSync(join(root, "qingshuo-mic.apk"), apk);
  write(manifest);
  return { root, apk, manifest, write };
}

const unavailable = { protocol: 1, available: false };

describe("Android update manifest and fixed resource contract", () => {
  it("accepts a valid v1 manifest and rejects invalid fields", () => {
    const { manifest } = fixture();
    expect(parseAndroidUpdateManifest(unavailable)).toEqual(unavailable);
    expect(parseAndroidUpdateManifest(manifest)).toEqual(manifest);
    for (const patch of [
      { protocol: "1" }, { available: "true" }, { packageName: "other" }, { versionCode: 13.5 },
      { versionCode: -1 }, { versionName: "unsafe/file" }, { minAppVersionCode: 14 }, { minSdk: 1.5 },
      { apkSize: 201 * 1024 * 1024 }, { sha256: "invalid" }, { certificateSha256: null },
      { downloadPath: "../escape.apk" }, { downloadPath: "https://github.com/example" },
      { releaseNotes: false }, { publishedAt: "2026-02-30T00:00:00Z" },
    ]) expect(parseAndroidUpdateManifest({ ...manifest, ...patch })).toBeNull();
  });

  it("uses available:false for missing, malformed or mismatched packaged files", () => {
    const { root, apk, manifest, write } = fixture();
    expect(readAndroidUpdateFiles(root)).toEqual({ manifest, apkPath: join(root, "qingshuo-mic.apk") });
    write({ ...manifest, apkSize: apk.length + 1 });
    expect(readAndroidUpdateFiles(root).manifest).toEqual(unavailable);
    writeFileSync(join(root, "update.json"), "not JSON");
    expect(readAndroidUpdateFiles(root).manifest).toEqual(unavailable);
    write(manifest);
    rmSync(join(root, "qingshuo-mic.apk"));
    expect(readAndroidUpdateFiles(root).manifest).toEqual(unavailable);
    expect(readAndroidUpdateFiles(join(root, "missing")).manifest).toEqual(unavailable);
  });

  it("rejects a symlink or junction replacing the resource directory, manifest or APK", () => {
    const { root } = fixture(), outside = fixture();
    const resourceLink = join(root, "external-dir");
    symlinkSync(outside.root, resourceLink, "junction");
    expect(readAndroidUpdateFiles(resourceLink).manifest).toEqual(unavailable);
    // Directory links are available on Windows without requiring permission to create file symlinks.
    for (const name of ["qingshuo-mic.apk", "update.json"]) {
      const path = join(root, name), original = readFileSync(path);
      rmSync(path);
      symlinkSync(outside.root, path, "junction");
      expect(readAndroidUpdateFiles(root).manifest).toEqual(unavailable);
      rmSync(path);
      writeFileSync(path, original);
    }
  });

  it("parses only one satisfiable byte range", () => {
    expect(parseSingleRange(undefined, 10)).toBeNull();
    expect(parseSingleRange("bytes=2-5", 10)).toEqual({ start: 2, end: 5 });
    expect(parseSingleRange("bytes=2-", 10)).toEqual({ start: 2, end: 9 });
    expect(parseSingleRange("bytes=-3", 10)).toEqual({ start: 7, end: 9 });
    expect(parseSingleRange("bytes=2-99", 10)).toEqual({ start: 2, end: 9 });
    expect(parseSingleRange("bytes=20-30", 10)).toBe("invalid");
    expect(parseSingleRange("bytes=0-1,4-5", 10)).toBe("invalid");
    expect(contentDispositionVersion("1.0/unsafe")).toBe('attachment; filename="Qingshuo-Android-1.0_unsafe.apk"');
  });

  it("keeps the packaged and development resource paths and filter", () => {
    const config = readFileSync(join(process.cwd(), "electron-builder.yml"), "utf8");
    const prefix = join(process.cwd(), "resources");
    expect(config).toMatch(/from: resources\/android\s+to: android\s+filter:\s+- update\.json\s+- qingshuo-mic\.apk/);
    expect(androidUpdateRoot(process.cwd(), true, prefix)).toBe(join(prefix, "android"));
    expect(androidUpdateRoot(process.cwd(), false, "unused")).toBe(join(prefix, "android"));
  });

  it("requires the exact repository placeholder unless testing a local release package", () => {
    const root = join(process.cwd(), "resources", "android");
    const raw = JSON.parse(readFileSync(join(root, "update.json"), "utf8"));
    const apk = join(root, "qingshuo-mic.apk");
    if (raw?.available === true && existsSync(apk)) {
      // Local release packaging is distinct from the default placeholder contract.
      expect(readAndroidUpdateFiles(root)).toEqual({ manifest: raw, apkPath: apk });
    } else {
      expect(raw).toEqual({ protocol: 1, available: false });
      expect(parseAndroidUpdateManifest(raw)).toEqual({ protocol: 1, available: false });
      expect(readAndroidUpdateFiles(root).manifest).toEqual({ protocol: 1, available: false });
    }
  });

  it("responds on the two authenticated routes, including 206/416 and no raw path aliases", async () => {
    const { root, manifest, apk } = fixture();
    const proof = randomBytes(16).toString("hex");
    const host = "192.168.1.5:43117", origin = "https://" + host;
    let resourceReads = 0;
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "", "https://qingshuo.invalid");
      if (!handleAndroidUpdate(req, res, url, req.headers.host === host ? origin : null, proof, () => { resourceReads++; return root; })) {
        res.writeHead(404); res.end();
      }
    });
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    try {
      const addr = server.address();
      if (addr === null || typeof addr === "string") throw new Error("no test listener");
      type Result = { status?: number; headers: IncomingHttpHeaders; body: Buffer };
      const get = (path: string, headers: Record<string, string> = {}, method = "GET") => new Promise<Result>((resolve, reject) => {
        const req = request({ port: addr.port, hostname: "127.0.0.1", agent: false, path, method, headers: { Host: host, ...headers } }, res => {
          const chunks: Buffer[] = [];
          res.on("data", chunk => chunks.push(chunk));
          res.on("error", reject);
          res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        });
        req.on("error", reject); req.end();
      });
      const manifestPath = `${ANDROID_UPDATE_MANIFEST_PATH}?t=${proof}`, apkPath = `${ANDROID_UPDATE_APK_PATH}?t=${proof}`;
      expect((await get(manifestPath, { Host: "wrong.invalid" })).status).toBe(403);
      expect((await get(manifestPath, { Origin: "https://wrong.invalid" })).status).toBe(403);
      expect((await get(manifestPath, { Origin: "" })).status).toBe(403);
      expect((await get(manifestPath + "&t=" + proof)).status).toBe(403);
      expect((await get(ANDROID_UPDATE_MANIFEST_PATH + "?t=wrong")).status).toBe(403);
      expect((await get(manifestPath, {}, "POST")).status).toBe(403);
      expect((await get("/other/.." + manifestPath)).status).toBe(403);
      expect((await get("/android-update/other.apk")).status).toBe(404);
      expect(resourceReads).toBe(0);
      const listing = await get(manifestPath, { Origin: origin });
      expect(listing.status).toBe(200);
      expect(listing.headers).toMatchObject({ "content-type": "application/json; charset=utf-8", "content-length": String(listing.body.length),
        "cache-control": "no-store", "x-content-type-options": "nosniff" });
      expect(JSON.parse(listing.body.toString())).toEqual(manifest);
      const full = await get(apkPath);
      expect(full.status).toBe(200);
      expect(full.headers).toMatchObject({ "content-type": "application/vnd.android.package-archive", "content-length": String(apk.length),
        "content-disposition": 'attachment; filename="Qingshuo-Android-1.0.0.apk"', "accept-ranges": "bytes", etag: `"${manifest.sha256}"`,
        "cache-control": "no-store", "x-content-type-options": "nosniff" });
      expect(full.body).toEqual(apk);
      const partial = await get(apkPath, { Range: "bytes=3-5" });
      expect(partial.status).toBe(206);
      expect(partial.headers).toMatchObject({ "content-range": `bytes 3-5/${apk.length}`, "content-length": "3" });
      expect(partial.body).toEqual(apk.subarray(3, 6));
      const invalid = await get(apkPath, { Range: "bytes=0-1,3-5" });
      expect(invalid.status).toBe(416);
      expect(invalid.headers["content-range"]).toBe(`bytes */${apk.length}`);
      // An explicit unavailable manifest stays authoritative even when an APK remains on disk.
      writeFileSync(join(root, "update.json"), JSON.stringify(unavailable));
      const explicitUnavailable = await get(manifestPath);
      expect(explicitUnavailable.status).toBe(200);
      expect(JSON.parse(explicitUnavailable.body.toString())).toEqual(unavailable);
      writeFileSync(join(root, "update.json"), JSON.stringify(manifest));
      rmSync(join(root, "qingshuo-mic.apk"));
      for (const path of [manifestPath, apkPath]) {
        const fallback = await get(path);
        expect(fallback.status).toBe(200);
        expect(JSON.parse(fallback.body.toString())).toEqual(unavailable);
      }
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
});
