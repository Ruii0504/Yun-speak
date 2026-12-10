import { createServer, connect, type Server, type Socket } from "node:net";
import { app } from "electron";
import log from "electron-log/main.js";
import pkg from "../../package.json";

/**
 * 跨配置目录的双实例防护。单实例锁（requestSingleInstanceLock）按 userData 隔离，
 * 「正式版 + 绿色版/测试版」是合法并存——但全局键盘钩子是系统级的，两个实例都会
 * 响应同一次热键：一次按键两边录音、文字落两遍（真实事故见 2026-09-12 会话）。
 * 这里用固定名字的命名管道做在场探测：先到的实例持有管道并应答自身版本与配置
 * 目录，后来的实例连不上即知冲突，把「对方是谁」告诉用户，由用户决定关哪个。
 */

const PIPE_PATH = "\\\\.\\pipe\\qingshuo-instance-guard";
/**
 * 过渡用旧管道名：升级瞬间旧版本实例仍可能持有旧名（旧版只监听旧名、新版只监听新名），
 * 若新版只绑新名就会与旧版互不感知而双开抢麦克风。因此本版本同时监听新名与旧名，
 * 下个版本删除这行与 LEGACY_PIPE_PATH 的监听。
 */
const LEGACY_PIPE_PATH = "\\\\.\\pipe\\speaktype-instance-guard";
// 持有者应答窗口：后来者连上后只等这一会儿，拿不到信息也照常报警（退化为不带路径的提示）
const QUERY_TIMEOUT_MS = 1500;

export interface InstanceInfo {
  version: string;
  userDataPath: string;
}

/** 把配置路径压缩成用户可读的形式：_HOME 前缀替换为 ~，超长截中间（纯逻辑，直接单测） */
export function describeInstancePath(path: string, home: string): string {
  let out = path;
  if (home && (out === home || out.startsWith(home + "\\"))) out = "~" + out.slice(home.length);
  if (out.length > 72) out = `${out.slice(0, 36)}…${out.slice(-32)}`;
  return out;
}

function localInfo(): InstanceInfo {
  return { version: app.isPackaged ? app.getVersion() : pkg.version, userDataPath: app.getPath("userData") };
}

/** 持有者协议：任何连接进来就回一行自身信息，不等请求内容（客户端只发连接） */
function replyWithInfo(socket: Socket): void {
  try {
    socket.end(JSON.stringify(localInfo()) + "\n");
  } catch {
    // 对方过早断开：无事
  }
}

/** 尝试持有某个名字：绑定成功 = 本实例成为该名字的持有者，被占/失败 = 已有持有者 */
function holdPipe(server: Server, pipePath: string): Promise<"holding" | "taken"> {
  return new Promise((resolve) => {
    const onError = () => resolve("taken");
    server.once("error", onError);
    server.listen(pipePath, () => {
      server.removeListener("error", onError);
      // 已成为持有者，之后的管道异常（如被外部删除）只记录，不再影响判定
      server.on("error", (err) => log.warn(`instance guard: ${pipePath} listener error`, err));
      resolve("holding");
    });
  });
}

/** 连上已有持有者的管道问「对方是谁」；拿不到协议应答返回 null */
function queryHolder(pipePath: string): Promise<InstanceInfo | null> {
  return new Promise((resolve) => {
    const client = connect(pipePath);
    let buf = "";
    let settled = false;
    const done = (info: InstanceInfo | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.destroy();
      resolve(info);
    };
    const timer = setTimeout(() => done(null), QUERY_TIMEOUT_MS);
    timer.unref();
    client.once("connect", () => {
      log.info("instance guard: another instance is already running");
    });
    client.once("error", () => done(null));
    client.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      try {
        done(JSON.parse(buf.slice(0, nl)) as InstanceInfo);
      } catch {
        done(null);
      }
    });
    client.once("close", () => {
      if (!buf.includes("\n")) done(null);
    });
  });
}

/**
 * 启动在场探测。返回 null = 本实例成为持有者（无冲突）；返回对方信息 = 已有另一个
 * 实例在跑。持有者只默默应答，不主动打扰；报警是后来者的职责（正是刚制造冲突的人）。
 */
export async function startInstanceGuard(): Promise<InstanceInfo | null> {
  const primaryHolder = createServer(replyWithInfo);
  const legacyHolder = createServer(replyWithInfo);
  // 两个名字必须同时拿到才算无冲突：只拿到新名时，旧版本可能正持有旧名
  const [primary, legacy] = await Promise.all([
    holdPipe(primaryHolder, PIPE_PATH),
    holdPipe(legacyHolder, LEGACY_PIPE_PATH),
  ]);
  if (primary === "holding" && legacy === "holding") {
    log.info("instance guard: holding");
    return null;
  }
  // 冲突：交还已占到的名字，去问占用的那一边是谁（拿不到也报警，只是少了路径）
  for (const holder of [primaryHolder, legacyHolder]) holder.close();
  const occupied = primary === "taken" ? PIPE_PATH : LEGACY_PIPE_PATH;
  const info = await queryHolder(occupied);
  if (info) return info;
  // 新版名被占但对方不应答时，旧名也可能另有旧版实例：再问一次，仍无则退化为无路径提示
  if (occupied === PIPE_PATH && legacy === "taken") return (await queryHolder(LEGACY_PIPE_PATH)) ?? { version: "", userDataPath: "" };
  return { version: "", userDataPath: "" };
}
