# Logo 方案归档

这是 2026-10-27 的六套 logo 方案，整个目录由仓库外 `qingsay-logo-options/` 复制而来，原件保留。

- `04-voice-grid.png` 是用户选定的项目图标；实际核对 PNG IHDR 为 512×512、8 位 RGBA。
- `render.cjs` 是生成脚本；`check-small.cjs` 是小尺寸检查脚本，`render-info.json` 保存生成信息。
- 六张方案图与拼版总览均按原文件名保留。
- 当前 `desktop/build/icon.png` 是 2026-11-04 的另一套品牌图标，与本目录不同；本轮没有替换构建图标。

## 本地重跑

脚本通过 Node.js 的标准模块解析加载 `sharp` 与 `@napi-rs/canvas`，不再绑定某台电脑的缓存目录。可安装在本目录的 `node_modules/`（已忽略）：

```powershell
npm install --prefix logos --no-save --package-lock=false sharp@0.35.5 @napi-rs/canvas@0.1.100
node logos/render.cjs <输出目录>
node logos/check-small.cjs <输出目录>
```

命令从仓库根目录运行；将 `<输出目录>` 替换为本机临时目录。省略目录时仍使用 `logos/`，会覆盖同名生成图片；验收时应显式指定仓库外目录以保留原始归档。已有依赖也可通过标准 `NODE_PATH` 提供。Windows 字体目录通过 `WINDIR` / `SystemRoot` 解析。
