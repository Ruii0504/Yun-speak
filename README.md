# 轻说 / Qingshuo

轻说是 Windows 桌面语音听写工具。把光标放在输入框，按住听写热键说话，松开后将识别结果插入光标处。可以使用电脑麦克风，也可以让同一局域网内的 Android 手机充当麦克风。

## Windows 安装（x64）

1. 在 [GitHub Releases](https://github.com/Ruii0504/Yun-speak/releases) 找到应用版本 **v1.0.0**，下载 `Qingshuo-Setup-1.0.0.exe` 和 `SHA256SUMS.txt`。`models-v1` 是离线模型，不是安装包。
2. 在下载目录打开 PowerShell，运行以下命令。将输出与清单中同名文件的哈希逐位比对（不区分大小写）；不一致时不要运行。此安装包未做代码签名，请确认下载来源。

   ```powershell
   Get-FileHash .\Qingshuo-Setup-1.0.0.exe -Algorithm SHA256
   Get-Content .\SHA256SUMS.txt
   ```

3. 运行安装包，打开轻说，在设置中选择输入设备和识别服务。离线识别需要另行下载模型；云端识别与可选的智能润色使用你配置的服务，可能传输音频或文本并产生费用。

## 录音与诊断

- 电脑端固定使用自适应音频处理。正常说话、轻声和气声使用同一条处理链路，无需切换轻声模式。首页的「智能润色」只控制识别后的文字处理。
- 手机输入：在「设置 → 音频」开启手机麦克风，用 [Android 客户端](android/README.md) 扫码配对。手机请求关闭回声消除、降噪和自动增益，采集并传送原始 PCM；自适应处理和识别由电脑统一负责。不要公开配对二维码。
- 排查识别问题时，从首页「识别问题诊断」进入，按提示采集、回放或导出。记录保存在 `userData\recognition-diagnostics`，安装版默认通常为 `%APPDATA%\轻说\recognition-diagnostics`，指定其他用户数据目录时随之改变。最多 **40 条、7 天、100 MiB**，过期或超限时清理旧记录。
- 手动导出默认保存到系统「文档」下的 `轻说诊断导出`，可更改位置。导出副本不随原记录自动清理，分享前请检查其中的录音和文本。

## 应用内更新

在「关于」检查更新。轻说按版本号选择最高的正式应用 Release（`vX.Y.Z` 或 `X.Y.Z`），跳过草稿、预发布和 `models-v1` 等非应用标签。只有比本机更新的版本才会提示；没有应用 Release 时视为无更新。

Windows 更新器只接受与版本对应的 `Qingshuo-Setup-<版本>.exe`。优先使用 GitHub 资产摘要，缺失时读取 `SHA256SUMS.txt`；没有可用的 SHA-256 时不提供应用内安装，校验失败也不会执行安装包。

## 开发与构建

建议使用 Node.js 22（与 CI 一致）和 npm。在仓库根目录运行：

```powershell
cd desktop
npm ci
npm run dev         # 开发模式；退出后再执行下面的检查
npm run typecheck
npm test
npm run build       # 编译主进程、预加载脚本和界面至 out/
npm run pack -- --publish never  # 重新编译并生成 Windows x64 NSIS 安装包
npm run sums        # 生成 release/SHA256SUMS.txt
```

- **发布安装包**：打包可能下载 Electron、NSIS 等工具。生成清单前确认 `desktop/release/` 中没有其他版本或其他平台的安装产物。`v1.0.0` 只上传上述安装包与校验清单，不上传 `.blockmap`、目录版或便携版。模型保留在独立的 [models-v1](https://github.com/Ruii0504/Yun-speak/releases/tag/models-v1)。
- **本地目录版**：在 `desktop/` 运行 `npm run pack:brand`，使用已安装的 Electron，构建至 `build/brand/runtime-<时间戳>/win-unpacked/`。仓库根目录和 `desktop/build/brand/` 下各生成一个 `轻说.lnk`，均指向仓库根目录下的 `app\Qingshuo.exe`。`app` 是目录联接（junction），指向当前 runtime 下的 `win-unpacked/`。请保留完整运行目录。
- **旧目录清理**：目录版发布成功后默认只留最新一版，并保护 `current-exe.txt` 和 `app` 指向的版本。旧程序被占用、不可写或清理失败时只输出警告，不中断已完成的打包。关闭旧进程后，可在 `desktop/` 先运行 `node scripts/prune-runtimes.cjs --dry-run`，核对后再用 `--yes` 确认删除。

## 仓库结构

| 目录 | 用途 |
| --- | --- |
| [desktop/](desktop/README.md) | Electron 主进程、预加载、React 界面、测试和打包脚本 |
| [android/](android/README.md) | Android 手机麦克风客户端与构建说明 |
| [relay/](relay/README.md) | 共享手机采集页、中继服务及测试 |
| [tools/quiet-lab/](tools/quiet-lab/README.md) | 本地音频对照评测工具，不改变应用默认处理方式 |
| [logos/](logos/README.md) | 图标设计素材 |

本机设置、录音、诊断导出、日志、证书和构建产物不应提交。参与开发请阅读 [贡献指南](CONTRIBUTING.md) 和 [免责声明](DISCLAIMER.md)。

## 许可证

本项目基于 SpeakType（MIT）修改，原始版权与许可见 [LICENSE](LICENSE)。

Copyright (c) 2026 wookat (SpeakType contributors)
