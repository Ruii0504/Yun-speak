# 轻说桌面版（Windows x64）

安装、数据目录、更新规则和打包说明见[根 README](../README.md)。本项目基于 SpeakType（MIT）修改，原始版权与许可见 [LICENSE](../LICENSE)。

- `src/main/`：热键、听写编排、识别与润色、自动落字、本地诊断和应用内更新。
- `src/preload/`：渲染层 API 和电脑录音桥接。
- `src/renderer/`：主窗口、录音悬浮条、提示与隐藏录音页。
- `src/shared/`：共享类型、识别配置、诊断约束和语言资源。
- `scripts/`：构建工具和[本地目录版说明](scripts/BRANDING.md)。`resources/whisper/` 是离线引擎运行文件，不是模型。

电脑麦克风和手机原始 PCM 均由电脑端自适应处理，不需要手动选择轻声模式。可以在设置中修改热键和输入设备。智能润色是可选的文字处理步骤。

在本目录使用 Node.js 22 和 npm：

```powershell
npm ci
npm run dev
npm run typecheck
npm test
npm run build
npm run pack -- --publish never
npm run sums
```
