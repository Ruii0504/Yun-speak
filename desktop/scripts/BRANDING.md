# 桌面图标与品牌程序

最终包已使用源码负责人验收通过的 out 完成包装，并通过隔离的真实进程品牌 smoke。启动指针指向 runtime-20261104110854286/win-unpacked/Qingshuo.exe，最终结果见 build/brand-verification/final-build.json。

唯一权威资产是 src/renderer/src/assets/logo.svg（160 × 160 的白底深蓝声纹）。生成器直接渲染此 SVG，不重画、不改色。源 SHA-256 及每份输出哈希记录在 build/icon-manifest.json。

## 生成图标

已有 sharp 时运行 npm run icons。也可用已有模块：

    node scripts/generate-app-icons.cjs --sharp <本机已有的 sharp 模块目录>

或 build/make-icon.ps1 -SharpModule <已有模块目录>。脚本不安装或下载依赖。
输出为 build/icon.png、icon.ico、icon.icns、tray-icon.png、tray-icon@2x.png。ICO 含 16/20/24/32/40/48/64/96/128/256 共 10 个尺寸；PNG 为 1024。Mac 资产已生成，本机未验证 macOS 打包。

## 主进程接入

src/main/app-icon.ts 是独立 CommonJS helper scripts/app-icon.cjs 的类型适配层。windows.ts 已使用 getAppIcon()/PRODUCT_NAME。index.ts 已由源码负责人完成整合，无需再手工套用补丁。

    import { initializeAppIcon, getTrayIcon, PRODUCT_NAME } from './app-icon';
    initializeAppIcon(); // log.initialize() 前；创建任何窗口前
    // trayIcon() 返回 getTrayIcon()
    // 托盘 tooltip、错误框标题使用 PRODUCT_NAME

initializeAppIcon() 幂等。在 Windows 设置 com.qingshuo.desktop，并为新建窗口设置原生图标及窗口 AppUserModelID。打包入口 scripts/launch-qingshuo.cjs 也会初始化 helper，源入口与打包入口不会重复注册监听。

appId 为 com.qingshuo.desktop（见 scripts/app-icon.cjs），不再沿用上游 appId；作者署名、版权、产品 MIT 许可证及 Electron/Chromium 许可证保持不变。开机自启注册表值名已改为 Qingshuo（`src/main/index.ts` 与 `build/uninstaller.nsh` 两处字面一致）；升级用户的注册表里可能残留旧品牌名对应的值，需手动清理，源码不再保留旧名。

## 最终包装：等待源码负责人确认后运行

源码负责人完成 npm run typecheck、npm run test、npm run build 后：

    npm run pack:brand -- --from-out

此模式复制已验证的 out 到本次独立暂存目录后包装，不重新编译源码，不改 out。npm run pack:brand（不带参数）则会先编译到 build/brand-out。两种模式均只使用现有 node_modules/electron/dist，不下载运行时、不发布。每次输出到 build/brand/runtime-<时间>/win-unpacked，成功后更新 build/brand/current-exe.txt，避免覆盖正在使用的 exe。目标为可运行的目录版，必须保留同目录的 DLL/resources/locales，不能只拷走 exe。未生成或验证 NSIS 安装包。

启动轻说.cmd 读取成功构建的指针并直接启动 Qingshuo.exe；也兼容 release/win-unpacked/Qingshuo.exe。缺失时提示构建，不回退 electron.exe。启动脚本延续 voice/.qingshuo-data，直接 exe/快捷方式可用 --qingshuo-user-data-dir=<路径> 指定配置目录。

## 验证

    node scripts/verify-app-icons.cjs
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-native-icons.ps1

前者核对权威 SVG/输出哈希、ICO 帧、exe 内嵌图标逐帧、版本品牌、打包入口与许可证。后者在 build/brand/轻说.lnk 创建真实快捷方式，显式设置 IconLocation 与 AppUserModelID，读取 Windows Shell 图标，再启动独立 profile 的验证进程，从该进程获取主窗口图标和窗口 AppUserModelID，完成后退出该新进程。快捷方式比较排除 Windows 自带箭头区域；主窗口像素比较按 GDI 导出的预乘透明度格式进行。不会关闭既有用户进程，也不修改系统桌面、开始菜单或用户固定项。

证据位于 build/brand-verification：asset-checks.json、native-icons.json、runtime.json、exe-shell-icon.png、shortcut-shell-icon.png、window-icon.png、branding-window.png。验证数据与日志也留在此目录内。

最终包的两项验证均已通过，ASAR 内全部 16 个 out 文件与用户已通过验收的构建逐字节一致。品牌 smoke 窗口全部隐藏且不抢焦点，禁用外网请求，并仅在验证进程内阻止全局键盘钩子、开机自启/注册表写入。已有用户实例保持原样，其旧窗口图标需要用户退出旧实例并从新入口启动后才会更新。
