# 轻说手机麦克风 Android 1.0.0

Android 生产入口为同一局域网配对。首页直接提供**内置二维码扫描**、**手动完整链接**、**已配对电脑重试连接**及**换电脑/清除配对**，没有公网服务配置入口。录音与转写状态仍复用电脑 HTTPS 提供的 `phonePage`，音频仍来自 WebView 的 `getUserMedia`，未改为原生 AudioRecord。

应用 ID / namespace 为 `com.qingshuo.mic`；当前 `versionCode=13`，`versionName=1.0.0`。目标设备为荣耀 90 Pro / Android 15；本工程保留 `minSdk=24 / compileSdk=34 / targetSdk=34`。构建和主机测试不代表真机兼容性已通过。

## 1.0.0 发布、签名与应用内更新

- 首次从旧版 `versionCode=12`（`0.18.2-lan`）升级到 `versionCode=13`（`1.0.0`）时，需使用同一发布签名手动覆盖安装；不要先卸载旧版，否则会清除配对设置。以后升级必须继续使用同一签名且 `versionCode` 严格递增。
- 发布前用 Android Studio/Gradle 以同一发布 keystore 构建，确认包名为 `com.qingshuo.mic`、版本号与 `android/app/build.gradle.kts` 一致，并计算 APK 签名证书 DER 的 SHA-256。环境变量 `QINGSHUO_KEYSTORE`、`QINGSHUO_KEYSTORE_PASSWORD`、`QINGSHUO_KEY_ALIAS`、`QINGSHUO_KEY_PASSWORD` 只在本机/CI 密钥环境中使用，不写入仓库、日志或清单。
- 电脑端局域网更新文件固定为 `desktop/resources/android/update.json` 与 `desktop/resources/android/qingshuo-mic.apk`。没有 APK 时保留 `{"protocol":1,"available":false}`；APK 不入库。`npm run pack:brand` 会把存在的固定文件放进桌面运行包的 `resources/android/`。公共中转服务不托管 APK，PC 自身的自动更新不经这些接口。
- 发版步骤：修改 `versionCode/versionName` → 用同一签名构建 → 用 `apksigner verify --print-certs` 等工具核对 APK 的包名、版本及签名指纹（包名和版本可用 `aapt2 dump badging`）→ 计算 APK 文件的字节数和 SHA-256，填入清单 → 替换电脑端两个固定文件 → 执行 `npm run pack:brand`。GitHub 备用源使用正式 `vX.Y.Z` Release，同时上传 `Qingshuo-Android-X.Y.Z.apk`、`Qingshuo-Android-update.json` 并更新 `SHA256SUMS.txt`；标签和清单 `versionName` 必须对应。
- 首页底部可手动检查；已配对并回到首页时可静默检查。优先使用电脑 HTTPS 中继；本轮电脑明确返回 `{"protocol":1,"available":false}` 时显示「暂无可用更新」，不查询 GitHub。未配对（仅手动检查）、电脑不可达或清单检查失败时，才使用有资格的 GitHub 备用源。静默检查单独计算当前配对电脑和 GitHub 的 24 小时冷却：已配对电脑正常完成检查后处于冷却时，静默检查跳过且不转查 GitHub；只有完成的来源记时，失败、取消不记时。手动检查不受冷却限制；清除配对不清除 GitHub 检查记录。GitHub 使用系统 TLS，只接受本仓库正式发布的两个匹配资源；资源下载至允许的 GitHub 发布 CDN 最多跟随一次 HTTPS 跳转。
- 发现更新只提示，不自动下载或安装。下载或续传前重新选择有效的局域网网络、核对当前配对并重取相同来源的清单。GitHub 下载遇到网络错误或不可恢复响应时回到「重新检查更新」，解除对旧版本的绑定；未被判定损坏的 `.part` 可保留，只有重新确认的清单 SHA-256 一致才续传。清单变化或响应不匹配时也回到重新检查更新。返回首页后仍需用户主动下载。
- 下载完和每次调起系统安装器前，都在后台依次复核长度、SHA-256、包名、版本名及递增版本号、当前签名集合与清单证书指纹（如提供）。Activity 重建保留清单校验依据；无法恢复时必须重取可信清单且匹配本地 APK，否则不安装。Android 8.0 及以上首次可能需要前往系统设置授权；回到前台首页后再校验，由系统安装器让用户确认。录音中、加载录音页或连接录音页时不检查、下载或弹安装窗口，不销毁录音页。

### 更新清单 v1

`available:false` 只需 `protocol` 和 `available`。`available:true` 需要下列字段（只有 `certificateSha256` 可省略，推荐填写）：

| 字段 | 约束 |
| --- | --- |
| `protocol` / `available` | 整数 `1` / 布尔 `true` |
| `packageName` | 固定 `com.qingshuo.mic` |
| `versionCode` / `versionName` | 正整数 / 发布版本文字；GitHub 清单用 `X.Y.Z` |
| `minAppVersionCode` / `minSdk` | 整数，分别为允许内更的最低已安装版本（可用 `0`）和 APK 支持的最低 Android API 级别 |
| `apkSize` / `sha256` | APK 的精确字节数（上限 200 MiB）/ APK 文件的 64 位十六进制 SHA-256 |
| `certificateSha256` | 签名证书 DER 的 64 位十六进制 SHA-256；即使省略仍要求与当前安装的完整签名集合一致 |
| `downloadPath` | 局域网固定 `/android-update/qingshuo-mic.apk`（不得写配对令牌）；GitHub 填同一 Release 中 APK 的 `browser_download_url`，不要填带签名的临时 CDN URL |
| `releaseNotes` / `publishedAt` | 更新说明（可为空字符串）/ UTC 时间 `YYYY-MM-DDTHH:mm:ssZ` |

### 应用内更新验收（需 Android Studio / 真机）

1. 用同一发布签名准备当前包和更高 `versionCode` 的测试包。配对后先让电脑返回 `available:false`，核对首页提示且本轮没有 GitHub 请求；再测试未配对时手动检查、断开电脑或返回无效清单时使用正式 GitHub 备用源。
2. 分别预置最近完成的 LAN / GitHub 检查，验证只冷却对应来源；网络错误与取消不记成功，清除配对不影响 GitHub 冷却。手动检查始终可用。
3. 下载中取消、退后台及切换 Wi-Fi，确认不会后台续传；同清单重新连接并主动继续时可收到 `206`，清单变更或配对失效时回到「重新检查更新」，新 SHA-256 不复用旧片段。
4. 下载后分别测试旋转或重建 Activity、拒绝再允许未知来源授权、在授权页返回前替换/截断应用私有 APK、以及原始清单恢复失败；变更后的 APK 不得进入安装器，高版本、匹配签名的完整包才可进入系统确认。取消安装、成功安装都只保护本次首页的结果提示；正常离开再返回后不因旧提示拦住静默检查。
5. 加载或打开连接的录音页（含录音中），验证没有更新请求、下载、安装窗口或更新逻辑导致的断开；退出录音页后才允许首页检查。

有普通 JDK 时，可在 `android/` 运行纯 Java 的来源优先级和冷却测试（无需 Android SDK，不验证安装器或真机流程）：

```powershell
$classes = Join-Path ([IO.Path]::GetTempPath()) ('qingshuo-update-policy-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $classes | Out-Null
javac -d $classes app/src/main/java/com/qingshuo/mic/UpdateSourceSelection.java tools/tests/UpdateSourceSelectionTest.java
if ($LASTEXITCODE -eq 0) { java -cp $classes com.qingshuo.mic.UpdateSourceSelectionTest }
```

## 使用

1. 手机与电脑连接同一 Wi-Fi / 有线局域网，电脑开启「手机当麦克风」。手机扫描电脑的局域网配对二维码，或粘贴完整链接。
2. 首次主动配对/连接时，在校验链接格式和实际网段之后申请原生麦克风权限。授权成功、应用恢复焦点后重新检查网络并连接；授权不会开始录音，也不会重放授权前的按压。拒绝授权时停留首页；永久拒绝需要在系统设置开启权限。
3. 应用校验证书指纹并成功获取页面后，才保存本机配对信息。下次打开首页可点击「重试连接已配对电脑」。失败时保留原配对，换电脑验证成功后替换。
4. 连接后按住页面按钮说话、松手提交。录音、音频提交和电脑文字处理是不同阶段，以电脑回传状态为准。
5. 失焦、切后台、返回首页、换电脑或网络离开原网段都会释放页面和连接；如果仍在录音，会取消该次采集。已提交且电脑已接受 stop 的录音不会因此撤回，仍可能在电脑上完成处理。回到应用后需要显式点击重试；前台普通断线由共享页面重试策略处理。后台/退出期间不继续收音。

二维码严格使用：

```text
https://<RFC1918 IPv4>:<1..65535>/?t=<32hex>#fp=<64hex SHA256 of leaf certificate DER>
```

- 保留完整 token（不改变大小写），指纹归一化为小写。必须显式端口、根路径 `/`、唯一 `t` 查询字段、唯一 `fp` 片段。
- 拒绝公网地址、域名、非 HTTPS、IPv6、用户名密码、其他路径、额外参数、编码绕过及非规范 IPv4。
- 除 RFC1918 范围外，还检查实际 Wi-Fi / 以太网接口 IPv4 前缀；拒绝不同网段、本机地址及普通子网的网络/广播地址。绑定所选 Android `Network` 的 socketFactory，不依赖 DNS 或代理。
- token 到期、电脑重启换证书/端口或网络地址变化后，应按电脑当前二维码重新配对。持有配对链接的人具有该配对权限，勿公开链接。

## 信任与桥接边界

`MainActivity` 是唯一生产 launcher。旧公网入口已删除；现有生产流程仅使用局域网配对与固定本地页面。

1. `PinnedLanClient` 用每配对独立的 OkHttp 4.12.0 客户端获取 `GET /?t=token`。`fp` 从不发给 HTTP 页面；不跟随重定向，要求 200 / text/html，并限制为 2 MiB。
2. `LanTrustManager` 逐连接检查证书有效期和叶证书 DER SHA-256，精确匹配二维码指纹；HTTP/WSS authority 由配对固定。没有全局信任修改、trust-all、WebView SSL `proceed()` 或系统 Java 配置修改。
3. 校验后的 HTML 存入每会话不可变的 `LocalPhonePage`，通过 `loadUrl("https://appassets.androidplatform.net/")` 加载；`LocalPhoneWebViewClient.shouldInterceptRequest` 仅对这个精确 URL 的主框架 GET 返回本地 200 / text/html / UTF-8 响应，其余请求均本地返回 403，不回退网络。CSP 同时放入响应头与 HTML，封锁外部连接、iframe、表单和外部资源；允许内联脚本、样式、data 图片及 blob Worklet。HTTP 响应 no-store，销毁页面时撤销当前会话；SSL 错误始终 cancel。主页面 HTTP/加载错误返回首页并提供重试提示，15 秒未完成加载则超时断开。
4. AndroidX WebKit 1.10.0 的 `WebMessageListener` 仅对固定本地 origin 开放，并核验主框架、前台、焦点、当前 WebView、当前网段和页面代次。需要支持 `WEB_MESSAGE_LISTENER` 的系统 WebView，否则明确拒绝连接；没有不安全降级。
5. 页面调用 `window.QingshuoLanTransport.createWebSocket(url)`；native 仅接受对应电脑的 `wss://IP:port/ws?t=token`。握手显式发送 `Host: IP:port` 和 `Origin: https://IP:port`，包括显式 443 端口的情形。
6. 适配器提供 readyState / bufferedAmount / binaryType / onopen / onmessage / onerror / onclose / send / close 和基本事件监听。字符串按 JSON 原样发送；ArrayBuffer / TypedArray 通过 Base64 桥接，native 按原字节发二进制帧，P2/QSP2 包不改写。
7. 单消息上限 64 KiB，发送队列 1 MiB、最多 1024 个未确认 JS 消息，native 待投递最多 256 个事件且总数据 1 MiB。发送序号严格递增，所有可变 socket 状态在 UI 线程处理；每页面随机 epoch、每 socket 独立 id，旧回调不能进入新连接。
8. 取消时尝试顺序发送当前 capture 的 cancel 再 close，1 秒内强制回收旧 socket；页面销毁确保麦克风音轨释放。断网无法保证 cancel 送达，尚在采集的录音需要电脑按 socket 关闭取消。已提交且电脑已接受 stop 的录音不会因后台、断线或后续 cancel 撤回，仍可能继续处理并输出文字。
9. 系统麦克风授权在主动连接前预请求；WebView 权限仍仅授予当前已配对、指纹校验成功页面的 AUDIO_CAPTURE。WebView 摄像头及外部页面权限拒绝；二维码扫描使用应用内 ZXing 4.3.0，不依赖另一款扫码 App。

电脑端协议：`GET /?t=token` 返回完整 `phonePage`，transport 传 `{lanToken, lanEndpoint: 'https://IP:port'}`；页面优先使用 native createWebSocket，标准 WebSocket 是普通浏览器的路径。Android 不维护另一份手机音频逻辑。网页提供的 Worklet 仍执行 16 kHz / 20 ms / 单声道 PCM16LE P2/QSP2，原有 accepted/flush/stop/cancel 行为由共享页面维护。

## 可复编构建

本机工具链位于 `.toolchain/`：Temurin 17.0.17+10、Gradle 8.9、Android SDK 34 / Build Tools 34，下载地址和原始哈希见 `tools/toolchain-lock.json`。没有系统安装或全局环境修改。

```powershell
# 本目录下：使用已缓存依赖，同时 assembleDebug + lintDebug
./tools/build.ps1 -Offline
# 首次按工具链锁安装之后，允许 HTTPS Maven 下载依赖
./tools/build.ps1
# 仅维护依赖时更新版本锁与 SHA-256 验证元数据
./tools/build.ps1 -UpdateLocks
# 主机安全/桥行为检查（需项目 JDK 和 Node；共享页测试读取相邻 desktop 的 TypeScript）
./tools/verify-lan.ps1
# 原有手机音频函数/结构检查（读取相邻 relay 源码）
node ./tools/verify-phone.mjs
```

直接 Maven 版本固定在 `app/build.gradle.kts`，所有传递依赖固定在 `app/gradle.lockfile`；`gradle/verification-metadata.xml` 保存本次通过 HTTPS 取得的依赖 SHA-256。后续普通构建校验这些哈希；更新元数据应审查差异。这不是独立审计的供应链背书。

Gradle 缓存、Android 用户目录、临时目录、Debug keystore 仅在 android 中。Debug keystore 与测试生成的证书不提交；重编可安装的 debug APK，沿用本机 debug key 可覆盖安装，换机器新 debug key 不能覆盖已有签名的安装。正式发布必须单独保管 release 签名。未设置 `QINGSHUO_KEYSTORE`、`QINGSHUO_KEYSTORE_PASSWORD`、`QINGSHUO_KEY_ALIAS`、`QINGSHUO_KEY_PASSWORD` 时 release 构建保持未签名。

默认关闭云备份及设备迁移；现有图标、主题、MIT 声明及依赖许可证保留。不要把 `.toolchain`、缓存、keystore 或测试私钥打包进源代码分发。

## 验证范围与待验

当日 APK 和报告见 `test/lan-mic-fix-2026-11-06/android-evidence/`（报告会记录具体成功的验证），交付文件为同级 `轻说-Android-0.18.2-lan-debug.apk`。

- 主机检查覆盖严格 URI/网段/证书策略、真实回环 TLS 正确 pin 及错误 pin、JS 二进制与消息顺序、背压、取消/代次隔离，以及共享 phonePage 实际 connect() 与桥的接口。
- Android assembleDebug、lintDebug、APK 签名校验单独记录。lint 可能保留固定依赖版本、竖屏、显式自签证书信任策略等警告，不能把 lint 成功写成无警告。
- **尚未完成荣耀 90 Pro / Android 15 真机验收**：扫码相机授权、首次麦克风预授权回流、固定安全来源的 getUserMedia、blob AudioWorklet、按住/松手、后台与网络切换、电脑实际落字均需真机验证。不会把主机测试标为真机通过。

## 0.18.2 本地页面加载修复与回归

用户在荣耀 90 Pro / Android 15 的 0.18.1 实测报告为 data:text/html 主页面 ERR_HTTP_RESPONSE_CODE_FAILURE。旧实现将 loadDataWithBaseURL 与全部返回 403 的请求拦截组合使用；本次消除 data 主导航路径，改为精确本地 HTTPS 主文档响应。该原因与源码及症状一致，不能把主机验证声称为旧版 Android 故障复现或新版荣耀验收。

依据 Android 官方 Load in-app content 文档的 HTTP(S) 本地内容 / shouldInterceptRequest 模式实现；这里内容由已 pin 验证的电脑动态提供，因此使用自定义精确 URL handler，无需磁盘静态 assets 或新的依赖。官方页面由主线程提供，本执行环境尝试在线读取超时。


主机与设备回归命令：

```powershell
# 生产响应策略 25 项检查；指定 EvidencePath 时运行本机 Edge Chromium 渲染
./tools/verify-local-page.ps1 -EvidencePath '../../test/lan-mic-fix-2026-11-06/android-evidence'
# 构建正式 debug APK + lint + 可在 Android 上运行的测试 APK
./tools/build.ps1 -Offline -WithAndroidTests
# 以下仅在已有可用 Android/ADB 环境执行，安装应使用 -r 保留配对设置
adb install -r ./app/build/outputs/apk/debug/app-debug.apk
adb install -r ./app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell am instrument -w -e class com.qingshuo.mic.LocalPhoneWebViewTest com.qingshuo.mic.test/android.test.InstrumentationTestRunner
```

生产 LocalPhonePage 的确切响应策略由主机 JVM 测试执行；随后将该响应交给真实 Edge/Chromium 渲染，验证安全来源、UTF-8 页面、桥的注入顺序和共享 connect()。Edge 通过仅代表 Chromium 测试。设备测试使用实际 LocalPhoneWebViewClient，分别验证本地 HTTPS 页面 JS 回传和主页面 HTTP 403 错误回调；仅编译测试 APK不代表这两个测试通过。没有可用 Android runtime 时应明确记录未执行，不能用断言或浏览器结果替代真机。

应用 ID、配对 SharedPreferences 名称、debug 签名及麦克风权限边界保留。应覆盖安装 12，不要卸载 11 后再装，否则系统会清除应用设置。

## 2026-11-06 无 PCM 专项：验证边界

本轮未确认可复现的 Android 生产缺陷，未改手势策略、焦点策略、原生采集或传输实现。现有采集仍复用电脑提供的 phonePage；收到 start/采集参数只能证明已越过页面中 resume/addModule 的等待与 running 检查（以现场页面与所查源码一致为前提），不能证明随后音频图连接、Worklet begin/process 和 PCM 投递已经成功。

新增回归入口：

- 工作区根目录运行 `node test/phone-input-fix-2026-11-06/android/pcm-transport.test.cjs`：执行生产 transport.js，以合成 QSP2 数据验证字节、顺序、偏移视图、ACK 和状态原样转发。750 个 20 ms 帧代表 15 秒数据量；测试为立即发送的合成 burst，不是实时录音。
- `LanTransportWebViewTest` 是待在 Android runtime 执行的两项测试：使用真实 WebView/WebMessageListener/JavaScriptReplyProxy、生产 JS 适配器和 LanWebSocketBridge，再接假 WebSocket。测试通过反射注入已连接 socket，避免改变生产 API，也不采音、不建立网络连接；不覆盖真实握手、TLS、MainActivity 焦点/权限策略或电脑落字。
- 本轮仅使用离线 Gradle `:app:compileDebugAndroidTestJavaWithJavac` 编译测试；没有安装或运行测试 APK。仅编译、主机 Node 或 Edge 均不能当作荣耀 90 Pro / Android 15 验收。

经协调安装匹配签名的测试 APK 后，可执行：

```powershell
adb shell am instrument -w -e class com.qingshuo.mic.LanTransportWebViewTest com.qingshuo.mic.test/android.test.InstrumentationTestRunner
```

证据及面向主线程的交接见 `test/phone-input-fix-2026-11-06/android/ANDROID-HANDOFF.md`（相对工作区根目录）。当前应用版本为 `1.0.0`（`versionCode=13`）。
