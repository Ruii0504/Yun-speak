# 轻说 / Yun-speak：开发与交接入口

本项目基于 SpeakType（MIT）修改，原始版权与许可见 [LICENSE](LICENSE)。

> 本文依据 2026-12-08 的本地文件与脚本核对。
> `reports/` 为本机开发记录，不随公开仓库分发。
> 历史报告不是当前规范；遇到冲突先查实际源码，再记录差异。

## 1. 项目是什么

轻说是局域网手机/电脑麦克风 → Windows 桌面的语音听写工具，识别后把文本插入光标处。

- 桌面主工程采用 Electron。
- 手机端用于连接电脑并提供麦克风输入。
- 云端识别与润色依赖用户自行配置的服务，不代表本仓库提供云服务。
- 当前本地入口是仓库根目录的 `轻说.lnk`（指向稳定的 `app/Qingshuo.exe`）。

## 2. 仓库结构

```text
voice/
├─ desktop/          Electron 桌面主工程：主进程、渲染界面、测试与离线打包脚本
├─ android/          Android 手机麦克风客户端与构建说明
├─ relay/            Cloudflare Worker 中继；也保留 Node 自托管适配器
├─ docs/             项目文档；archive/ 为历史阶段归档
├─ reports/          本地验证、打包与清理证据，不应当作当前产品规范
├─ backups/          改动前的源码备份快照，已忽略，不入 Git
├─ tools/            辅助工具与 quiet-lab 评测工具
├─ logos/            2026-10-27 的六套 logo 方案及生成脚本
└─ .qingshuo-data/   本地运行时用户数据，含真实密钥、听写历史及自签证书
```

**`.qingshuo-data/` 已被 `.gitignore` 排除，绝不可提交。**

- 不要将生产用户数据复制到报告、测试夹具或源码。
- 不要在日志、截图和 Git 提交信息中打印密钥。
- `desktop/build/` 不能整体忽略：图标、安装器脚本和 macOS 权限文件属于构建输入。
- `desktop/build/brand/` 等构建子目录已忽略。
- 仓库外的 `test/` 是本机诊断数据，不属于本 Git 仓库。

## 3. 环境要求

本机实际版本：

| 工具 | 版本 |
| --- | --- |
| Node.js | 20.20.2 |
| npm | 10.8.2 |
| Python | 3.12.10 |
| 桌面平台 | Windows |

- 上述是本机核对值，不是声明其他版本一定不兼容。
- Android 端需要 JDK 17 与 Android SDK。
- 本轮已清理 Android 本地工具链、Gradle 缓存及构建产物。
- 重建方式见 [android/README.md](android/README.md)；离线环境不保证能重新下载工具链。
- CI 配置使用 Node 22，与本机版本不同，见第 8 节。
- 本轮保留 `desktop/node_modules/` 和 `relay/node_modules/`，供后续离线检查使用。

## 4. 怎么跑起来

从仓库根目录执行：

```sh
cd desktop
npm ci
npm run dev
```

- 命令由 `desktop/package.json` 核对，`dev` 对应 `electron-vite dev`。
- `npm ci` 是新接手环境的依赖安装步骤，需要可用依赖来源。
- 本轮禁止联网，未执行 `npm ci` 或实际启动验收。
- 已有离线依赖时不要为了例行检查重新安装。
- 手机与电脑需要能互通的局域网。
- Android 使用方式见 [android/README.md](android/README.md)。
- 配对链接含证书指纹，请勿分享给他人。

## 5. 怎么打包

**Windows 本地交付只走 `npm run pack:brand`。**

```sh
cd desktop
npm run pack:brand
```

- 实现位于 `desktop/scripts/pack-brand.cjs`。
- 使用已安装的 `node_modules/electron/dist`，不下载 Electron/签名工具。
- 离线前提是本地 Electron、构建依赖与必要图标完整。
- 脚本编译到 `desktop/build/brand-out/`。
- 输出目录：`desktop/build/brand/runtime-<时间戳>/win-unpacked/`。
- 主程序：`desktop/build/brand/runtime-<时间戳>/win-unpacked/Qingshuo.exe`。
- 成功后自动更新 `build/brand/current-exe.txt` 与项目快捷方式。
- `pack:brand` 明确使用目录目标并设置 `publish: 'never'`。

**不要使用 `npm run pack` 或 `npm run pack:dir` 作为离线交付流程。**

`pack` 使用 electron-builder 的默认 Windows 目标，可能下载 NSIS；离线环境会失败。
`pack:dir` 虽是目录目标、通常不生成 NSIS 安装器，但没有 `pack:brand` 的本地运行时与禁下载保障，仍可能下载 Electron 或构建辅助工具。
“`pack:dir` 必定下载 NSIS”未由当前脚本证实，因此不作此断言。
本轮没有运行任何打包命令。

## 6. 怎么启动 / 怎么回退

- 双击仓库根目录 `轻说.lnk` 即当前版本；固定入口是 `app/Qingshuo.exe`。
- `app/` 是目录联接，指向当前 runtime 的完整 `win-unpacked/`；不要只复制 exe 或删除同级 DLL/resources。
- 双击 `轻说-上一版.lnk` / `轻说-上上版.lnk` 可临时运行第 2 / 第 3 新版本。
- 要把某个保留版本设为当前，先退出应用，然后在仓库根运行：

```powershell
node desktop/scripts/switch-runtime.cjs --to runtime-<ts>
```

脚本更新联接与 `current-exe.txt`；`轻说.lnk` 指向稳定入口，自动跟随。真实 `app/` 目录会被拒绝，绝不递归删除。
所有新快捷方式均无数据目录参数，不改变既有 userData 与迁移语义。
打包使用离线 `npm run pack:brand`，保留版本仅列出清理建议，不自动删除。
清理前检查列表：`node desktop/scripts/prune-runtimes.cjs --dry-run`；确认后运行 `node desktop/scripts/prune-runtimes.cjs --yes`（默认保留最新 3 个，支持 `--keep N`）。当前联接和指针指向的版本始终受到保护。
诊断主按钮一键导出至设置的固定目录（默认系统 Documents 下的“轻说诊断导出”），成功后显示完整路径；“更改导出目录”单独选择并保存位置。

## 7. 数据目录在哪

品牌入口 `desktop/scripts/launch-qingshuo.cjs:10-16` 的实际选择顺序：

1. `--qingshuo-user-data-dir=` 参数。
2. `QINGSHUO_USER_DATA_DIR` 环境变量。
3. 非打包状态下，该脚本计算 `../../.qingshuo-data`，实际为 **仓库根目录 `.qingshuo-data`**。
4. 打包且未显式指定时，由 Electron 默认 `userData` 决定；应用名为轻说，对应通常的 `%APPDATA%\轻说`。

**“开发态固定用 `desktop/.qingshuo-data`”未核实，且与上述品牌脚本不符。**
`npm run dev` 使用 electron-vite 主入口，不应直接套用品牌启动脚本的数据重定向结论。
本轮不启动开发态以免写入用户数据；开发态实际默认位置需后续独立确认。

另见 `desktop/src/main/migrate.ts`：

- `PORTABLE_EXECUTABLE_FILE` 可触发便携模式，将目录重定向到 exe 同级 `Qingshuo-data`；启动时若该位置只有旧名 `SpeakType-data` 且新目录尚不存在，会整目录改名接管，老配置一并带走（改名失败则继续用旧目录并在日志提示手动改名，不阻断启动）。
- 旧配置迁移在主入口加载时执行；这属于额外例外，不要假定四级顺序覆盖所有模式。
- 配置存取见 `desktop/src/main/store.ts`，使用 `app.getPath("userData")`。
- 旧 `.cmd` 兜底入口显式指向仓库根 `.qingshuo-data`；新快捷方式不传该参数，打包态默认 `%APPDATA%\轻说`，不迁移、不读取旧数据。

## 8. 测试

在 `desktop/` 中运行：

```sh
npm run typecheck
npx vitest run
```

- `typecheck` 为 `tsc --noEmit -p tsconfig.json`。
- 当前实际保留 44 个 `*.test.ts`、3 个 `*.test.tsx`，合计 47 个测试文件。
- **测试源码不要删**；它们不是运行时导出的诊断数据。
- 2026-12-08 既有报告记录：47 文件 / 1130 项测试通过。
- 证据：`reports/2026-12-08-pre-pack-validation/REPORT.md`（仅本机保留，不随公开仓库分发）。
- 本轮未重新运行测试，1130 是已核对的既有报告结果，不是本轮新结果。
- `.github/workflows/ci.yml` 只配置 desktop 作业。
- CI 使用 Node 22，执行依赖安装、typecheck、test 与 build。
- CI 不覆盖 Android 构建、真实手机麦克风或 Windows 光标落字验收。

## 9. 已知的坑 / 注意事项

- 当前生产密钥位于 `.qingshuo-data/qingshuo.json`，不得加入 Git。
- 暂存文本扫描未发现疑似硬编码 API 密钥；这是静态启发式检查，不代表全面安全审计。
- 当前保留版单个 exe 为 239,008,768 字节，约 239 MB，超 GitHub 100 MB 文件限制。
- `desktop/build/brand/` 已忽略，当前交付仅使用本地构建，不提交可执行产物。
- `启动轻说.cmd` 的 `desktop\release\win-unpacked` 回退分支当前是死代码：该目录不存在。
- `quietProcessing` 默认是 `highpass-fixed` + 16 dB 固定增益。
- 默认值证据：`desktop/src/main/quiet-audio.ts:7-8`；应用内「诊断」页可查看诊断。
- 手机采集的增益与桌面轻声增益是不同设置，不能混为一谈。
- 历史文档已移到 `docs/archive/`；其他旧文档可能仍引用已删除的仓库外测试数据。
- `启动气声评测.cmd` 当前引用根目录 `tools/quiet-lab/server.cjs`，而实际工具在 `voice/tools/`，需后续修正；本轮未改。
- 清理后构建产物无法靠 Git 恢复，三个保留版本和源码才是回退依据。

## 10. 给下一个 AI 的提示

- 改动前先复制相关原文件到 `backups/<日期>-<原因>/`，不要覆盖既有备份。
- 默认验证只跑 `npm run typecheck` 与 `npx vitest run`；运行目录为 `desktop/`。
- 离线环境不得擅自安装依赖、联网下载或切换打包路线。
- 获得打包授权后只走 `npm run pack:brand`。
- 本轮的整理任务不授权修改任何 `.ts/.tsx/.cjs/.js` 内容。
- `.qingshuo-data/` 是生产数据，不可清理、覆盖、打印或提交。
- UI 文案必须五语言齐全，实际键为 `zh-CN` / `zh-TW` / `en` / `ja` / `ko`。
- `en-US` 是地区语言标签示例，不是本项目当前的字典键。
- 实际渲染端入口是 `desktop/src/renderer/src/i18n.ts`，不是 `i18n/` 目录。
- 共享字典见 `desktop/src/shared/i18n.ts`，类型见 `desktop/src/shared/types.ts:6`。
- `Diagnosis.tsx` 不允许残留中文字符串字面量（注释除外）。
- 自查命令如下；命中后人工区分注释与 UI 字符串，不要机械删除中文注释。

```sh
rg -n --pcre2 "\p{Han}" desktop/src/renderer/src/pages/Diagnosis.tsx
```

- 下次修改启动结构后同步本文第 6、7 节及相关快捷方式说明。
- 当前清理证据见 `reports/2026-12-08-cleanup/REPORT.md`（仅本机保留，不随公开仓库分发）。
