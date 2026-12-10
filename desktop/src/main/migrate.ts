import { app } from "electron";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import log from "electron-log/main.js";

/** 主配置文件名。读取路径只有这一个名字，不做新旧双读。 */
export const CONFIG_FILE_NAME = "qingshuo.json";
/** 品牌更名前的配置文件；只在迁移时读一次，之后不再参与读取 */
export const LEGACY_CONFIG_FILE_NAME = "speaktype.json";
/** 迁移探测过的一次性标记：成功和失败都写，避免每次启动重复解析旧文件 */
export const CONFIG_MIGRATION_MARKER = "qingshuo-config-migrated.json";
/** 便携版数据目录名（exe 同级） */
export const PORTABLE_DATA_DIR = "Qingshuo-data";
/** 品牌更名前的便携数据目录名；只在启动时并入新名字，之后不再使用 */
export const LEGACY_PORTABLE_DATA_DIR = "SpeakType-data";

/**
 * 绿色免安装版：electron-builder 的 portable 目标把程序解到临时目录运行，
 * 配置若留在 AppData 就不算“绿色”。把 userData 挪到 exe 同级的 Qingshuo-data，
 * 拷走整个文件夹即可带走全部设置、词典与历史。
 *
 * 旧版的便携目录叫 SpeakType-data：同一位置有旧目录、新目录还没建出来时整目录改名接管，
 * 老用户的配置随目录一起过来。改名失败（目录被占用、权限不足）不阻断启动——继续用旧目录，
 * 只落一条提示日志，下次启动再试；数据比目录名重要。
 */
export function usePortableUserData(): void {
  const exe = process.env["PORTABLE_EXECUTABLE_FILE"];
  if (!exe) return;
  try {
    const base = dirname(exe);
    const dir = join(base, PORTABLE_DATA_DIR);
    const legacyDir = join(base, LEGACY_PORTABLE_DATA_DIR);
    if (!existsSync(dir) && existsSync(legacyDir)) {
      try {
        renameSync(legacyDir, dir);
        log.info("portable data directory renamed", LEGACY_PORTABLE_DATA_DIR, "->", PORTABLE_DATA_DIR);
      } catch (error) {
        log.warn(
          `portable data directory rename failed; still running from ${LEGACY_PORTABLE_DATA_DIR}. ` +
            `关闭程序后可手动把该目录改名为 ${PORTABLE_DATA_DIR}。`,
          error,
        );
        mkdirSync(legacyDir, { recursive: true });
        app.setPath("userData", legacyDir);
        return;
      }
    }
    mkdirSync(dir, { recursive: true });
    app.setPath("userData", dir);
    log.info("portable mode, userData at", dir);
  } catch (error) {
    log.warn("portable userData redirect failed", error);
  }
}

/**
 * 配置文件更名：speaktype.json → qingshuo.json。
 *
 * 只复制、绝不删除或移动旧文件，失败时新文件撤回，旧文件原封不动躺在那儿可回滚。
 * 迁移成功后旧文件不参与读取：读取路径只有 qingshuo.json 一个名字，避免两套名字长期并存。
 *
 * 标记文件与配置分开的理由：解析失败时新配置文件会被主动删除，它自己承载不了“已探测过”
 * 这个状态；只有独立标记文件能同时覆盖成功与失败两条路径。失败后保留标记意味着坏配置
 * 只解析一次，之后每次启动直接走默认值，不再重复读盘。
 */
export function migrateLegacyConfigFile(): void {
  try {
    const userData = app.getPath("userData");
    const nextPath = join(userData, CONFIG_FILE_NAME);
    const legacyPath = join(userData, LEGACY_CONFIG_FILE_NAME);
    const markerPath = join(userData, CONFIG_MIGRATION_MARKER);
    if (existsSync(markerPath) || existsSync(nextPath) || !existsSync(legacyPath)) return;
    let copied = false;
    try {
      const raw = readFileSync(legacyPath, "utf8");
      JSON.parse(raw);
      copyFileSync(legacyPath, nextPath);
      copied = true;
      // 校验落盘结果，写坏了就撤回新文件，继续按默认值启动
      JSON.parse(readFileSync(nextPath, "utf8"));
      log.info("migrated config file to", CONFIG_FILE_NAME);
    } catch (error) {
      if (copied) {
        try {
          rmSync(nextPath, { force: true });
        } catch {
          /* 撤回失败也只能继续：store 的 clearInvalidConfig 会兜底重建 */
        }
      }
      log.warn("legacy config file not migrated, starting with defaults", error);
    }
    try {
      writeFileSync(markerPath, JSON.stringify({ migratedAt: new Date().toISOString(), copied }), "utf8");
    } catch {
      /* 标记写不出来只是下次多探测一次，不足以让应用起不来 */
    }
  } catch (error) {
    log.warn("config file migration failed", error);
  }
}

usePortableUserData();
migrateLegacyConfigFile();
