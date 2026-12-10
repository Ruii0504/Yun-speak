/**
 * 手机端页面（可安装 PWA）
 *
 * 两个入口（兼容 12 位旧配对码与 32 位新配对码）：
 * - /m/<room>：扫码进入，房间号写死在页面里，同时存进 localStorage 供下次直接打开
 * - /app：PWA 启动地址，从 localStorage 取上次配对的房间；没有则显示配对界面（扫码或手输配对码）
 */

import { PHONE_RESAMPLER_SOURCE } from './phone-resampler';

/** 手机页文案：与桌面端同一套 5 语言，按 QR 携带的 lang 参数/localStorage/浏览器语言选串 */
export const PHONE_LANGS = ["en", "zh-CN", "zh-TW", "ja", "ko"] as const;
export type PhoneLang = (typeof PHONE_LANGS)[number];

const STRINGS: Record<PhoneLang, Record<string, string>> = {
  en: {
    appName: "轻说 phone microphone",
    appDesc: "Tap to record — text lands at your PC cursor",
    connecting: "Connecting…",
    notPaired: "Not paired with a PC",
    pairTitle: "Connect your PC",
    pairHelp: "On your PC open 轻说 → Settings → Microphone & audio → Phone as microphone, scan the QR code with your camera, or type the 32-character pair code (legacy 12-character codes supported) shown under it.",
    scanBtn: "Scan QR code",
    codePlaceholder: "32-character pair code (legacy 12-character codes supported)",
    codeBtn: "Connect with pair code",
    hold: "Start recording",
    release: "Stop and send",
    recording: "Phone microphone recording. Tap again to stop and send to your PC.",
    install: "Add to home screen",
    unpair: "Unpair this PC",
    footer: "Tap to start recording; tap again to stop and send. Keep your PC online and place the cursor in the target input.",
    waitDesktop: "Connected to relay, waiting for your PC…",
    roomOccupied: "Another phone is already connected to this room",
    pairExpired: "Pairing expired — re-enter the pair code from your PC",
    reconnecting: "Disconnected, reconnecting…",
    transcribing: "Transcribing…",
    polishing: "Polishing…",
    error: "Something went wrong",
    connectedIdle: "Connected to your PC",
    desktopOffline: "Your PC is offline",
    busy: "Your PC is recording, please wait",
    badCode: "Invalid pair code (12 or 32 hexadecimal characters)",
    noScanner: "This browser can't scan QR codes — type the pair code instead",
    camDenied: "Camera permission denied — type the pair code instead",
    micDenied: "Microphone permission denied. Enable it in browser or app settings, then tap to start recording.",
  },
  "zh-CN": {
    appName: "轻说 手机麦克风",
    appDesc: "点击录音，文字落到电脑光标处",
    connecting: "连接中…",
    notPaired: "未配对电脑",
    pairTitle: "连接你的电脑",
    pairHelp: "在电脑上打开 轻说 → 设置 → 麦克风与音频 → 手机当麦克风，用相机扫二维码，或把二维码下方的 32 位配对码（兼容旧版 12 位）填进来。",
    scanBtn: "扫二维码",
    codePlaceholder: "32 位配对码（兼容旧版 12 位）",
    codeBtn: "用配对码连接",
    hold: "开始录音",
    release: "结束并发送",
    recording: "手机麦克风录音中，再次点击结束并发送到电脑",
    install: "添加到主屏幕",
    unpair: "断开这台电脑",
    footer: "点击开始录音，再次点击结束并发送。请保持电脑在线，并将光标放在目标输入框。",
    waitDesktop: "已连接中转，等待电脑…",
    roomOccupied: "该房间已有手机连接",
    pairExpired: "配对已失效，请重新输入电脑上的配对码",
    reconnecting: "连接断开，正在重连…",
    transcribing: "转写中…",
    polishing: "润色中…",
    error: "出错了",
    connectedIdle: "已连接电脑",
    desktopOffline: "电脑端已离线",
    busy: "电脑端正在录音，请稍候",
    badCode: "配对码格式不对（12 或 32 位十六进制字符）",
    noScanner: "此浏览器不支持扫码，请手输配对码",
    camDenied: "相机权限被拒绝，请手输配对码",
    micDenied: "麦克风权限未允许。请在浏览器或应用设置中开启，再点击开始录音。",
  },
  "zh-TW": {
    appName: "轻说 手機麥克風",
    appDesc: "點擊錄音，文字落到電腦游標處",
    connecting: "連線中…",
    notPaired: "未配對電腦",
    pairTitle: "連接你的電腦",
    pairHelp: "在電腦上打開 轻说 → 設定 → 麥克風與音訊 → 手機當麥克風，用相機掃描 QR Code，或把 QR Code 下方的 32 位配對碼（相容舊版 12 位）填進來。",
    scanBtn: "掃 QR Code",
    codePlaceholder: "32 位配對碼（相容舊版 12 位）",
    codeBtn: "用配對碼連接",
    hold: "開始錄音",
    release: "結束並傳送",
    recording: "手機麥克風錄音中，再次點擊結束並傳送到電腦",
    install: "加入主畫面",
    unpair: "斷開這台電腦",
    footer: "點擊開始錄音，再次點擊結束並傳送。請保持電腦在線，並將游標放在目標輸入框。",
    waitDesktop: "已連接中繼，等待電腦…",
    roomOccupied: "該房間已有手機連接",
    pairExpired: "配對已失效，請重新輸入電腦上的配對碼",
    reconnecting: "連線中斷，正在重連…",
    transcribing: "轉寫中…",
    polishing: "潤飾中…",
    error: "發生錯誤",
    connectedIdle: "已連接電腦",
    desktopOffline: "電腦端已離線",
    busy: "電腦端正在錄音，請稍候",
    badCode: "配對碼格式不對（12 位字母數字）",
    noScanner: "此瀏覽器不支援掃碼，請手輸配對碼",
    camDenied: "相機權限被拒絕，請手輸配對碼",
    micDenied: "麥克風權限未允許。請在瀏覽器或應用設定中開啟，再點擊開始錄音。",
  },
  ja: {
    appName: "轻说 スマホマイク",
    appDesc: "タップして録音すると、文字が PC のカーソル位置に入力されます",
    connecting: "接続中…",
    notPaired: "PC と未ペアリング",
    pairTitle: "PC に接続",
    pairHelp: "PC で 轻说 → 設定 → マイクとオーディオ → スマホをマイクに を開き、カメラで QR コードをスキャンするか、QR の下の 32 桁のペアコード（旧 12 桁も利用可）を入力してください。",
    scanBtn: "QR コードをスキャン",
    codePlaceholder: "32 桁のペアコード（旧 12 桁も利用可）",
    codeBtn: "ペアコードで接続",
    hold: "録音を開始",
    release: "終了して送信",
    recording: "録音中…",
    install: "ホーム画面に追加",
    unpair: "この PC とのペアを解除",
    footer: "",
    waitDesktop: "中継に接続済み、PC を待っています…",
    roomOccupied: "このルームには既に別のスマホが接続しています",
    pairExpired: "ペアリングが無効です。PC のペアコードを再入力してください",
    reconnecting: "切断されました。再接続中…",
    transcribing: "文字起こし中…",
    polishing: "整形中…",
    error: "エラーが発生しました",
    connectedIdle: "PC に接続済み",
    desktopOffline: "PC がオフラインです",
    busy: "PC が録音中です。お待ちください",
    badCode: "ペアコードの形式が不正です（12 桁または 32 桁の 16 進数）",
    noScanner: "このブラウザは QR スキャン非対応です。ペアコードを入力してください",
    camDenied: "カメラの権限が拒否されました。ペアコードを入力してください",
    micDenied: "マイクの権限が拒否されました",
  },
  ko: {
    appName: "轻说 폰 마이크",
    appDesc: "탭하여 녹음하면 텍스트가 PC 커서 위치에 입력됩니다",
    connecting: "연결 중…",
    notPaired: "PC와 페어링되지 않음",
    pairTitle: "PC 연결",
    pairHelp: "PC에서 轻说 → 설정 → 마이크 및 오디오 → 폰을 마이크로 를 열고 카메라로 QR 코드를 스캔하거나 QR 아래의 32자리 페어 코드(기존 12자리도 지원)를 입력하세요.",
    scanBtn: "QR 코드 스캔",
    codePlaceholder: "32자리 페어 코드(기존 12자리도 지원)",
    codeBtn: "페어 코드로 연결",
    hold: "녹음 시작",
    release: "종료 및 전송",
    recording: "녹음 중…",
    install: "홈 화면에 추가",
    unpair: "이 PC 연결 해제",
    footer: "",
    waitDesktop: "중계 서버 연결됨, PC를 기다리는 중…",
    roomOccupied: "이 방에는 이미 다른 폰이 연결되어 있습니다",
    pairExpired: "페어링이 만료되었습니다. PC의 페어 코드를 다시 입력하세요",
    reconnecting: "연결 끊김, 재연결 중…",
    transcribing: "변환 중…",
    polishing: "다듬는 중…",
    error: "문제가 발생했습니다",
    connectedIdle: "PC에 연결됨",
    desktopOffline: "PC가 오프라인입니다",
    busy: "PC가 녹음 중입니다. 잠시 기다려 주세요",
    badCode: "페어 코드 형식이 올바르지 않습니다(12자리 또는 32자리 16진수)",
    noScanner: "이 브라우저는 QR 스캔을 지원하지 않습니다. 페어 코드를 입력하세요",
    camDenied: "카메라 권한이 거부되었습니다. 페어 코드를 입력하세요",
    micDenied: "마이크 권한이 거부되었습니다",
  },
};


const EXTRA: Record<string, Record<string, string>> = {
  "en": {
    "brand": "轻说",
    "appName": "轻说 · Phone microphone",
    "appDesc": "Speak on your phone. Write on your computer.",
    "codePlaceholder": "32-character code · legacy 12-character code supported",
    "pairHelp": "On your PC open 轻说 → Settings → Microphone & audio → Phone as microphone. Both devices must use the same service. Scan its QR code or enter its pair code.",
    "footer": "Tap to start recording; tap again to stop and send. Keep your PC online and place the cursor in the target input.",
    "secure": "Microphone access needs trusted HTTPS. Open the HTTPS address shown on your PC.",
    "unsupported": "This browser cannot use AudioWorklet recording. Update your browser or Android System WebView.",
    "rateError": "This device cannot provide a 16 kHz audio context. Try an updated browser.",
    "micDenied": "Microphone permission denied. Enable it in browser or app settings, then tap to start recording.",
    "micMissing": "No microphone found. Check your device microphone.",
    "micBusy": "Microphone unavailable. Close other recording apps and try again.",
    "micPreparing": "Preparing phone microphone… Tap again to cancel.",
    "pendingReleased": "Recording cancelled. Tap to start again.",
    "flush": "Finishing audio…",
    "flushFailed": "Audio could not finish completely. This recording was cancelled; tap to try again.",
    "acceptTimeout": "Your PC did not accept this recording. Check its connection and try again.",
    "waitingConfig": "Connected. Waiting for your PC recording settings…",
    "configError": "Your PC must support recording protocol v2. Update or reconnect it.",
    "interrupted": "Recording cancelled. Tap to start a new recording.",
    "networkError": "Audio transmission interrupted. This recording was cancelled.",
    "quiet": "Quiet voice",
    "normal": "Normal voice",
    "aecOn": "Echo cancellation on",
    "aecOff": "Echo cancellation off",
    "modeWaiting": "Settings come from your PC",
    "preview": "Your PC transcript will appear here",
    "permissionHint": "Allow microphone access on first use. Tap to start recording; tap again to stop and release the microphone.",
    "service": "Service address",
    "serviceHelp": "Use your own trusted HTTPS relay address. Your PC must use the same service. Different networks are supported when both devices can reach it.",
    "saveService": "Open service",
    "badService": "Enter an HTTPS service base address without credentials, query, or fragment.",
    "wrongQR": "This QR code belongs to another service. Configure that service first.",
    "scanCancel": "Close camera",
    "offline": "Network offline. Reconnect to continue.",
    "connecting": "Connecting…",
    "sent": "Audio sent. Waiting for your PC…",
    "completed": "PC processing finished. Check the PC input or history.",
    "ready": "Ready · tap to start recording",
    "badCode": "Enter 12 or 32 hexadecimal characters (0–9, a–f).",
    "recording": "Phone microphone recording. Tap again to stop and send to your PC.",
    "busy": "Your PC is handling another recording. Please wait.",
    "noFrames": "No phone audio samples arrived. This recording was cancelled. Tap to retry; if it persists, reconnect and check phone microphone permission.",
    "hold": "Start recording",
    "release": "Stop and send",
    "cancelPreparing": "Cancel preparation"
  },
  "zh-CN": {
    "brand": "轻说",
    "appName": "轻说 · 手机麦克风",
    "appDesc": "手机轻声说，文字到电脑",
    "codePlaceholder": "32 位配对码 · 兼容旧版 12 位",
    "pairHelp": "电脑打开「轻说 → 设置 → 麦克风与音频 → 手机当麦克风」。两端使用同一服务地址，扫描电脑二维码，或输入配对码。",
    "footer": "点击开始录音，再次点击结束并发送。请保持电脑在线，并将光标放在目标输入框。",
    "secure": "麦克风需要可信 HTTPS。请使用电脑提供的 HTTPS 地址，普通局域网 HTTP 地址无法录音。",
    "unsupported": "当前浏览器不支持 AudioWorklet 录音，请更新浏览器或 Android 系统 WebView。",
    "rateError": "当前设备无法提供 16 kHz 音频上下文，请尝试更新后的浏览器。",
    "micDenied": "麦克风权限未允许。请在浏览器或应用设置中开启，再点击开始录音。",
    "micMissing": "未找到可用麦克风，请检查设备。",
    "micBusy": "麦克风暂不可用，请关闭其他录音应用后重试。",
    "micPreparing": "正在准备手机麦克风，再次点击可取消…",
    "pendingReleased": "本次录音已取消，点击可重新开始。",
    "flush": "正在完成音频发送…",
    "flushFailed": "音频未能完整结束，本次已取消，请点击重新录音。",
    "acceptTimeout": "电脑未接受本次录音，请检查连接后重试。",
    "waitingConfig": "已连接，等待电脑下发录音设置…",
    "configError": "电脑需支持录音协议 v2，请更新或重新连接。",
    "interrupted": "本次录音已取消，点击可重新开始。",
    "networkError": "音频发送中断，本次录音已取消。",
    "quiet": "轻声模式",
    "normal": "普通模式",
    "aecOn": "回声消除已开",
    "aecOff": "回声消除已关",
    "modeWaiting": "录音设置由电脑同步",
    "preview": "电脑转写的文字会显示在这里",
    "permissionHint": "首次使用需允许麦克风；点击开始采集，再次点击结束并释放麦克风。",
    "service": "服务地址",
    "serviceHelp": "填写自有的可信 HTTPS 中转地址，电脑须使用相同地址。两端都能访问时，可跨 Wi-Fi、移动网络或异地连接。",
    "saveService": "打开服务",
    "badService": "请输入 HTTPS 服务根地址，不含账号、查询参数或片段。",
    "wrongQR": "二维码属于另一服务，请先配置对应服务地址。",
    "scanCancel": "关闭相机",
    "offline": "网络已断开，请联网后重试。",
    "sent": "音频已发送，等待电脑处理…",
    "completed": "电脑已处理完成，请查看输入位置或历史记录。",
    "ready": "已就绪 · 点击开始录音",
    "badCode": "请输入 12 或 32 位十六进制配对码（0–9、a–f）。",
    "recording": "手机麦克风录音中，再次点击结束并发送到电脑",
    "busy": "电脑正在处理另一段录音，请稍候",
    "noFrames": "手机未采到音频，本次已取消。请点击重试；若仍失败，请重新连接并检查手机麦克风权限。",
    "hold": "开始录音",
    "release": "结束并发送",
    "cancelPreparing": "取消准备"
  },
  "zh-TW": {
    "brand": "轻说",
    "appName": "轻说 · 手機麥克風",
    "appDesc": "手機輕聲說，文字到電腦",
    "codePlaceholder": "32 位配對碼 · 相容舊版 12 位",
    "pairHelp": "在電腦開啟輕说的「手機當麥克風」，兩端使用同一服務地址。掃描電腦 QR Code 或輸入配對碼。",
    "footer": "點擊開始錄音，再次點擊結束並傳送。請保持電腦在線，並將游標放在目標輸入框。",
    "secure": "麥克風需要可信 HTTPS，請使用電腦提供的 HTTPS 地址。",
    "unsupported": "請更新瀏覽器或 Android 系統 WebView，以支援 AudioWorklet 錄音。",
    "rateError": "此裝置無法提供 16 kHz 音訊上下文，請嘗試更新後的瀏覽器。",
    "micDenied": "麥克風權限未允許。請在瀏覽器或應用設定中開啟，再點擊開始錄音。",
    "micPreparing": "正在準備手機麥克風，再次點擊可取消…",
    "pendingReleased": "本次錄音已取消，點擊可重新開始。",
    "flush": "正在完成音訊傳送…",
    "flushFailed": "音訊未能完整結束，本次已取消，請點擊重新錄音。",
    "waitingConfig": "已連線，等待電腦下發錄音設定…",
    "interrupted": "本次錄音已取消，點擊可重新開始。",
    "quiet": "輕聲模式",
    "normal": "一般模式",
    "aecOn": "回音消除已開",
    "aecOff": "回音消除已關",
    "modeWaiting": "錄音設定由電腦同步",
    "preview": "電腦轉寫的文字會顯示在這裡",
    "permissionHint": "首次使用需允許麥克風；點擊開始擷取，再次點擊結束並釋放麥克風。",
    "service": "服務地址",
    "serviceHelp": "填寫自有可信 HTTPS 中繼地址，電腦須使用相同地址。兩端都能存取時，可跨網路或異地連線。",
    "saveService": "開啟服務",
    "badService": "請輸入 HTTPS 服務根地址，不含帳號、查詢參數或片段。",
    "wrongQR": "QR Code 屬於其他服務，請先設定對應地址。",
    "scanCancel": "關閉相機",
    "offline": "網路已中斷，請連網後重試。",
    "sent": "音訊已傳送，等待電腦處理…",
    "completed": "電腦已處理完成，請查看輸入位置或歷史記錄。",
    "ready": "已就緒 · 點擊開始錄音",
    "badCode": "請輸入 12 或 32 位十六進位配對碼（0–9、a–f）。",
    "recording": "手機麥克風錄音中，再次點擊結束並傳送到電腦",
    "busy": "電腦正在處理另一段錄音，請稍候",
    "noFrames": "手機未擷取到音訊，本次已取消。請點擊重試；若仍失敗，請重新連線並檢查麥克風權限。",
    "hold": "開始錄音",
    "release": "結束並傳送",
    "cancelPreparing": "取消準備"
  },
  "ja": {
    "recording": "スマートフォンで録音中。もう一度タップして終了し、PCに送信します。",
    "busy": "PCが別の録音を処理しています。お待ちください。",
    "noFrames": "音声を取得できずキャンセルしました。タップして再試行し、続く場合は再接続とマイク権限を確認してください。",
    "hold": "録音を開始",
    "release": "終了して送信",
    "footer": "タップして録音を開始し、もう一度タップして終了・送信します。PCをオンラインに保ち、入力先にカーソルを置いてください。",
    "micPreparing": "マイクを準備中…もう一度タップするとキャンセルします。",
    "cancelPreparing": "準備をキャンセル",
    "pendingReleased": "録音をキャンセルしました。タップして再開できます。",
    "micDenied": "マイクの許可が必要です。設定で許可してから録音を開始してください。",
    "flushFailed": "音声を完全に終了できずキャンセルしました。タップして再試行してください。",
    "interrupted": "録音をキャンセルしました。タップして再開できます。",
    "permissionHint": "初回はマイクの許可が必要です。タップして録音を開始し、もう一度タップして終了します。",
    "ready": "準備完了 · タップして録音"
  },
  "ko": {
    "recording": "휴대폰 마이크로 녹음 중입니다. 다시 탭하면 종료하여 PC로 전송합니다.",
    "busy": "컴퓨터가 다른 녹음을 처리 중입니다. 잠시 기다리세요.",
    "noFrames": "휴대폰 오디오가 없어 취소했습니다. 탭하여 재시도하고 계속 실패하면 다시 연결하고 마이크 권한을 확인하세요.",
    "hold": "녹음 시작",
    "release": "종료 및 전송",
    "footer": "탭하여 녹음을 시작하고 다시 탭하여 종료 및 전송하세요. PC를 온라인으로 유지하고 입력할 곳에 커서를 두세요.",
    "micPreparing": "마이크 준비 중… 다시 탭하면 취소됩니다.",
    "cancelPreparing": "준비 취소",
    "pendingReleased": "녹음이 취소되었습니다. 탭하여 다시 시작하세요.",
    "micDenied": "설정에서 마이크 권한을 허용한 후 녹음을 시작하세요.",
    "flushFailed": "오디오를 완전히 종료하지 못해 취소했습니다. 탭하여 다시 시도하세요.",
    "interrupted": "녹음이 취소되었습니다. 탭하여 다시 시작하세요.",
    "permissionHint": "처음에는 마이크 권한을 허용하세요. 탭하여 녹음을 시작하고 다시 탭하여 종료합니다.",
    "ready": "준비됨 · 탭하여 녹음"
  }
};
for (const lang of PHONE_LANGS) {
  STRINGS[lang] = { ...EXTRA.en, ...STRINGS[lang], ...EXTRA[lang] };
  if (!STRINGS[lang].footer) STRINGS[lang].footer = EXTRA.en?.footer ?? "Tap to start recording. Tap again to stop and send.";
}
export function resolvePhoneLang(raw: string | null | undefined): PhoneLang | null {
  if (!raw) return null;
  if ((PHONE_LANGS as readonly string[]).includes(raw)) return raw as PhoneLang;
  const low = raw.toLowerCase();
  if (low.startsWith("zh")) return low.includes("tw") || low.includes("hk") || low.includes("hant") ? "zh-TW" : "zh-CN";
  if (low.startsWith("ja")) return "ja";
  if (low.startsWith("ko")) return "ko";
  if (low.startsWith("en")) return "en";
  return null;
}


/** Derived verbatim from desktop/src/renderer/src/assets/logo.svg. */
const PRODUCT_LOGO = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 160 160\" fill=\"none\">\n  <rect width=\"160\" height=\"160\" rx=\"36\" fill=\"#FFFFFF\"/>\n  <g fill=\"#0C1754\" transform=\"translate(-3.5 1.25)\">\n    <path d=\"M28.5 67.5 43.5 59V89.5L28.5 98Z\"/>\n    <path d=\"M52.5 52 67.5 43.5V105L52.5 113.5Z\"/>\n    <path d=\"M76 36 91 27.5V130L76 121.5Z\"/>\n    <path d=\"m100 43.5 15 8.5v61.5l-15-8.5Z\"/>\n    <path d=\"m123.5 59 15 8.5V98l-15-8.5Z\"/>\n  </g>\n</svg>";
const PHONE_STYLE = "*{box-sizing:border-box;-webkit-tap-highlight-color:transparent} [hidden]{display:none!important}\n:root{font-family:system-ui,-apple-system,\"PingFang SC\",\"Microsoft YaHei\",sans-serif;color:#0c1754;background:#f4f6fb;color-scheme:light}\nbody{margin:0;padding:calc(22px + env(safe-area-inset-top)) 22px calc(20px + env(safe-area-inset-bottom));min-height:100dvh}\nmain{width:100%;max-width:480px;margin:auto}header{display:flex;gap:12px;align-items:center;margin-bottom:24px}.logo{width:52px;height:52px;flex-shrink:0;box-shadow:0 4px 20px #0c17540a;border-radius:13px}.logo svg{width:100%;height:100%}h1{font-size:24px;margin:0;letter-spacing:2px}.tagline{margin:4px 0 0;color:#66708d;font-size:13px;letter-spacing:.2px}\n.connection{display:flex;gap:10px;align-items:center;border:1px solid #e0e5f0;padding:13px 15px;border-radius:16px;background:#fff;margin-bottom:18px}#state{flex:1;line-height:1.5;font-size:13px}#state[data-tone=error]{color:#ad303d}#state[data-tone=recording]{color:#b3293d}button,input{font:inherit}button{cursor:pointer}button:disabled{cursor:default}button:focus-visible,input:focus-visible,summary:focus-visible{outline:3px solid #8b9bdf;outline-offset:4px}.text-button{background:none;border:0;color:#405698;font-size:13px;padding:9px 5px;white-space:nowrap}.card{border:1px solid #e2e6f0;background:white;border-radius:24px;padding:22px;margin-bottom:18px}h2{font-size:17px;margin:0 0 12px}.help{color:#626d89;font-size:13px;line-height:1.8;margin:0 0 18px}input{min-width:0;width:100%;background:#f6f8fc;border:1px solid #dbe1ed;border-radius:12px;padding:14px;color:#0c1754;font-size:14px;user-select:text}.primary,.secondary{width:100%;padding:13px;border-radius:12px;font-size:14px;font-weight:600;margin-top:12px}.primary{background:#0c1754;color:#fff;border:1px solid #0c1754}.secondary{background:#fff;color:#0c1754;border:1px solid #dce2ef}#scanBox{margin-top:16px}video{width:100%;border-radius:14px;background:#101629}#transcript{min-height:155px;max-height:32dvh;overflow:auto}#partial{margin:0;line-height:1.9;font-size:16px;white-space:pre-wrap;word-break:break-word;user-select:text;color:#263155}#previewHint{color:#9aa2b7;font-size:14px;line-height:1.8;margin:0}#recordPanel{text-align:center;padding:6px 0 14px}#mode{display:inline-block;font-size:12px;padding:8px 12px;border-radius:99px;background:#e8ecf7;color:#50618c;margin-bottom:24px}#talk{width:156px;height:156px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;margin:0 auto;background:#0c1754;border:8px solid #e4e9f7;outline:1px solid #d6dff1;border-radius:50%;color:white;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;transition:background .15s,transform .15s}#talk svg{width:32px;height:32px}#talkLabel{font-size:14px;font-weight:600;line-height:1.4;padding:0 10px}#talk:disabled{background:#9da5be;border-color:#edf0f7;outline-color:#e4e8f1}#talk.rec{background:#b32b47;border-color:#f8e2e8;outline-color:#edbdc9;transform:scale(1.03)}#talk.preparing{background:#586994}#micHint{font-size:12px;color:#7c87a1;line-height:1.8;margin:20px auto 0;max-width:320px}footer{text-align:center;font-size:12px;line-height:1.8;color:#7c87a1;margin-top:8px}.actions{display:flex;justify-content:center;gap:18px}details{margin-top:14px;text-align:left;color:#5e6c8b}summary{cursor:pointer;padding:10px 0;text-align:center;font-size:12px}#serviceDetails .help{margin-bottom:10px}#serviceDetails{padding:0 8px}#serviceUrl{font-size:13px} @media(prefers-reduced-motion:reduce){#talk{transition:none}}";

const CAPTURE_WORKLET = PHONE_RESAMPLER_SOURCE + String.raw`class QingshuoCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.active = false;
    this.buffer = new Int16Array(320);
    this.used = 0;
    this.frames = 0;
    this.samples = 0;
    this.resampler = new PhoneResampler(sampleRate);
    this.mono = new Float32Array(128);
    this.rawSamples = 0;
    this.rawUsed = 0;
    this.acceptSample = value => {
      this.buffer[this.used++] = this.quantize(value);
      if (this.used === this.buffer.length) this.emitFrame();
    };
    this.port.onmessage = ({ data }) => {
      if (data.type === 'begin') {
        this.active = true;
        if (data.raw === true) this.raw = new Int16Array(Math.round(sampleRate / 50));
        this.port.postMessage({ type: 'begun' });
      }
      if (data.type === 'disable-raw') { this.raw = null; this.rawUsed = 0; }
      if (data.type === 'flush') {
        this.active = false;
        this.resampler.finish(this.acceptSample);
        this.emitFrame(); this.emitRaw();
        this.port.postMessage({ type: 'flushed', frames: this.frames, samples: this.samples });
      }
      if (data.type === 'cancel') { this.active = false; this.used = 0; }
    };
  }
  quantize(input) {
    const value = Math.max(-1, Math.min(1, input));
    return Math.round(value * (value < 0 ? 32768 : 32767));
  }
  emitRaw() {
    if (!this.raw || !this.rawUsed) return;
    const pcm = this.raw.slice(0, this.rawUsed);
    this.rawSamples += pcm.length; this.rawUsed = 0;
    this.port.postMessage({ type: 'raw', pcm: pcm.buffer }, [pcm.buffer]);
  }
  emitFrame() {
    if (!this.used) return;
    const pcm = this.buffer.slice(0, this.used);
    this.frames++;
    this.samples += pcm.length;
    this.port.postMessage({ type: 'frame', sequence: this.frames, pcm: pcm.buffer }, [pcm.buffer]);
    this.used = 0;
  }
  process(inputs, outputs) {
    for (const output of outputs) for (const channel of output) channel.fill(0);
    const channels = inputs[0];
    if (this.active && !this.renderReported) { this.renderReported = true; this.port.postMessage({ type: 'render', channels: channels ? channels.length : 0 }); }
    if (!this.active || !channels || !channels.length) return true;
    const count = channels[0].length;
    if (this.mono.length !== count) this.mono = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      let value = 0;
      for (const channel of channels) value += channel[i] || 0;
      this.mono[i] = value / channels.length;
    }
    this.resampler.push(this.mono, this.acceptSample);
    if (this.raw) for (const value of this.mono) {
      if (this.rawSamples + this.rawUsed >= 60 * sampleRate) break;
      this.raw[this.rawUsed++] = this.quantize(value);
      if (this.rawUsed === this.raw.length) this.emitRaw();
    }
    return true;
  }
}
registerProcessor('qingshuo-capture-v2', QingshuoCapture);`;

const PHONE_CLIENT = String.raw`const ROOM_RE = /^(?:[0-9a-f]{12}|[0-9a-f]{32})$/;
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch {} },
  remove(key) { try { localStorage.removeItem(key); } catch {} }
};
function pickLang(raw) {
  if (!raw) return null;
  const low = raw.toLowerCase();
  if (low.startsWith('zh')) return /tw|hk|hant/.test(low) ? 'zh-TW' : 'zh-CN';
  return ['en', 'ja', 'ko'].find((l) => low.startsWith(l)) || null;
}
const LANG = pickLang(new URLSearchParams(location.search).get('lang')) || SERVER_LANG || pickLang(store.get('qingshuo-lang')) || pickLang(navigator.language) || 'zh-CN';
const L = STRINGS[LANG];
if (!LAN) store.set('qingshuo-lang', LANG);
document.documentElement.lang = LANG;
document.title = L.appName;
for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = L[el.dataset.i18n];
const $ = (id) => document.getElementById(id);
const stateEl = $('state'), partialEl = $('partial'), talk = $('talk'), talkLabel = $('talkLabel');
const pair = $('pair'), unpair = $('unpair'), installBtn = $('install'), code = $('code');
code.placeholder = L.codePlaceholder;
code.setAttribute('aria-label', L.codePlaceholder);
const manifestLink = document.querySelector('link[rel="manifest"]');
if (manifestLink) manifestLink.href = BASE + '/manifest.webmanifest?lang=' + LANG;
let room = ROOM || (!LAN && store.get('qingshuo-room')) || '';
let ws = null, peer = false, config = null, desktopState = 'idle', fails = 0, blocked = false;
let reconnectTimer = null, pingTimer = null, connectTimer = null;
let pendingPress = null, session = null, pressNumber = 0, permissionPending = false;
let scanStream = null, scanToken = 0, cameraPending = false, deferredPrompt = null;
let holdUntil = 0, statusTimer = null, queuedStatus = null;
let lastSubmittedId = null;
let nextSessionId = crypto.getRandomValues(new Uint32Array(1))[0] || 1;
function status(text, tone) {
  stateEl.textContent = text;
  stateEl.dataset.tone = tone || 'neutral';
}
function busyStatus(text) {
  if (Date.now() < holdUntil) {
    queuedStatus = text;
    if (!statusTimer) statusTimer = setTimeout(() => { statusTimer = null; if (queuedStatus) status(queuedStatus); queuedStatus = null; }, holdUntil - Date.now() + 10);
  } else status(text);
}
function supported() { return !!(window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.AudioWorkletNode && (window.AudioContext || window.webkitAudioContext)); }
function ready() { return supported() && peer && config && config.protocol === 2 && ws && ws.readyState === 1 && !session && !pendingPress && !permissionPending && !blocked && Date.now() >= holdUntil && !document.hidden && (desktopState === 'idle' || desktopState === 'error'); }
function render() {
  talk.disabled = !ready() && !pendingPress && !(session && session.phase === 'recording');
  talk.setAttribute('aria-pressed', session || pendingPress ? 'true' : 'false');
  talk.classList.toggle('rec', !!(session && session.phase === 'recording' && session.frames));
  talk.classList.toggle('preparing', !!pendingPress && (!session || !session.frames));
  talkLabel.textContent = session ? (session.phase === 'recording' ? (session.frames ? L.release : L.cancelPreparing) : L.flush) : pendingPress ? L.cancelPreparing : L.hold;
  talk.setAttribute('aria-label', talkLabel.textContent);
  const activeConfig = session ? session.config : config;
  $('mode').textContent = activeConfig ? (activeConfig.quietMode ? L.quiet : L.normal) + ' · ' + (activeConfig.echoCancellation ? L.aecOn : L.aecOff) : L.modeWaiting;
  $('micHint').textContent = L.permissionHint;
  $('previewHint').hidden = !!partialEl.textContent;
}
function pairing(text) {
  pair.hidden = LAN || ROOM_RE.test(room);
  $('recordPanel').hidden = !LAN && !ROOM_RE.test(room);
  $('transcript').hidden = !LAN && !ROOM_RE.test(room);
  unpair.hidden = LAN || !ROOM_RE.test(room);
  if (text) status(text);
  render();
}
function captureProblem(error) {
  if (error && error.message === 'qingshuo-rate') return L.rateError;
  if (error && error.message === 'qingshuo-unsupported') return L.unsupported;
  if (error && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) return L.micDenied;
  if (error && error.name === 'NotFoundError') return L.micMissing;
  return L.micBusy;
}
function stopTracks(stream) { if (stream) stream.getTracks().forEach((track) => track.stop()); }
function closeResources(s) {
  clearTimeout(s.acceptTimer); clearTimeout(s.flushTimer); clearTimeout(s.audioTimer);
  stopTracks(s.stream);
  if (s.source) { try { s.source.disconnect(); } catch {} }
  if (s.node) { s.node.port.onmessage = null; try { s.node.port.postMessage({ type: 'cancel' }); s.node.disconnect(); } catch {} }
  if (s.ctx) void s.ctx.close().catch(() => {});
  if (s.blobUrl) URL.revokeObjectURL(s.blobUrl);
  s.queue.length = 0;
}
function clearPress() {
  const press = pendingPress;
  pendingPress = null;
  if (press && (!session || session.pressToken !== press.token)) {
    stopTracks(press.media);
    if (press.ctx) void press.ctx.close().catch(() => {});
  }
}
function cancelCapture(text, notify) {
  clearPress();
  const s = session;
  session = null;
  if (s) {
    if (notify !== false && s.started && s.socket.readyState === 1) {
      try { s.socket.send(JSON.stringify({ type: 'cancel', id: s.id })); } catch {}
    }
    closeResources(s);
  }
  if (text) status(text, 'error');
  render();
}
function disconnect() {
  clearTimeout(reconnectTimer); clearTimeout(connectTimer); clearInterval(pingTimer);
  reconnectTimer = pingTimer = connectTimer = null;
  cancelCapture(null, true);
  const old = ws;
  ws = null; peer = false; config = null; desktopState = 'idle';
  if (old) { old.onclose = old.onmessage = old.onopen = null; old.close(); }
  render();
}
function connect() {
  disconnect();
  if (blocked || navigator.onLine === false) { status(L.offline, 'error'); return; }
  if (!LAN && !ROOM_RE.test(room)) { pairing(L.notPaired); return; }
  status(L.connecting);
  const url = new URL(LAN ? '/ws' : BASE + '/ws/' + room, (LAN && TRANSPORT.lanEndpoint) || location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.search = LAN ? '?t=' + encodeURIComponent(TRANSPORT.lanToken) : '?role=phone';
  let sock;
  try {
    sock = LAN && window.QingshuoLanTransport ? window.QingshuoLanTransport.createWebSocket(url.href) : new WebSocket(url.href);
  } catch { status(L.reconnecting, 'error'); scheduleReconnect(); return; }
  ws = sock;
  sock.binaryType = 'arraybuffer';
  let pongSeen = false, pongMissed = 0;
  connectTimer = setTimeout(() => { if (sock === ws && sock.readyState === 0) sock.close(); }, 12000);
  sock.onopen = () => {
    if (sock !== ws) return;
    clearTimeout(connectTimer);
    status(LAN ? L.waitingConfig : L.waitDesktop);
    pingTimer = setInterval(() => {
      if (sock !== ws || sock.readyState !== 1) return;
      if (pongSeen && pongMissed >= 2) { sock.close(); return; }
      pongMissed++;
      sock.send('{"type":"ping"}');
    }, 25000);
  };
  sock.onmessage = (ev) => {
    if (sock !== ws || typeof ev.data !== 'string') return;
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.type === 'pong') { pongSeen = true; pongMissed = 0; return; }
    if (m.type === 'config') {
      if (m.protocol !== 2 || typeof m.quietMode !== 'boolean' || typeof m.echoCancellation !== 'boolean') {
        config = null; cancelCapture(L.configError, true); return;
      }
      config = { protocol: 2, quietMode: m.quietMode, echoCancellation: m.echoCancellation };
      if (LAN) {
        if (['legacy', 'effects-off', 'optimized'].includes(m.comparisonPreset)) {
          config.comparisonPreset = m.comparisonPreset;
          if (typeof m.noiseSuppression === 'boolean') config.noiseSuppression = m.noiseSuppression;
          if (typeof m.autoGainControl === 'boolean') config.autoGainControl = m.autoGainControl;
          if (['raw', 'highpass', 'highpass-fixed', 'highpass-gain'].includes(m.processing)) config.processing = m.processing;
          if (Number.isFinite(m.fixedGainDb) && m.fixedGainDb >= 0 && m.fixedGainDb <= 30) config.fixedGainDb = m.fixedGainDb;
        }
        config.diagnosisAudio = m.diagnosisAudio === true;
        if (!config.diagnosisAudio) {
          // Revocation is immediate, even while preparing or waiting for acceptance.
          if (pendingPress) pendingPress.diagnosisAudio = false;
          if (session && session.phoneTelemetry) disableRawTap(session, true);
        }
      }
      peer = true; fails = 0;
      if (!session && !pendingPress) busyStatus(L.connectedIdle);
      render(); return;
    }
    if (m.type === 'accepted') {
      const s = session;
      if (!s || m.id !== s.id || s.accepted) return;
      s.accepted = true; clearTimeout(s.acceptTimer);
      if (!sendQueued(s)) return;
      maybeFinish(s); return;
    }
    if (m.type === 'capture-error') {
      if (session && m.id === session.id) cancelCapture(typeof m.message === 'string' && m.message ? m.message : L.error, true);
      else if (!session && m.id === lastSubmittedId) { desktopState = 'error'; status(typeof m.message === 'string' && m.message ? m.message : L.error, 'error'); render(); }
      return;
    }
    if (m.type === 'peer') {
      peer = m.connected === true;
      if (!peer) { config = null; cancelCapture(L.desktopOffline, true); }
      else { fails = 0; busyStatus(config ? L.connectedIdle : L.waitingConfig); }
      render(); return;
    }
    if (m.type === 'busy') {
      // A v2 accepted session has ownership; an unrelated busy broadcast must not cancel it.
      if (session && (session.accepted || (m.id !== undefined && m.id !== session.id))) return;
      cancelCapture(null, true); holdUntil = Date.now() + 3000; status(L.busy);
      clearTimeout(statusTimer); statusTimer = setTimeout(() => { statusTimer = null; busyStatus(queuedStatus || (peer ? L.connectedIdle : L.desktopOffline)); queuedStatus = null; render(); }, 3050);
      render(); return;
    }
    if (m.type === 'status') {
      if (typeof m.partial === 'string' && m.partial) partialEl.textContent = m.partial;
      if (['idle','error','connecting','recording','transcribing','polishing'].includes(m.state)) desktopState = m.state;
      // Only a terminal status explicitly tied to this capture may release it.
      // Legacy broadcasts without an id (or with a different id) cannot cancel a new session.
      if (session && m.id === session.id && ['idle','error','transcribing','polishing'].includes(m.state)) {
        cancelCapture(null, false);
      }
      if (!session && !pendingPress) {
        if (m.state === 'error') busyStatus(typeof m.message === 'string' && m.message ? m.message : L.error);
        else if (m.state === 'transcribing') busyStatus(L.transcribing);
        else if (m.state === 'polishing') busyStatus(L.polishing);
        else if (m.state === 'idle') busyStatus(peer ? (m.id && m.id === lastSubmittedId ? L.completed : L.connectedIdle) : L.desktopOffline);
        else if (m.state === 'recording' || m.state === 'connecting') busyStatus(L.busy);
      }
      render();
    }
  };
  sock.onerror = () => {};
  sock.onclose = (ev) => {
    if (sock !== ws) return;
    clearTimeout(connectTimer); clearInterval(pingTimer);
    ws = null; peer = false; config = null;
    cancelCapture(null, false);
    if (ev.reason === 'room occupied' || ev.reason === 'replaced') { blocked = true; status(L.roomOccupied, 'error'); render(); return; }
    if (++fails >= 8) { blocked = true; status(L.pairExpired, 'error'); render(); return; }
    status(navigator.onLine === false ? L.offline : L.reconnecting, 'error');
    scheduleReconnect();
  };
}
function scheduleReconnect() { clearTimeout(reconnectTimer); if (!blocked && navigator.onLine !== false) reconnectTimer = setTimeout(connect, Math.min(10000, 1000 + fails * 1000)); }
function usePairedRoom(next) {
  if (LAN) return;
  if (!ROOM_RE.test(next)) { status(L.badCode, 'error'); return; }
  disconnect(); stopScan(); room = next; blocked = false; fails = 0;
  store.set('qingshuo-room', room);
  partialEl.textContent = ''; pairing(); connect();
}
$('pairForm').addEventListener('submit', (ev) => { ev.preventDefault(); usePairedRoom(code.value.trim().toLowerCase()); });
unpair.addEventListener('click', () => {
  disconnect(); stopScan(); blocked = false; fails = 0; room = '';
  store.remove('qingshuo-room');
  partialEl.textContent = ''; pairing(L.notPaired);
});
$('retry').addEventListener('click', () => { blocked = false; fails = 0; connect(); });
function stopScan() {
  scanToken++; stopTracks(scanStream); scanStream = null;
  $('video').srcObject = null; $('scanBox').hidden = true;
}
$('scanCancel').addEventListener('click', stopScan);
$('scanBtn').addEventListener('click', async () => {
  if (cameraPending || scanStream) return;
  if (!window.isSecureContext || !navigator.mediaDevices) { status(L.secure, 'error'); return; }
  if (!window.BarcodeDetector) { status(L.noScanner, 'error'); return; }
  const token = ++scanToken; cameraPending = true;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    if (token !== scanToken || document.hidden) { stopTracks(stream); return; }
    scanStream = stream;
    const video = $('video'); video.srcObject = stream; $('scanBox').hidden = false; await video.play();
    const detector = new BarcodeDetector({ formats: ['qr_code'] });
    async function tick() {
      if (token !== scanToken || !scanStream) return;
      try {
        const codes = await detector.detect(video);
        if (token !== scanToken) return;
        for (const item of codes) {
          let u; try { u = new URL(item.rawValue); } catch { continue; }
          if (u.origin !== location.origin || !u.pathname.startsWith(BASE + '/m/')) { status(L.wrongQR, 'error'); continue; }
          const id = u.pathname.slice((BASE + '/m/').length).toLowerCase();
          if (ROOM_RE.test(id)) { usePairedRoom(id); return; }
        }
      } catch {}
      if (token === scanToken) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  } catch { if (token === scanToken) { stopScan(); status(L.camDenied, 'error'); } else stopTracks(stream); }
  finally { cameraPending = false; }
});
function diagnosisDevice() {
  // Best-effort UA-derived metadata only. Don't mistake reduced Android UA
  // placeholders for actual device settings or request extra fingerprinting data.
  const userAgent = (navigator.userAgent || '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 256);
  const device = { userAgent };
  const android = /\bAndroid (\d{1,3}(?:\.\d{1,3}){0,2})(?=[;)])/i.exec(userAgent);
  const model = /\bAndroid [\d.]+;\s*([a-z0-9][a-z0-9 ._-]{0,79}?)(?= Build\/|; wv\)|\))/i.exec(userAgent);
  const reducedModel = model && /^K$/i.test(model[1]);
  if (android && !reducedModel) device.androidVersion = android[1];
  if (model && !reducedModel) device.model = model[1];
  if (/;\s*wv\)/i.test(userAgent)) {
    const version = /\bChrome\/(\d{1,3}(?:\.\d{1,6}){0,3})(?=\s|$)/.exec(userAgent);
    if (version) device.webViewVersion = version[1];
  }
  const native = window.__qingshuoAndroidDiagnosis;
  if (native && typeof native === 'object') {
    const model = typeof native.deviceModel === 'string' ? native.deviceModel.trim() : '';
    if (model && model.length <= 80 && !/[\x00-\x1f\x7f]/.test(model)) device.model = model;
    if (typeof native.androidVersion === 'string' && /^\d{1,3}(?:\.\d{1,3}){0,2}$/.test(native.androidVersion)) device.androidVersion = native.androidVersion;
    if (typeof native.webViewVersion === 'string' && /^\d{1,4}(?:\.\d{1,9}){0,3}$/.test(native.webViewVersion)) device.webViewVersion = native.webViewVersion;
  }
  return device;
}
function observePhoneBuffer(s) {
  try {
    const buffered = s.socket.bufferedAmount;
    if (!Number.isFinite(buffered) || buffered < 0) return NaN;
    s.phoneTelemetry.peak = Math.max(s.phoneTelemetry.peak, buffered);
    return buffered;
  } catch { return NaN; }
}
function disableRawTap(s, discardPending) {
  const telemetry = s.phoneTelemetry;
  telemetry.raw = false;
  if (discardPending) telemetry.queue.length = 0;
  try { s.node.port.postMessage({ type: 'disable-raw' }); } catch {}
}
function sendRawTap(s, pcm) {
  const telemetry = s.phoneTelemetry;
  const buffered = observePhoneBuffer(s);
  const samples = pcm.byteLength / 2;
  const bytes = 16 + pcm.byteLength;
  // The optional channel must not compete with the production queue. If it
  // falls behind, keep only the already transmitted contiguous prefix.
  if (s.socket.readyState !== 1 || !Number.isFinite(buffered) || buffered + bytes > 32 * 1024) {
    disableRawTap(s, true); return;
  }
  try {
    const packet = new ArrayBuffer(bytes), header = new DataView(packet);
    header.setUint32(0, 0x31505351, true);
    header.setUint32(4, s.id, true);
    header.setUint32(8, telemetry.sequence, true);
    header.setUint32(12, samples, true);
    const input = new Int16Array(pcm);
    for (let i = 0; i < samples; i++) header.setInt16(16 + i * 2, input[i], true);
    s.socket.send(packet);
    telemetry.sequence++; telemetry.rawSamples += samples;
    observePhoneBuffer(s);
  } catch { disableRawTap(s, true); }
}
function onRawTap(s, pcm) {
  const telemetry = s.phoneTelemetry;
  if (!telemetry || !telemetry.raw || !(pcm instanceof ArrayBuffer) || !pcm.byteLength || pcm.byteLength % 2) return;
  if (s.accepted) sendRawTap(s, pcm);
  else if (telemetry.queue.length < 12) telemetry.queue.push(pcm);
  else disableRawTap(s, false);
}
function captureDiagnostic(s, stage, extra) {
  if (s.diagnostics.has(stage) || s.socket !== ws || s.socket.readyState !== 1) return;
  s.diagnostics.add(stage);
  try {
    s.socket.send(JSON.stringify({ type: 'capture-diagnostic', id: s.id, stage, elapsedMs: Math.max(0, Math.round(performance.now() - s.startedAt)), frames: s.frames, samples: s.samples, contextState: s.ctx.state, trackMuted: !!s.stream.getAudioTracks()[0].muted, ...extra }));
    if (s.phoneTelemetry) observePhoneBuffer(s);
  } catch {}
}
function beginDesktopCapture(s) {
  if (s.started) return;
  s.started = true;
  s.acceptTimer = setTimeout(() => { if (session === s && !s.accepted) cancelCapture(L.acceptTimeout, true); }, 8000);
  if (s.phoneTelemetry && (s.phoneTelemetry.raw || s.phoneTelemetry.queue.length)) s.startMessage.diagnosisStage1Source = 'pre-worklet';
  s.socket.send(JSON.stringify(s.startMessage));
  if (s.phoneTelemetry) observePhoneBuffer(s);
}
function sendQueued(s) {
  if (session !== s || !s.accepted) return true;
  try {
    if (s.socket !== ws || s.socket.readyState !== 1) throw new Error('closed');
    if (s.socket.bufferedAmount > 1024 * 1024) throw new Error('backpressure');
    while (s.queue.length) {
      const packet = s.queue.shift();
      s.socket.send(packet);
      if (s.phoneTelemetry) observePhoneBuffer(s);
    }
    if (s.phoneTelemetry) while (s.phoneTelemetry.queue.length) sendRawTap(s, s.phoneTelemetry.queue.shift());
    if (s.frames) captureDiagnostic(s, 'first-sent');
    return true;
  } catch { cancelCapture(L.networkError, true); return false; }
}
function onFrame(s, m) {
  if (session !== s || (s.phase !== 'recording' && s.phase !== 'flushing')) return;
  if (!(m.pcm instanceof ArrayBuffer) || m.pcm.byteLength === 0 || m.pcm.byteLength % 2 || m.pcm.byteLength > 640 || m.sequence !== s.frames + 1) { cancelCapture(L.flushFailed, true); return; }
  const pcm = new Int16Array(m.pcm), packet = new ArrayBuffer(16 + m.pcm.byteLength), header = new DataView(packet);
  header.setUint32(0, 0x32505351, true); header.setUint32(4, s.id, true);
  header.setUint32(8, m.sequence, true); header.setUint32(12, pcm.length, true);
  for (let i = 0; i < pcm.length; i++) header.setInt16(16 + i * 2, pcm[i], true);
  s.frames++; s.samples += pcm.length;
  clearTimeout(s.audioTimer);
  if (s.phase === 'recording') s.audioTimer = setTimeout(() => { if (session === s && s.phase === 'recording') { captureDiagnostic(s, 'audio-stalled'); cancelCapture(L.noFrames, true); } }, 4000);
  if (s.firstFrameMs === null) s.firstFrameMs = Math.max(0, Math.round(performance.now() - s.startedAt));
  s.queue.push(packet);
  if (s.frames === 1) {
    captureDiagnostic(s, 'first-frame');
    try { beginDesktopCapture(s); } catch { cancelCapture(L.networkError, true); return; }
    if (s.phase === 'recording') { status(L.recording, 'recording'); render(); }
  }
  if (s.queue.length > 400) { cancelCapture(L.acceptTimeout, true); return; }
  sendQueued(s);
}
function maybeFinish(s) {
  if (session !== s || !s.flushed) return;
  if (!s.frames) { captureDiagnostic(s, 'no-frames'); cancelCapture(L.noFrames, true); return; }
  if (!s.accepted) return;
  if (!sendQueued(s)) return;
  if (!s.frames || !s.samples) { cancelCapture(L.noFrames, true); return; }
  try {
    // Same-phone durations only. Includes queue/acceptance waiting after worklet drain.
    const phoneDrainMs = Math.max(0, s.drainedAt - s.stopRequestedAt);
    const phoneDeliveryMs = Math.max(0, performance.now() - s.drainedAt);
    const telemetry = s.phoneTelemetry;
    if (telemetry) observePhoneBuffer(s);
    s.socket.send(JSON.stringify({ type: 'stop', id: s.id, frames: s.frames, samples: s.samples, firstFrameMs: s.firstFrameMs, phoneDrainMs, phoneDeliveryMs,
      ...(telemetry ? { diagnosisRawSamples: telemetry.rawSamples, bufferedAmountPeak: telemetry.peak } : {}) }));
  } catch { cancelCapture(L.networkError, true); return; }
  lastSubmittedId = s.id; session = null; closeResources(s); desktopState = 'transcribing'; status(L.sent); render();
}
async function startRecording(ev) {
  if (!ready()) return;
  ev.preventDefault();
  stopScan();
  const press = { startedAt: performance.now(), token: ++pressNumber, diagnosisAudio: LAN && config.diagnosisAudio === true };
  pendingPress = press; permissionPending = true;
  status(L.micPreparing); render();
  const snapshot = { ...config }, sock = ws;
  const optimized = LAN && snapshot.comparisonPreset === 'optimized';
  const requested = { echoCancellation: snapshot.echoCancellation,
    noiseSuppression: snapshot.noiseSuppression ?? !snapshot.quietMode,
    ...(typeof snapshot.autoGainControl === 'boolean' ? { autoGainControl: snapshot.autoGainControl } : snapshot.quietMode ? { autoGainControl: false } : {}) };
  let media = null, ctx = null, node = null, source = null, blobUrl = null;
  const valid = () => pendingPress === press && peer && ws === sock && sock.readyState === 1 && !document.hidden;
  try {
    // Unlock audio synchronously inside the click gesture, before any permission await.
    ctx = new (window.AudioContext || window.webkitAudioContext)({ ...(optimized ? {} : { sampleRate: 16000 }), latencyHint: 'interactive' });
    press.ctx = ctx;
    if (!Number.isInteger(ctx.sampleRate) || ctx.sampleRate < 16000 || ctx.sampleRate > 384000 || (!optimized && ctx.sampleRate !== 16000)) throw new Error('qingshuo-rate');
    if (!ctx.audioWorklet) throw new Error('qingshuo-unsupported');
    const resumed = ctx.resume();
    void resumed.catch(() => {});
    media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: { ideal: 1 }, ...(optimized ? {} : { sampleRate: { ideal: 16000 } }), ...requested }, video: false });
    press.media = media;
    if (!valid()) { stopTracks(media); return; }
    blobUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'text/javascript' }));
    await Promise.all([ctx.audioWorklet.addModule(blobUrl), resumed]);
    if (!valid()) return;
    if (ctx.state !== 'running') throw new Error('qingshuo-unsupported');
    node = new AudioWorkletNode(ctx, 'qingshuo-capture-v2', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' });
    source = ctx.createMediaStreamSource(media);
    const id = nextSessionId; nextSessionId = (nextSessionId + 1) >>> 0 || 1;
    const s = { id, config: snapshot, pressToken: press.token, socket: sock, stream: media, ctx, node, source, blobUrl, queue: [], phase: 'recording', started: false, accepted: false, flushed: false, frames: 0, samples: 0, firstFrameMs: null, startedAt: press.startedAt, stopRequestedAt: null, drainedAt: null, acceptTimer: null, flushTimer: null, audioTimer: null, diagnostics: new Set(), startMessage: null };
    if (LAN) s.phoneTelemetry = { raw: press.diagnosisAudio, rawSamples: 0, sequence: 0, peak: 0, queue: [] };
    session = s;
    node.port.onmessage = ({ data }) => {
      if (session !== s || !data) return;
      if (data.type === 'begun') captureDiagnostic(s, 'worklet-begun');
      else if (data.type === 'render') captureDiagnostic(s, 'worklet-render', { channels: data.channels });
      else if (data.type === 'frame') onFrame(s, data);
      else if (data.type === 'raw') onRawTap(s, data.pcm);
      else if (data.type === 'flushed' && s.phase === 'flushing') {
        if (data.frames !== s.frames || data.samples !== s.samples) { cancelCapture(L.flushFailed, true); return; }
        clearTimeout(s.flushTimer); s.flushed = true; s.drainedAt = performance.now();
        // Audio resources are no longer needed even if desktop acceptance is still pending.
        stopTracks(s.stream); try { s.node.disconnect(); s.source.disconnect(); } catch {}
        void s.ctx.close().catch(() => {});
        maybeFinish(s);
      }
    };
    node.onprocessorerror = () => { if (session === s) cancelCapture(L.flushFailed, true); };
    for (const track of media.getAudioTracks()) track.onended = () => { if (session === s && s.phase === 'recording') cancelCapture(L.interrupted, true); };
    ctx.onstatechange = () => { if (session === s && s.phase === 'recording' && ctx.state !== 'running') cancelCapture(L.interrupted, true); };
    s.startMessage = { type: 'start', protocol: 2, id, quietMode: snapshot.quietMode, echoCancellation: snapshot.echoCancellation, requested, sampleRate: 16000, contextSampleRate: ctx.sampleRate, streamReadyMs: Math.max(0, Math.round(performance.now() - press.startedAt)), trackSettings: media.getAudioTracks()[0].getSettings() };
    if (s.phoneTelemetry) {
      s.startMessage.diagnosisDevice = diagnosisDevice();
      for (const key of ['comparisonPreset', 'processing', 'fixedGainDb']) if (snapshot[key] !== undefined) s.startMessage[key] = snapshot[key];
    }
    node.connect(ctx.destination); source.connect(node); node.port.postMessage({ type: 'begin', raw: s.phoneTelemetry?.raw === true });
    captureDiagnostic(s, 'graph-connected');
    s.audioTimer = setTimeout(() => { if (session === s && !s.frames) { captureDiagnostic(s, 'no-frames'); cancelCapture(L.noFrames, true); } }, 3000);
    partialEl.textContent = ''; status(L.micPreparing); render();
  } catch (error) {
    if (session) cancelCapture(captureProblem(error), true);
    else if (pendingPress === press) status(captureProblem(error), 'error');
  } finally {
    permissionPending = false;
    if (!session || session.stream !== media) {
      stopTracks(media); if (source) { try { source.disconnect(); } catch {} }
      if (node) { try { node.disconnect(); } catch {} }
      if (ctx) void ctx.close().catch(() => {});
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      if (pendingPress === press) clearPress();
    }
    render();
  }
}
function finishRecording() {
  const requestedAt = performance.now();
  const s = session;
  clearPress();
  if (!s) { cancelCapture(L.interrupted, true); return; }
  if (s.phase !== 'recording') return;
  s.phase = 'flushing'; s.stopRequestedAt = requestedAt;
  // This marker is not a stop: the worklet tail and final counts still follow it.
  try {
    s.socket.send(JSON.stringify({ type: 'stop-request', id: s.id }));
    if (s.phoneTelemetry) observePhoneBuffer(s);
  }
  catch { cancelCapture(L.networkError, true); return; }
  clearTimeout(s.audioTimer);
  // Stop hardware capture immediately; drain only samples already accumulated in the worklet.
  stopTracks(s.stream); try { s.source.disconnect(); } catch {}
  status(L.flush); render();
  s.flushTimer = setTimeout(() => { if (session === s && !s.flushed) cancelCapture(L.flushFailed, true); }, 2000);
  s.node.port.postMessage({ type: 'flush' });
}
function toggleRecording(ev) {
  ev.preventDefault();
  if (session && session.phase === 'flushing') return;
  if (pendingPress || session) {
    if (!session || !session.frames) cancelCapture(L.interrupted, true);
    else finishRecording();
    return;
  }
  void startRecording(ev);
}
// Native button click handles touch, mouse, Enter and Space. Releasing a press never submits.
talk.addEventListener('click', toggleRecording);
talk.addEventListener('contextmenu', (ev) => ev.preventDefault());
talk.addEventListener('keydown', (ev) => { if (ev.repeat && (ev.code === 'Space' || ev.code === 'Enter')) ev.preventDefault(); });
function leaveCapture() { stopScan(); cancelCapture(session || pendingPress ? L.interrupted : null, true); }
window.addEventListener('blur', leaveCapture);
window.addEventListener('pagehide', () => { leaveCapture(); disconnect(); });
window.addEventListener('qingshuo-pause', leaveCapture);
document.addEventListener('visibilitychange', () => { if (document.hidden) leaveCapture(); });
window.addEventListener('offline', () => { disconnect(); status(L.offline, 'error'); });
window.addEventListener('online', () => { if (!blocked) connect(); });
window.addEventListener('pageshow', (ev) => { if (ev.persisted) connect(); });
if (!LAN) {
  $('serviceDetails').hidden = false;
  $('serviceUrl').value = location.origin + BASE;
  $('serviceForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    try {
      const u = new URL($('serviceUrl').value.trim());
      if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) throw new Error('invalid');
      u.pathname = u.pathname.replace(/\/+$/, '').replace(/\/app$/, '') + '/app';
      leaveCapture(); location.assign(u.href);
    } catch { status(L.badService, 'error'); }
  });
  window.addEventListener('beforeinstallprompt', (ev) => { ev.preventDefault(); deferredPrompt = ev; installBtn.hidden = false; });
  installBtn.addEventListener('click', async () => { if (!deferredPrompt) return; const prompt = deferredPrompt; deferredPrompt = null; installBtn.hidden = true; await prompt.prompt(); });
  window.addEventListener('appinstalled', () => { installBtn.hidden = true; });
  if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register(BASE + '/sw.js', { scope: BASE + '/' }).catch(() => {});
}
if (!LAN && ROOM_RE.test(room)) store.set('qingshuo-room', room);
pairing();
if (!window.isSecureContext || !navigator.mediaDevices) { status(L.secure, 'error'); blocked = true; }
else if (!supported()) { status(L.unsupported, 'error'); blocked = true; }
if (!blocked && (LAN || ROOM_RE.test(room))) connect();
else if (!blocked) status(L.notPaired);
render();`;

/** The LAN page shares capture and state handling but has no pairing persistence or PWA resources. */
export interface PhoneTransport { lanToken: string; lanEndpoint?: string }
const inlineJson = (value: unknown): string => JSON.stringify(value).replace(/</g, "\\u003c");

export function manifest(base: string, lang?: string | null): string {
  const l = resolvePhoneLang(lang) ?? "zh-CN";
  return JSON.stringify({ name: STRINGS[l].appName, short_name: "轻说", description: STRINGS[l].appDesc,
    start_url: base + "/app", scope: base + "/", display: "standalone", orientation: "portrait",
    background_color: "#f4f6fb", theme_color: "#f4f6fb", lang: l,
    icons: [{ src: base + "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: base + "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" }] });
}

/** Cache only unpaired shell and static icons. Never cache pairing URLs, health, or WebSocket requests. */
export function swJs(base: string): string {
  return `const BASE = ${inlineJson(base)};
const CACHE = "qingshuo-shell-v2:" + BASE;
const SHELL = ["/app", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png"].map((p) => BASE + p);
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => (k.startsWith("qingshuo-shell-") && k.endsWith(":" + BASE) && k !== CACHE)).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin || url.search || !SHELL.includes(url.pathname)) return;
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(url.pathname, copy))); }
    return res;
  }).catch(async () => await caches.match(url.pathname) || new Response("轻说：网络已断开，请联网后重试。", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } })));
});`;
}

export function phonePage(room: string | null, base: string, lang?: string | null, transport?: PhoneTransport): string {
  const serverLang = resolvePhoneLang(lang);
  const L = STRINGS[serverLang ?? "zh-CN"];
  const resources = transport ? "" : `<link rel="manifest" href="${base}/manifest.webmanifest" /><link rel="apple-touch-icon" href="${base}/icon-192.png" /><link rel="icon" href="${base}/icon-192.png" />`;
  return `<!doctype html>
<html lang="${serverLang ?? "zh-CN"}"><head>
<meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="theme-color" content="#f4f6fb" /><meta name="mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-capable" content="yes" /><meta name="apple-mobile-web-app-title" content="轻说" />
${resources}<title>轻说 · 手机麦克风</title><style>${PHONE_STYLE}</style></head>
<body><main>
<header><div class="logo" aria-hidden="true">${PRODUCT_LOGO}</div><div><h1>轻说</h1><p class="tagline" data-i18n="appDesc">${L.appDesc}</p></div></header>
<div class="connection"><span id="state" role="status" aria-live="polite">${L.connecting}</span><button type="button" id="retry" class="text-button" aria-label="Reconnect">↻</button></div>
<section id="pair" class="card" hidden><h2 data-i18n="pairTitle">${L.pairTitle}</h2><p class="help" data-i18n="pairHelp">${L.pairHelp}</p>
<form id="pairForm"><input id="code" type="text" inputmode="text" maxlength="32" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" pattern="(?:[0-9a-fA-F]{12}|[0-9a-fA-F]{32})" required /><button type="submit" class="primary" data-i18n="codeBtn">${L.codeBtn}</button></form>
<button type="button" id="scanBtn" class="secondary" data-i18n="scanBtn">${L.scanBtn}</button><div id="scanBox" hidden><video id="video" autoplay muted playsinline></video><button type="button" id="scanCancel" class="secondary" data-i18n="scanCancel">${L.scanCancel}</button></div></section>
<section id="transcript" class="card" aria-label="Transcript" hidden><p id="previewHint" data-i18n="preview">${L.preview}</p><p id="partial" aria-live="polite"></p></section>
<section id="recordPanel" hidden><div id="mode">${L.modeWaiting}</div><button type="button" id="talk" disabled aria-label="${L.hold}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/></svg><span id="talkLabel">${L.hold}</span></button><p id="micHint">${L.permissionHint}</p></section>
<footer><p data-i18n="footer">${L.footer}</p><div class="actions"><button type="button" id="unpair" class="text-button" hidden data-i18n="unpair">${L.unpair}</button><button type="button" id="install" class="text-button" hidden data-i18n="install">${L.install}</button></div>
<details id="serviceDetails" hidden><summary data-i18n="service">${L.service}</summary><p class="help" data-i18n="serviceHelp">${L.serviceHelp}</p><form id="serviceForm"><input id="serviceUrl" type="url" inputmode="url" autocomplete="url" aria-label="${L.service}" required /><button type="submit" class="secondary" data-i18n="saveService">${L.saveService}</button></form></details></footer>
</main><script>
const BASE = ${inlineJson(base)}, ROOM = ${inlineJson(room)}, SERVER_LANG = ${inlineJson(serverLang)};
const TRANSPORT = ${inlineJson(transport ?? null)}, LAN = !!TRANSPORT;
const STRINGS = ${inlineJson(STRINGS)}, WORKLET_SOURCE = ${inlineJson(CAPTURE_WORKLET)};
${PHONE_CLIENT}
</script></body></html>`;
}
