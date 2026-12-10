# 轻说自有中转

手机、电脑都主动连同一 HTTPS/WSS 服务。无需同一局域网，无需开放电脑入站端口。ASR密钥留在电脑，手机采集完整音频经中转给电脑；电脑识别后再润色、落字。中转内存转发，不保存音频、不记录正文。配对码是访问凭据，不公开张贴或写入访问日志。

当前没有部署地址；示例 your-domain.example 仅占位。服务器和域名由用户后续提供。正式异地验收必须等公网部署与真实手机。

## 普通 Linux / Windows 服务器

需要 Node 22+、支持WebSocket的HTTPS反向代理和有效证书。一台实例即可，不启用多进程/负载均衡；Node内存房间跨进程不共享，多实例需要另行设计粘性路由或共享房间。本次未实现离线排队、电脑离线时自动投递。

在本目录：

```sh
npm ci
npm run build:node
QINGSHUO_PUBLIC_ORIGIN=https://relay.your-domain.example HOST=127.0.0.1 PORT=8788 npm start
```

服务根可填 https://域名，或 https://域名/relay（只支持这两种路由基础，任意路径需反向代理显式改写）。PUBLIC_ORIGIN只填根origin，不含/relay。Caddy示例见 deploy/Caddyfile.example，会自动处理WebSocket和正常TLS证书。默认应用只监听本机，反代转到127.0.0.1:8788。不要关闭TLS校验。

Dockerfile可构建独立镜像，绑定端口建议 `-p 127.0.0.1:8788:8788`，再由Caddy/Nginx代理。此轮验收的是Node构建及真实TCP连接，未运行Docker镜像，也未配置真实TLS反代。

仅本地测试可设 QINGSHUO_LOCAL_TEST=1 和 http://127.0.0.1:端口。Android原生壳仍要求可信HTTPS，不提供绕过开关。

## Cloudflare 账号

原有Worker+Durable Objects路径保留：`npm run deploy`。需用户自己的Cloudflare账号与域名授权。Worker有真实休眠/唤醒验收，Node适配器使用常驻进程，没有Worker休眠行为。两者复用同一个手机页面与P2协议。

## 接入和检查

- GET /health 应返回 `{ "service":"qingshuo-relay", "protocol":2, "audioStorage":false }`。
- GET /app 为无预配服务的轻说配对页，支持扫码/手输；新版配对码128bit。二维码含房间信息，避免被其他人读取。
- /ws/房间?role=desktop|phone 为有序二进制/JSON转发。外域Origin拒绝；单消息64KiB、每连接1MiB/s、发送背压1MiB。Node最多1000活跃房间、心跳清理、退出释放连接；不提供公开运营所需的用户账号/多租户配额后台。
- 防火墙仅放行公网HTTPS，内部8788不直接暴露。反代关闭访问日志，或至少不记录/m、/ws路径内配对码及查询参数；不记录音频/ASR正文。
- 电脑打开轻说→设置→手机当麦克风，选择中转服务并填地址。安卓应用顶部服务地址填同一地址，校验health后配对。电脑保持在线、允许目标输入框落字。

## 最终真机验收（待服务器）

手机移动数据、电脑另一路网络：普通/轻声、首尾、长停顿、长句、30秒/2分钟录音；核对实际rate、PCM计数、尾帧与电脑原始ASR。分别记录松手→ASR→润色→粘贴时延。

切后台/锁屏、断网/重连、电脑Esc、重复stop、旧连接迟到、电脑离线；应取消并释放麦克风，不重复落字、不提交残损材料。电脑无焦点时须有可理解的提示。云模型成功率另用气声评测，不以本地模拟文字代替。
