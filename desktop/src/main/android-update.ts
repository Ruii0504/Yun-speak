import { closeSync, constants, createReadStream, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, dirname, isAbsolute, join, relative } from "node:path";

export const ANDROID_UPDATE_PROTOCOL = 1 as const;
export const ANDROID_PACKAGE_NAME = "com.qingshuo.mic";
export const ANDROID_UPDATE_MANIFEST_NAME = "update.json";
export const ANDROID_UPDATE_APK_NAME = "qingshuo-mic.apk";
export const ANDROID_UPDATE_MANIFEST_PATH = "/android-update/manifest.json";
export const ANDROID_UPDATE_APK_PATH = "/android-update/qingshuo-mic.apk";
export const ANDROID_UPDATE_MAX_APK_SIZE = 200 * 1024 * 1024;

export type AndroidUpdateManifest = { protocol: 1; available: false } | {
  protocol: 1;
  available: true;
  packageName: typeof ANDROID_PACKAGE_NAME;
  versionCode: number;
  versionName: string;
  minAppVersionCode: number;
  minSdk: number;
  apkSize: number;
  sha256: string;
  certificateSha256?: string;
  downloadPath: typeof ANDROID_UPDATE_APK_PATH;
  releaseNotes: string;
  publishedAt: string;
};

export interface AndroidUpdateFiles {
  apkPath: string | null;
  manifest: AndroidUpdateManifest;
}

export type SingleRange = { start: number; end: number };

export function unavailableAndroidUpdate(): AndroidUpdateManifest {
  return { protocol: ANDROID_UPDATE_PROTOCOL, available: false };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/i.test(value);
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isPublishedAt(value: unknown): value is string {
  if (typeof value !== "string" || !/^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().replace(".000Z", "Z") === value;
}

/** Validates the v1 LAN document. The GitHub variant uses the exact release asset URL instead. */
export function parseAndroidUpdateManifest(value: unknown): AndroidUpdateManifest | null {
  if (!isRecord(value) || value.protocol !== ANDROID_UPDATE_PROTOCOL || typeof value.available !== "boolean") return null;
  if (!value.available) return unavailableAndroidUpdate();
  if (value.packageName !== ANDROID_PACKAGE_NAME || !positiveInteger(value.versionCode)
      || typeof value.versionName !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value.versionName)
      || typeof value.minAppVersionCode !== "number" || !Number.isSafeInteger(value.minAppVersionCode)
      || value.minAppVersionCode < 0 || value.minAppVersionCode > value.versionCode
      || !positiveInteger(value.minSdk) || value.minSdk > 0x7fffffff
      || !positiveInteger(value.apkSize) || value.apkSize > ANDROID_UPDATE_MAX_APK_SIZE || !isSha256(value.sha256)
      || value.downloadPath !== ANDROID_UPDATE_APK_PATH
      || typeof value.releaseNotes !== "string" || value.releaseNotes.length > 20000 || !isPublishedAt(value.publishedAt)) return null;
  if (value.certificateSha256 !== undefined && !isSha256(value.certificateSha256)) return null;
  return {
    protocol: ANDROID_UPDATE_PROTOCOL,
    available: true,
    packageName: value.packageName,
    versionCode: value.versionCode,
    versionName: value.versionName,
    minAppVersionCode: value.minAppVersionCode,
    minSdk: value.minSdk,
    apkSize: value.apkSize,
    sha256: value.sha256.toLowerCase(),
    certificateSha256: value.certificateSha256?.toLowerCase(),
    downloadPath: value.downloadPath,
    releaseNotes: value.releaseNotes,
    publishedAt: value.publishedAt,
  };
}

function safeFixedFile(root: string, name: typeof ANDROID_UPDATE_APK_NAME | typeof ANDROID_UPDATE_MANIFEST_NAME): string {
  if (!isAbsolute(root) || !lstatSync(root).isDirectory()) throw new Error("invalid update directory");
  const rootPath = realpathSync(root);
  if (relative(realpathSync(dirname(root)), rootPath) !== basename(root)) throw new Error("invalid update directory");
  const candidate = join(rootPath, name);
  if (!lstatSync(candidate).isFile() || realpathSync(candidate) !== candidate) throw new Error("invalid update file");
  return candidate;
}

function openRegularFile(path: string): { fd: number; size: number } {
  const before = lstatSync(path);
  if (!before.isFile() || realpathSync(path) !== path) throw new Error("invalid update file");
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const open = fstatSync(fd), after = lstatSync(path);
    if (!open.isFile() || !after.isFile() || realpathSync(path) !== path
        || open.dev !== before.dev || open.ino !== before.ino || open.dev !== after.dev || open.ino !== after.ino)
      throw new Error("invalid update file");
    return { fd, size: open.size };
  } catch (error) { closeSync(fd); throw error; }
}

/** Reads only the two fixed packaged files and degrades to available:false on any packaging defect. */
export function readAndroidUpdateFiles(root: string): AndroidUpdateFiles {
  const fallback = { apkPath: null, manifest: unavailableAndroidUpdate() };
  try {
    const { fd, size } = openRegularFile(safeFixedFile(root, ANDROID_UPDATE_MANIFEST_NAME));
    let parsed: AndroidUpdateManifest | null;
    try {
      if (size > 256 * 1024) return fallback;
      const json = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(fd));
      parsed = parseAndroidUpdateManifest(JSON.parse(json));
    } finally { closeSync(fd); }
    if (!parsed?.available) return fallback;
    const apkPath = safeFixedFile(root, ANDROID_UPDATE_APK_NAME);
    if (lstatSync(apkPath).size !== parsed.apkSize) return fallback;
    return { apkPath, manifest: parsed };
  } catch { return fallback; }
}

export function parseSingleRange(value: string | undefined, size: number): SingleRange | null | "invalid" {
  if (value === undefined) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim());
  if (!match || !match[1] && !match[2] || !Number.isSafeInteger(size) || size < 0) return "invalid";
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0 || size === 0) return "invalid";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  if (!Number.isSafeInteger(start) || start >= size) return "invalid";
  const requestedEnd = match[2] === "" ? size - 1 : Number(match[2]);
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) return "invalid";
  return { start, end: Math.min(requestedEnd, size - 1) };
}

export function isAuthorizedAndroidUpdateRequest(method: string | undefined, requestOrigin: string | undefined, url: URL | null, origin: string | null, pairingToken: string): boolean {
  return method === "GET" && origin !== null && url !== null
    && url.searchParams.getAll("t").length === 1 && url.searchParams.get("t") === pairingToken
    && (requestOrigin === undefined || requestOrigin === origin);
}

export function androidUpdateRoot(appPath: string, isPackaged: boolean, resourcesPath: string): string {
  return isPackaged ? join(resourcesPath, "android") : join(appPath, "resources", "android");
}

export function contentDispositionVersion(versionName: string): string {
  const safe = versionName.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80) || "latest";
  return `attachment; filename="Qingshuo-Android-${safe}.apk"`;
}

const UPDATE_HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };

function sendManifest(res: ServerResponse, manifest = unavailableAndroidUpdate()): void {
  const body = Buffer.from(JSON.stringify(manifest));
  res.writeHead(200, { ...UPDATE_HEADERS, "content-type": "application/json; charset=utf-8", "content-length": body.length });
  res.end(body);
}

/** Handles only the two fixed update routes; caller retains its existing phone and WS routing. */
export function handleAndroidUpdate(req: IncomingMessage, res: ServerResponse, url: URL | null,
  allowedOrigin: string | null, pairingToken: string, resources: () => string): boolean {
  if (!url || (url.pathname !== ANDROID_UPDATE_MANIFEST_PATH && url.pathname !== ANDROID_UPDATE_APK_PATH)) return false;
  if (req.url?.split("?", 1)[0] !== url.pathname
      || !isAuthorizedAndroidUpdateRequest(req.method, req.headers.origin, url, allowedOrigin, pairingToken)) {
    res.writeHead(403, { ...UPDATE_HEADERS, "content-length": 0 }); res.end(); return true;
  }
  let files: AndroidUpdateFiles;
  try { files = readAndroidUpdateFiles(resources()); }
  catch { sendManifest(res); return true; }
  if (url.pathname === ANDROID_UPDATE_MANIFEST_PATH || !files.apkPath || !files.manifest.available) {
    sendManifest(res, files.manifest); return true;
  }
  const size = files.manifest.apkSize;
  const range = parseSingleRange(req.headers.range, size);
  if (range === "invalid") {
    res.writeHead(416, { ...UPDATE_HEADERS, "accept-ranges": "bytes", "content-range": `bytes */${size}`, "content-length": 0 });
    res.end(); return true;
  }
  let file: { fd: number; size: number };
  try { file = openRegularFile(files.apkPath); }
  catch { sendManifest(res); return true; }
  if (file.size !== size) { closeSync(file.fd); sendManifest(res); return true; }
  const { start, end } = range ?? { start: 0, end: size - 1 };
  const headers: Record<string, string | number> = {
    ...UPDATE_HEADERS,
    "content-type": "application/vnd.android.package-archive",
    "content-length": end - start + 1,
    "accept-ranges": "bytes",
    "content-disposition": contentDispositionVersion(files.manifest.versionName),
    etag: `"${files.manifest.sha256}"`,
  };
  if (range) headers["content-range"] = `bytes ${start}-${end}/${size}`;
  const stream = createReadStream(files.apkPath, { fd: file.fd, start, end });
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  res.writeHead(range ? 206 : 200, headers);
  stream.pipe(res);
  return true;
}
