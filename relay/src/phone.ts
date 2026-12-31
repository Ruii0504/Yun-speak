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

const STRINGS = {
  "en": {
    appName: "轻说 · Phone microphone",
    appDesc: "Speak on your phone. Write on your computer.",
    connecting: "Connecting…",
    notPaired: "Not paired with a PC",
    pairTitle: "Pair your computer",
    pairHelp: "Open Settings → Audio on your PC. Use the same service on both devices. Scan the QR code or enter a 12- or 32-character code.",
    scanBtn: "Scan QR code",
    codePlaceholder: "Pair code",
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
    busy: "Your PC is handling another recording. Please wait.",
    badCode: "Enter 12 or 32 hexadecimal characters (0–9, a–f).",
    noScanner: "This browser can't scan QR codes — type the pair code instead",
    camDenied: "Camera permission denied — type the pair code instead",
    micDenied: "Microphone permission denied. Enable it in browser or app settings, then tap to start recording.",
    brand: "轻说",
    secure: "Microphone access needs trusted HTTPS. Open the HTTPS address shown on your PC.",
    unsupported: "This browser cannot use AudioWorklet recording. Update your browser or Android System WebView.",
    micMissing: "No microphone found. Check your device microphone.",
    micBusy: "Microphone unavailable. Close other recording apps and try again.",
    micPreparing: "Preparing phone microphone… Tap again to cancel.",
    pendingReleased: "Recording cancelled. Tap to start again.",
    flush: "Finishing audio…",
    flushFailed: "Audio could not finish completely. This recording was cancelled; tap to try again.",
    acceptTimeout: "Your PC did not accept this recording. Check its connection and try again.",
    waitingConfig: "Connected. Waiting for your PC recording settings…",
    interrupted: "Recording cancelled. Tap to start a new recording.",
    networkError: "Audio transmission interrupted. This recording was cancelled.",
    captureHint: "Tap to start. Tap again to stop and send.",
    stopHint: "Tap to stop and send",
    configError: "Update your desktop app to support raw audio capture, then reconnect.",
    rateError: "The audio sample rate must be between 16 and 384 kHz. Try another browser.",
    effectsError: "Recording stopped. Your browser could not disable audio processing: ",
    reconnect: "Reconnect",
    preview: "Transcript preview",
    service: "Service address",
    serviceHelp: "Use your own trusted HTTPS relay address. Your PC must use the same service. Different networks are supported when both devices can reach it.",
    saveService: "Open service",
    badService: "Enter an HTTPS service base address without credentials, query, or fragment.",
    wrongQR: "This QR code belongs to another service. Configure that service first.",
    scanCancel: "Close camera",
    offline: "Network offline. Reconnect to continue.",
    sent: "Audio sent. Waiting for your PC…",
    completed: "PC processing finished. Check the PC input or history.",
    ready: "Ready · tap to start recording",
    noFrames: "No phone audio samples arrived. This recording was cancelled. Tap to retry; if it persists, reconnect and check phone microphone permission.",
    cancelPreparing: "Cancel preparation",
    front: "Keep the app in the foreground while recording.",
    connectedFooter: "Your phone captures sound. Your PC transcribes it.",
    wait: "Please wait",
    processing: "Processing…",
    disconnected: "Not connected",
    servicePlaceholder: "HTTPS service address",
  },
  "zh-CN": {
    appName: "轻说 · 手机麦克风",
    appDesc: "手机轻声说，文字到电脑",
    connecting: "连接中…",
    notPaired: "未配对电脑",
    pairTitle: "连接你的电脑",
    pairHelp: "在电脑的「设置 → 音频」打开手机麦克风。两端使用同一服务地址，扫码或输入 12 位或 32 位配对码。",
    scanBtn: "扫二维码",
    codePlaceholder: "输入配对码",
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
    busy: "电脑正在处理另一段录音，请稍候",
    badCode: "请输入 12 或 32 位十六进制配对码（0–9、a–f）。",
    noScanner: "此浏览器不支持扫码，请手输配对码",
    camDenied: "相机权限被拒绝，请手输配对码",
    micDenied: "麦克风权限未允许。请在浏览器或应用设置中开启，再点击开始录音。",
    brand: "轻说",
    secure: "麦克风需要可信 HTTPS。请使用电脑提供的 HTTPS 地址，普通局域网 HTTP 地址无法录音。",
    unsupported: "当前浏览器不支持 AudioWorklet 录音，请更新浏览器或 Android 系统 WebView。",
    micMissing: "未找到可用麦克风，请检查设备。",
    micBusy: "麦克风暂不可用，请关闭其他录音应用后重试。",
    micPreparing: "正在准备手机麦克风，再次点击可取消…",
    pendingReleased: "本次录音已取消，点击可重新开始。",
    flush: "正在完成音频发送…",
    flushFailed: "音频未能完整结束，本次已取消，请点击重新录音。",
    acceptTimeout: "电脑未接受本次录音，请检查连接后重试。",
    waitingConfig: "已连接，等待电脑下发录音设置…",
    interrupted: "本次录音已取消，点击可重新开始。",
    networkError: "音频发送中断，本次录音已取消。",
    captureHint: "点击开始，再次点击结束并发送",
    stopHint: "点击结束并发送",
    configError: "请更新电脑端以支持原始音频采集，然后重新连接。",
    rateError: "音频采样率需在 16–384 kHz 之间，请尝试其他浏览器。",
    effectsError: "已停止录音，浏览器无法关闭以下音频处理：",
    reconnect: "重新连接",
    preview: "转写预览",
    service: "服务地址",
    serviceHelp: "填写自有的可信 HTTPS 中转地址，电脑须使用相同地址。两端都能访问时，可跨 Wi-Fi、移动网络或异地连接。",
    saveService: "打开服务",
    badService: "请输入 HTTPS 服务根地址，不含账号、查询参数或片段。",
    wrongQR: "二维码属于另一服务，请先配置对应服务地址。",
    scanCancel: "关闭相机",
    offline: "网络已断开，请联网后重试。",
    sent: "音频已发送，等待电脑处理…",
    completed: "电脑已处理完成，请查看输入位置或历史记录。",
    ready: "已就绪 · 点击开始录音",
    noFrames: "手机未采到音频，本次已取消。请点击重试；若仍失败，请重新连接并检查手机麦克风权限。",
    cancelPreparing: "取消准备",
    front: "录音时请保持应用在前台。",
    connectedFooter: "手机采集声音，电脑负责识别。",
    wait: "请稍候",
    processing: "处理中…",
    disconnected: "尚未连接",
    servicePlaceholder: "HTTPS 服务地址",
  },
  "zh-TW": {
    appName: "轻说 · 手機麥克風",
    appDesc: "手機輕聲說，文字到電腦",
    connecting: "連線中…",
    notPaired: "未配對電腦",
    pairTitle: "連接你的電腦",
    pairHelp: "在電腦的「設定 → 音訊」開啟手機麥克風。兩端使用同一服務位址，掃碼或輸入 12 位或 32 位配對碼。",
    scanBtn: "掃 QR Code",
    codePlaceholder: "輸入配對碼",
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
    busy: "電腦正在處理另一段錄音，請稍候",
    badCode: "請輸入 12 或 32 位十六進位配對碼（0–9、a–f）。",
    noScanner: "此瀏覽器不支援掃碼，請手輸配對碼",
    camDenied: "相機權限被拒絕，請手輸配對碼",
    micDenied: "麥克風權限未允許。請在瀏覽器或應用設定中開啟，再點擊開始錄音。",
    brand: "轻说",
    secure: "麥克風需要可信 HTTPS，請使用電腦提供的 HTTPS 地址。",
    unsupported: "請更新瀏覽器或 Android 系統 WebView，以支援 AudioWorklet 錄音。",
    micMissing: "找不到麥克風，請檢查裝置。",
    micBusy: "麥克風無法使用，請關閉其他錄音應用程式後重試。",
    micPreparing: "正在準備手機麥克風，再次點擊可取消…",
    pendingReleased: "本次錄音已取消，點擊可重新開始。",
    flush: "正在完成音訊傳送…",
    flushFailed: "音訊未能完整結束，本次已取消，請點擊重新錄音。",
    acceptTimeout: "電腦未接受錄音，請檢查連線後重試。",
    waitingConfig: "已連線，等待電腦下發錄音設定…",
    interrupted: "本次錄音已取消，點擊可重新開始。",
    networkError: "音訊傳輸中斷，已取消這次錄音。",
    captureHint: "點擊開始，再次點擊結束並傳送",
    stopHint: "點擊結束並傳送",
    configError: "請更新電腦端以支援原始音訊擷取，然後重新連線。",
    rateError: "音訊取樣率須在 16–384 kHz 之間，請嘗試其他瀏覽器。",
    effectsError: "已停止錄音，瀏覽器無法關閉以下音訊處理：",
    reconnect: "重新連線",
    preview: "轉寫預覽",
    service: "服務地址",
    serviceHelp: "填寫自有可信 HTTPS 中繼地址，電腦須使用相同地址。兩端都能存取時，可跨網路或異地連線。",
    saveService: "開啟服務",
    badService: "請輸入 HTTPS 服務根地址，不含帳號、查詢參數或片段。",
    wrongQR: "QR Code 屬於其他服務，請先設定對應地址。",
    scanCancel: "關閉相機",
    offline: "網路已中斷，請連網後重試。",
    sent: "音訊已傳送，等待電腦處理…",
    completed: "電腦已處理完成，請查看輸入位置或歷史記錄。",
    ready: "已就緒 · 點擊開始錄音",
    noFrames: "手機未擷取到音訊，本次已取消。請點擊重試；若仍失敗，請重新連線並檢查麥克風權限。",
    cancelPreparing: "取消準備",
    front: "錄音時請保持應用在前台。",
    connectedFooter: "手機擷取聲音，電腦負責辨識。",
    wait: "請稍候",
    processing: "處理中…",
    disconnected: "尚未連線",
    servicePlaceholder: "HTTPS 服務位址",
  },
  "ja": {
    appName: "轻说 スマホマイク",
    appDesc: "スマホで話して、PCで文字に。",
    connecting: "接続中…",
    notPaired: "PC と未ペアリング",
    pairTitle: "PC に接続",
    pairHelp: "PC の「設定 → オーディオ」でスマホのマイクを有効にし、同じサービスに接続してください。QR コードを読み取るか、12 桁または 32 桁のコードを入力します。",
    scanBtn: "QR コードをスキャン",
    codePlaceholder: "ペアリングコード",
    codeBtn: "ペアコードで接続",
    hold: "録音を開始",
    release: "終了して送信",
    recording: "スマホマイクで録音中。もう一度タップして終了し、PCに送信します。",
    install: "ホーム画面に追加",
    unpair: "この PC とのペアを解除",
    footer: "タップして録音を開始し、もう一度タップして終了・送信します。PCをオンラインに保ち、入力先にカーソルを置いてください。",
    waitDesktop: "中継に接続済み、PC を待っています…",
    roomOccupied: "このルームには既に別のスマホが接続しています",
    pairExpired: "ペアリングが無効です。PC のペアコードを再入力してください",
    reconnecting: "切断されました。再接続中…",
    transcribing: "文字起こし中…",
    polishing: "整形中…",
    error: "エラーが発生しました",
    connectedIdle: "PC に接続済み",
    desktopOffline: "PC がオフラインです",
    busy: "PCが別の録音を処理しています。お待ちください。",
    badCode: "ペアコードの形式が不正です（12 桁または 32 桁の 16 進数）",
    noScanner: "このブラウザは QR スキャン非対応です。ペアコードを入力してください",
    camDenied: "カメラの権限が拒否されました。ペアコードを入力してください",
    micDenied: "マイクの許可が必要です。設定で許可してから録音を開始してください。",
    brand: "轻说",
    secure: "マイクには信頼できる HTTPS が必要です。PC に表示された HTTPS アドレスを開いてください。",
    unsupported: "AudioWorklet を利用できません。ブラウザーか Android System WebView を更新してください。",
    micMissing: "マイクが見つかりません。機器を確認してください。",
    micBusy: "マイクを使用できません。他の録音アプリを閉じてください。",
    micPreparing: "マイクを準備中…もう一度タップするとキャンセルします。",
    pendingReleased: "録音をキャンセルしました。タップして再開できます。",
    flush: "送信を完了しています…",
    flushFailed: "音声を完全に終了できずキャンセルしました。タップして再試行してください。",
    acceptTimeout: "PC が録音を受け付けませんでした。接続を確認してください。",
    waitingConfig: "接続しました。PC の録音設定を待っています…",
    interrupted: "録音をキャンセルしました。タップして再開できます。",
    networkError: "音声の転送が中断され、録音をキャンセルしました。",
    captureHint: "タップで開始、もう一度タップして終了・送信",
    stopHint: "タップして終了・送信",
    configError: "未処理の音声に対応するため、PC版を更新して再接続してください。",
    rateError: "サンプリング周波数は16～384 kHzが必要です。別のブラウザをお試しください。",
    effectsError: "次の音声処理を無効にできないため、録音を停止しました：",
    reconnect: "再接続",
    preview: "文字起こしプレビュー",
    service: "サービスのアドレス",
    serviceHelp: "自分で管理する信頼できる HTTPS サービスのアドレスを入力します。PC にも同じアドレスを設定してください。",
    saveService: "サービスを開く",
    badService: "認証情報、クエリ、フラグメントを含まない HTTPS のベースアドレスを入力してください。",
    wrongQR: "別のサービスの QR コードです。先にアドレスを設定してください。",
    scanCancel: "カメラを閉じる",
    offline: "オフラインです。ネットワークに再接続してください。",
    sent: "音声を送信しました。PCの処理を待っています…",
    completed: "PC の処理が完了しました。入力先か履歴を確認してください。",
    ready: "準備完了 · タップして録音",
    noFrames: "音声を取得できずキャンセルしました。タップして再試行し、続く場合は再接続とマイク権限を確認してください。",
    cancelPreparing: "準備をキャンセル",
    front: "録音中はアプリを前面に表示してください。",
    connectedFooter: "スマートフォンで音声を収集し、PCで認識します。",
    wait: "待機中",
    processing: "処理中…",
    disconnected: "未接続",
    servicePlaceholder: "HTTPS サービスのアドレス",
  },
  "ko": {
    appName: "轻说 폰 마이크",
    appDesc: "휴대폰에서 말하고 PC에서 글로 보세요.",
    connecting: "연결 중…",
    notPaired: "PC와 페어링되지 않음",
    pairTitle: "PC 연결",
    pairHelp: "PC의 설정 → 오디오에서 휴대폰 마이크를 켜세요. 같은 서비스를 사용하고 QR 코드를 스캔하거나 12자리 또는 32자리 코드를 입력하세요.",
    scanBtn: "QR 코드 스캔",
    codePlaceholder: "페어링 코드 입력",
    codeBtn: "페어 코드로 연결",
    hold: "녹음 시작",
    release: "종료 및 전송",
    recording: "폰 마이크로 녹음 중입니다. 다시 탭하여 종료하고 PC로 전송하세요.",
    install: "홈 화면에 추가",
    unpair: "이 PC 연결 해제",
    footer: "탭하여 녹음을 시작하고 다시 탭하여 종료 및 전송하세요. PC를 온라인으로 유지하고 입력할 곳에 커서를 두세요.",
    waitDesktop: "중계 서버 연결됨, PC를 기다리는 중…",
    roomOccupied: "이 방에는 이미 다른 폰이 연결되어 있습니다",
    pairExpired: "페어링이 만료되었습니다. PC의 페어 코드를 다시 입력하세요",
    reconnecting: "연결 끊김, 재연결 중…",
    transcribing: "변환 중…",
    polishing: "다듬는 중…",
    error: "문제가 발생했습니다",
    connectedIdle: "PC에 연결됨",
    desktopOffline: "PC가 오프라인입니다",
    busy: "컴퓨터가 다른 녹음을 처리 중입니다. 잠시 기다리세요.",
    badCode: "페어 코드 형식이 올바르지 않습니다(12자리 또는 32자리 16진수)",
    noScanner: "이 브라우저는 QR 스캔을 지원하지 않습니다. 페어 코드를 입력하세요",
    camDenied: "카메라 권한이 거부되었습니다. 페어 코드를 입력하세요",
    micDenied: "설정에서 마이크 권한을 허용한 후 녹음을 시작하세요.",
    brand: "轻说",
    secure: "마이크에는 신뢰할 수 있는 HTTPS가 필요합니다. PC에 표시된 HTTPS 주소를 여세요.",
    unsupported: "AudioWorklet을 지원하지 않습니다. 브라우저 또는 Android 시스템 WebView를 업데이트하세요.",
    micMissing: "마이크를 찾지 못했습니다. 장치를 확인하세요.",
    micBusy: "마이크를 사용할 수 없습니다. 다른 녹음 앱을 닫고 다시 시도하세요.",
    micPreparing: "마이크 준비 중… 다시 탭하면 취소됩니다.",
    pendingReleased: "녹음이 취소되었습니다. 탭하여 다시 시작하세요.",
    flush: "전송을 마치는 중…",
    flushFailed: "오디오를 완전히 종료하지 못해 취소했습니다. 탭하여 다시 시도하세요.",
    acceptTimeout: "PC에서 녹음을 수락하지 않았습니다. 연결을 확인하세요.",
    waitingConfig: "연결됨. PC 녹음 설정을 기다리는 중…",
    interrupted: "녹음이 취소되었습니다. 탭하여 다시 시작하세요.",
    networkError: "음성 전송이 중단되어 녹음이 취소되었습니다.",
    captureHint: "탭하여 시작하고 다시 탭하여 종료 및 전송",
    stopHint: "탭하여 종료 및 전송",
    configError: "원본 오디오를 지원하도록 PC 앱을 업데이트한 후 다시 연결하세요.",
    rateError: "샘플링 속도는 16~384 kHz여야 합니다. 다른 브라우저를 사용해 보세요.",
    effectsError: "다음 오디오 처리를 끌 수 없어 녹음을 중지했습니다: ",
    reconnect: "재연결",
    preview: "받아쓰기 미리보기",
    service: "서비스 주소",
    serviceHelp: "직접 관리하는 신뢰할 수 있는 HTTPS 서비스 주소를 입력하세요. PC에서도 같은 주소를 사용하세요.",
    saveService: "서비스 열기",
    badService: "인증 정보, 쿼리, 프래그먼트가 없는 HTTPS 기본 주소를 입력하세요.",
    wrongQR: "다른 서비스의 QR 코드입니다. 먼저 해당 서비스 주소를 설정하세요.",
    scanCancel: "카메라 닫기",
    offline: "오프라인입니다. 네트워크에 다시 연결하세요.",
    sent: "음성을 전송했습니다. PC 처리를 기다리는 중…",
    completed: "PC 처리가 끝났습니다. 입력 위치나 기록을 확인하세요.",
    ready: "준비됨 · 탭하여 녹음",
    noFrames: "휴대폰 오디오가 없어 취소했습니다. 탭하여 재시도하고 계속 실패하면 다시 연결하고 마이크 권한을 확인하세요.",
    cancelPreparing: "준비 취소",
    front: "녹음 중에는 앱을 앞으로 유지하세요.",
    connectedFooter: "휴대폰이 소리를 수집하고 PC가 인식합니다.",
    wait: "대기 중",
    processing: "처리 중…",
    disconnected: "연결 안 됨",
    servicePlaceholder: "HTTPS 서비스 주소",
  },
} satisfies Record<PhoneLang, Record<string, string>>;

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
const PHONE_STYLE = String.raw`*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}[hidden]{display:none!important}
:root{font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;color:#202333;background:#f9f8f6;color-scheme:light}
body{margin:0;padding:calc(18px + env(safe-area-inset-top)) 20px calc(18px + env(safe-area-inset-bottom));min-height:100dvh}
main{width:100%;max-width:480px;margin:auto}header{display:flex;gap:11px;align-items:center;margin-bottom:18px}.logo{width:42px;height:42px;flex-shrink:0;border-radius:11px}.logo svg{width:100%;height:100%}h1{margin:0;color:#0c1754;font-size:21px;letter-spacing:.08em}.tagline{margin:4px 0 0;color:#646879;font-size:13px;line-height:1.4}
.connection{display:grid;grid-template-columns:minmax(0,1fr) auto;min-height:46px;align-items:center;gap:9px;margin-bottom:14px;padding:0 9px 0 13px;border:1px solid #e5e4e9;border-radius:12px;background:#fff}
#state,#stateReserve{grid-area:1/1;display:flex;align-items:center;gap:9px;min-width:0;flex:1;color:#646879;font-size:13px;line-height:1.5;padding:8px 0;overflow-wrap:anywhere}
#state:before,#stateReserve:before{width:7px;height:7px;flex:none;border-radius:50%;background:currentColor;content:""}
#state[data-tone=ready]{color:#24735a}#state[data-tone=working]{color:#2545ff}#state[data-tone=error]{color:#963716}
#state[data-tone=recording]:before{border-radius:1px}#state[data-tone=recording]{color:#b32b47}
button,input{font:inherit}button{cursor:pointer;min-height:44px}button:disabled{cursor:default}button:focus-visible,input:focus-visible,summary:focus-visible{outline:2px solid #2545ff;outline-offset:3px}.text-button{padding:7px 2px;border:0;background:none;color:#2545ff;font-size:13px;overflow-wrap:anywhere}.card{margin-bottom:14px;padding:17px;border:1px solid #e5e4e9;border-radius:16px;background:#fff}h2{margin:0 0 9px;color:#0c1754;font-size:16px}.help{margin:0 0 14px;color:#646879;font-size:13px;line-height:1.7}input{width:100%;min-width:0;padding:12px;border:1px solid #646879;border-radius:9px;background:#f9f8f6;color:#202333;font-size:16px;user-select:text}.primary,.secondary{width:100%;margin-top:9px;padding:12px;border-radius:9px;font-size:13px;font-weight:650}.primary{border:1px solid #0c1754;background:#0c1754;color:#fff}.secondary{border:1px solid #d7dbe7;background:#fff;color:#0c1754}#scanBox{margin-top:12px}video{width:100%;border-radius:12px;background:#101629}#transcript{height:145px;overflow:auto}#previewHint{margin:0;color:#646879;font-size:13px;line-height:1.7}#partial{margin:0;color:#202333;font-size:18px;line-height:1.7;white-space:pre-wrap;word-break:break-word;user-select:text}
#recordPanel{text-align:center;padding:4px 0 12px}#signal{display:flex;height:28px;align-items:center;justify-content:center;gap:4px;margin:2px 0 16px}#signal span{display:block;width:3px;border-radius:9px;background:#0c1754}#signal span:nth-child(1){height:10px}#signal span:nth-child(2){height:17px}#signal span:nth-child(3){height:25px}#signal span:nth-child(4){height:17px}#signal span:nth-child(5){height:10px}#hintSlot{display:grid;place-items:center}#stateReserve,#hintReserve{visibility:hidden}#captureHint,#hintReserve{grid-area:1/1;margin-bottom:18px;padding:6px 10px;border-radius:99px;background:#eef0f7;color:#646879;font-size:13px;line-height:1.45;max-width:100%;overflow-wrap:anywhere}#talk{width:148px;height:148px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:9px;margin:0 auto;border:7px solid #e8ebf4;outline:1px solid #d6dce9;border-radius:50%;background:#0c1754;color:#fff;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;transition:background .14s,transform .14s}#talk:not(.rec) .stop,#talk.rec svg:first-child,#captureHint[hidden]{display:none}#talk svg{width:30px;height:30px}#talkLabel{padding:0 3px;text-wrap:balance;font-size:13px;font-weight:650;line-height:1.35}#talk:disabled{border-color:#edf0f7;outline-color:#e4e8f1;background:#646879}#talk.rec{border-color:#f8e2e8;outline-color:#edbdc9;background:#b32b47;transform:scale(1.02)}#talk.preparing{background:#586994}footer{margin-top:3px;color:#646879;font-size:13px;line-height:1.6;text-align:center}.actions{display:flex;justify-content:center;gap:16px}.actions .text-button{margin-top:8px}details{margin-top:10px;color:#646879;text-align:left}summary{min-height:44px;padding:11px 0;text-align:center;font-size:13px;cursor:pointer}#serviceDetails .help{margin-bottom:8px}#serviceUrl,#code{font-size:16px;min-height:46px}#serviceForm button{min-height:46px}
#retry{display:grid;place-items:center;min-width:44px}#retry svg{width:19px;height:19px}
#pair{padding:12px 0 0;border:0;background:transparent}#pair h2{font-size:22px;line-height:1.35;letter-spacing:-.02em}
#pair .help{margin:10px 0 18px}#pairForm input,#serviceForm input{background:white}input::placeholder{color:#646879;opacity:1}
#pairForm button,#scanBtn,#scanCancel{min-height:48px;font-size:14px}#scanBtn{color:#2545ff;border-color:#e5e4e9}
#footerText{margin:8px 0}
#pair:not([hidden])~footer #footerText{display:none}
#serviceDetails{border-top:1px solid #e5e4e9}#serviceDetails summary{color:#2545ff}
#serviceError{color:#963716;margin:6px 0 0;overflow-wrap:anywhere}#serviceUrl[aria-invalid=true]{border-color:#963716}
#serviceDetails[open]{padding-bottom:14px}#serviceForm .secondary{background:#0c1754;color:white;border-color:#0c1754}
.actions{flex-wrap:wrap;gap:0 16px}#talkLabel,.help,#pair h2,footer{overflow-wrap:anywhere}
#talk:focus-visible{outline:2px solid #2545ff;outline-offset:3px}
@media(max-height:700px){body{padding-top:12px;padding-bottom:12px}header{margin-bottom:10px}.connection{margin-bottom:9px}#transcript{height:100px}#talk{width:126px;height:126px}#captureHint,#hintReserve{margin-bottom:10px}#recordPanel{padding-bottom:4px}}@media(prefers-reduced-motion:reduce){#talk{transition:none}}`;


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

// A worker cannot read localStorage. Keep only the resolved language (never a URL
// or pairing data) in a separate, scope-specific cache across shell upgrades.
const PHONE_LOCALE = String.raw`const LANGUAGE_CACHE = 'qingshuo-language:' + BASE;
const LANGUAGE_PATH = BASE + '/.qingshuo-language';
function pickLang(raw) {
  if (!raw) return null;
  const low = raw.toLowerCase();
  if (low.startsWith('zh')) return /tw|hk|hant/.test(low) ? 'zh-TW' : 'zh-CN';
  return ['en', 'ja', 'ko'].find((l) => low.startsWith(l)) || null;
}`;

const PHONE_CLIENT = String.raw`const ROOM_RE = /^(?:[0-9a-f]{12}|[0-9a-f]{32})$/;
const USB = LAN && !!window.QingshuoLanTransport && /^https:\/\/127\.0\.0\.1(?::\d+)?\/?$/.test(TRANSPORT.lanEndpoint);
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch {} },
  remove(key) { try { localStorage.removeItem(key); } catch {} }
};
${PHONE_LOCALE}
const LANG = pickLang(new URLSearchParams(location.search).get('lang')) || SERVER_LANG || pickLang(store.get('qingshuo-lang')) || pickLang(navigator.language) || 'zh-CN';
const L = STRINGS[LANG];
if (!LAN) {
  store.set('qingshuo-lang', LANG);
  // Best effort, including on the first visit before a worker controls this page.
  if (window.isSecureContext && 'caches' in window) {
    (async () => (await caches.open(LANGUAGE_CACHE)).put(LANGUAGE_PATH, new Response(LANG)))().catch(() => {});
  }
}
document.documentElement.lang = LANG;
document.title = L.appName;
document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', L.appName);
for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = L[el.dataset.i18n];
const $ = (id) => document.getElementById(id);
const stateEl = $('state'), partialEl = $('partial'), talk = $('talk'), talkLabel = $('talkLabel');
const pair = $('pair'), unpair = $('unpair'), installBtn = $('install'), code = $('code'), footerText = $('footerText');
$('retry').setAttribute('aria-label', L.reconnect);
$('retry').title = L.reconnect;
$('serviceUrl').setAttribute('aria-label', L.service);
$('serviceUrl').placeholder = L.servicePlaceholder;
$('video').setAttribute('aria-label', L.scanBtn);
for (const button of document.querySelectorAll('button[data-i18n]')) button.title = button.textContent;
// Use the page language rather than the browser's locale for form validation.
code.addEventListener('invalid', event => {
  event.preventDefault();
  code.focus();
  status(L.badCode, 'error');
});
$('transcript').setAttribute('aria-label', L.preview);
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
  stateEl.dataset.tone = tone || (text === L.connectedIdle || text === L.completed ? 'ready'
    : text === L.desktopOffline || text === L.error ? 'error'
    : [L.transcribing, L.polishing, L.sent, L.flush, L.micPreparing, L.busy].includes(text) ? 'working' : 'neutral');
}
function busyStatus(text, tone) {
  if (Date.now() < holdUntil) {
    queuedStatus = { text, tone };
    if (!statusTimer) statusTimer = setTimeout(() => { statusTimer = null; if (queuedStatus) status(queuedStatus.text, queuedStatus.tone); queuedStatus = null; }, holdUntil - Date.now() + 10);
  } else status(text, tone);
}
function supported() { return !!(window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.AudioWorkletNode && (window.AudioContext || window.webkitAudioContext)); }
function ready() { return supported() && peer && config && config.protocol === 2 && ws && ws.readyState === 1 && !session && !pendingPress && !permissionPending && !blocked && Date.now() >= holdUntil && !document.hidden && (desktopState === 'idle' || desktopState === 'error'); }
function render() {
  talk.disabled = !ready() && !pendingPress && !(session && session.phase === 'recording');
  talk.setAttribute('aria-pressed', session || pendingPress ? 'true' : 'false');
  const recording = !!(session && session.phase === 'recording' && session.frames);
  talk.classList.toggle('rec', recording);
  talk.classList.toggle('preparing', !!pendingPress && (!session || !session.frames));
  const idleLabel = !talk.disabled ? L.hold : !peer ? L.disconnected
    : desktopState === 'transcribing' || desktopState === 'polishing' ? L.processing : L.wait;
  talkLabel.textContent = session ? (session.phase === 'recording' ? (session.frames ? L.release : L.cancelPreparing) : L.flush)
    : pendingPress ? L.cancelPreparing : idleLabel;
  talk.title = talkLabel.textContent;
  if (footerText) footerText.textContent = recording ? L.front : L.connectedFooter;
  if (recording) status(L.recording, 'recording');
  talk.setAttribute('aria-label', talkLabel.textContent);
  const hint = $('captureHint');
  hint.hidden = !recording && !ready();
  hint.textContent = recording ? L.stopHint : L.captureHint;
  $('previewHint').hidden = !!partialEl.textContent;
}
function pairing(text) {
  pair.hidden = LAN || ROOM_RE.test(room);
  $('recordPanel').hidden = !LAN && !ROOM_RE.test(room);
  $('transcript').hidden = !LAN && !ROOM_RE.test(room);
  // Size the same grid row for both localized states before a tap starts recording.
  $('stateReserve').hidden = $('recordPanel').hidden;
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
  if (blocked || (!USB && navigator.onLine === false)) { status(L.offline, 'error'); return; }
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
      if (m.protocol !== 2 || m.capturePolicy !== 'raw-pcm' || m.echoCancellation !== false ||
          m.noiseSuppression !== false || m.autoGainControl !== false) {
        config = null; cancelCapture(L.configError, true); return;
      }
      config = { protocol: 2 };
      if (LAN) {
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
      clearTimeout(statusTimer); statusTimer = setTimeout(() => { statusTimer = null; busyStatus(queuedStatus?.text || (peer ? L.connectedIdle : L.desktopOffline), queuedStatus?.tone); queuedStatus = null; render(); }, 3050);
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
        if (m.state === 'error') busyStatus(typeof m.message === 'string' && m.message ? m.message : L.error, 'error');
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
    status(!USB && navigator.onLine === false ? L.offline : L.reconnecting, 'error');
    scheduleReconnect();
  };
}
function scheduleReconnect() { clearTimeout(reconnectTimer); if (!blocked && (USB || navigator.onLine !== false)) reconnectTimer = setTimeout(connect, Math.min(10000, 1000 + fails * 1000)); }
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
  const sock = ws;
  const requested = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  let media = null, ctx = null, node = null, source = null, blobUrl = null;
  const valid = () => pendingPress === press && peer && ws === sock && sock.readyState === 1 && !document.hidden;
  try {
    // Unlock audio synchronously inside the click gesture, before any permission await.
    ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    press.ctx = ctx;
    if (!Number.isInteger(ctx.sampleRate) || ctx.sampleRate < 16000 || ctx.sampleRate > 384000) throw new Error('qingshuo-rate');
    if (!ctx.audioWorklet) throw new Error('qingshuo-unsupported');
    const resumed = ctx.resume();
    void resumed.catch(() => {});
    media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: { ideal: 1 }, ...requested }, video: false });
    press.media = media;
    if (!valid()) { stopTracks(media); return; }
    // Missing settings mean unknown, not proof that a browser disabled the effect.
    const trackSettings = media.getAudioTracks()[0].getSettings?.() ?? {};
    const enabled = Object.keys(requested).filter(name => trackSettings[name] !== undefined && trackSettings[name] !== false);
    if (enabled.length) {
      const details = enabled.map(name => {
        const value = trackSettings[name];
        const reported = typeof value === 'string' ? JSON.stringify(value.slice(0, 48)) :
          typeof value === 'boolean' || typeof value === 'number' || value === null ? String(value) : 'invalid';
        return name + '=' + reported;
      });
      status(L.effectsError + details.join(', '), 'error'); return;
    }
    blobUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'text/javascript' }));
    await Promise.all([ctx.audioWorklet.addModule(blobUrl), resumed]);
    if (!valid()) return;
    if (ctx.state !== 'running') throw new Error('qingshuo-unsupported');
    node = new AudioWorkletNode(ctx, 'qingshuo-capture-v2', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' });
    source = ctx.createMediaStreamSource(media);
    const id = nextSessionId; nextSessionId = (nextSessionId + 1) >>> 0 || 1;
    const s = { id, pressToken: press.token, socket: sock, stream: media, ctx, node, source, blobUrl, queue: [], phase: 'recording', started: false, accepted: false, flushed: false, frames: 0, samples: 0, firstFrameMs: null, startedAt: press.startedAt, stopRequestedAt: null, drainedAt: null, acceptTimer: null, flushTimer: null, audioTimer: null, diagnostics: new Set(), startMessage: null };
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
    s.startMessage = { type: 'start', protocol: 2, id, capturePolicy: 'raw-pcm', requested, sampleRate: 16000, contextSampleRate: ctx.sampleRate, streamReadyMs: Math.max(0, Math.round(performance.now() - press.startedAt)), trackSettings };
    if (s.phoneTelemetry) s.startMessage.diagnosisDevice = diagnosisDevice();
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
window.addEventListener('offline', () => { if (!USB) { disconnect(); status(L.offline, 'error'); } });
window.addEventListener('online', () => { if (!USB && !blocked) connect(); });
window.addEventListener('pageshow', (ev) => { if (ev.persisted) connect(); });
if (!LAN) {
  $('serviceDetails').hidden = false;
  const serviceUrl = $('serviceUrl'), serviceError = $('serviceError');
  serviceUrl.value = location.origin + BASE;
  function invalidService() {
    serviceUrl.setAttribute('aria-invalid', 'true');
    serviceError.hidden = false;
    serviceError.textContent = L.badService;
    serviceUrl.focus();
    serviceError.scrollIntoView({ block: 'nearest' });
  }
  serviceUrl.addEventListener('invalid', event => { event.preventDefault(); invalidService(); });
  serviceUrl.addEventListener('input', () => {
    serviceUrl.removeAttribute('aria-invalid');
    serviceError.hidden = true;
    serviceError.textContent = '';
  });
  $('serviceForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    try {
      const u = new URL(serviceUrl.value.trim());
      if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) throw new Error('invalid');
      u.pathname = u.pathname.replace(/\/+$/, '').replace(/\/app$/, '') + '/app';
      leaveCapture(); location.assign(u.href);
    } catch { invalidService(); }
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
  return JSON.stringify({ name: STRINGS[l].appName, short_name: STRINGS[l].brand, description: STRINGS[l].appDesc,
    start_url: base + "/app", scope: base + "/", display: "standalone", orientation: "portrait",
    background_color: "#f9f8f6", theme_color: "#f9f8f6", lang: l,
    icons: [{ src: base + "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: base + "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" }] });
}

/** Cache only unpaired shell and static icons. Never cache pairing URLs, health, or WebSocket requests. */
export function swJs(base: string): string {
  return `const BASE = ${inlineJson(base)};
${PHONE_LOCALE}
const CACHE = "qingshuo-shell-v3:" + BASE;
const offline = ${inlineJson(Object.fromEntries(PHONE_LANGS.map(lang => [lang, STRINGS[lang].offline])))};
const APP = BASE + "/app";
const STATIC = ["/manifest.webmanifest", "/icon-192.png", "/icon-512.png"].map((p) => BASE + p);
// A cached browser-language shell would override the last page selection on startup.
// Request a neutral unpaired shell so its normal localStorage lookup wins instead.
const neutralShell = () => new Request(APP, { headers: { "Accept-Language": "*" } });
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll([neutralShell(), ...STATIC])).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => (k.startsWith("qingshuo-shell-") && k.endsWith(":" + BASE) && k !== CACHE)).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
async function fallback(path, requested) {
  let saved;
  try {
    const hit = await caches.match(path, { cacheName: CACHE });
    if (hit) return hit;
    const stored = await caches.match(LANGUAGE_PATH, { cacheName: LANGUAGE_CACHE });
    if (stored) saved = pickLang(await stored.text());
  } catch { /* Storage may be unavailable even when a worker is running. */ }
  const language = requested || saved || pickLang(self.navigator.language) || "zh-CN";
  return new Response(offline[language], { status: 503, headers: {
    "content-type": "text/plain; charset=utf-8", "content-language": language, "cache-control": "no-store"
  } });
}
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  const app = url.pathname === APP || url.pathname === BASE + "/";
  if (!app && !STATIC.includes(url.pathname)) return;
  // Only language-only shell URLs may use the fallback. Never cache a query.
  if (url.search && (!app || Array.from(url.searchParams).length !== 1 || !url.searchParams.has("lang"))) return;
  const path = app ? APP : url.pathname;
  const offlineResponse = () => fallback(path, pickLang(url.searchParams.get("lang")));
  e.respondWith(fetch(e.request).then((res) => {
    if (app && res.status === 503) return offlineResponse();
    if (app && res.ok && !url.search) {
      // Restore an evicted shell on a successful visit without storing the localized response.
      e.waitUntil(caches.open(CACHE).then(async c => {
        if (!await c.match(APP)) await c.add(neutralShell());
      }).catch(() => {}));
    } else if (!app && res.ok) {
      const copy = res.clone();
      e.waitUntil(caches.open(CACHE).then((c) => c.put(path, copy)).catch(() => {}));
    }
    return res;
  }, offlineResponse));
});`;
}

export function phonePage(room: string | null, base: string, lang?: string | null, transport?: PhoneTransport): string {
  const serverLang = resolvePhoneLang(lang);
  const L = STRINGS[serverLang ?? "zh-CN"];
  const resources = transport ? "" : `<link rel="manifest" href="${base}/manifest.webmanifest" /><link rel="apple-touch-icon" href="${base}/icon-192.png" /><link rel="icon" href="${base}/icon-192.png" />`;
  return `<!doctype html>
<html lang="${serverLang ?? "zh-CN"}"><head>
<meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="theme-color" content="#f9f8f6" /><meta name="mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-capable" content="yes" /><meta name="apple-mobile-web-app-title" content="${L.appName}" />
${resources}<title>${L.appName}</title><style>${PHONE_STYLE}</style></head>
<body><main>
<header id="phoneHeader"><div class="logo" aria-hidden="true">${PRODUCT_LOGO}</div><div><h1 data-i18n="brand">${L.brand}</h1><p class="tagline" data-i18n="appDesc">${L.appDesc}</p></div></header>
<div class="connection"><span id="state" role="status" aria-live="polite">${L.connecting}</span><span id="stateReserve" data-i18n="recording" aria-hidden="true" hidden></span><button type="button" id="retry" class="text-button" aria-label="${L.reconnect}" title="${L.reconnect}"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 5v5h-5M20 10a8 8 0 1 0-.5 6"/></svg></button></div>
<section id="pair" class="card" hidden><h2 data-i18n="pairTitle">${L.pairTitle}</h2><p class="help" data-i18n="pairHelp">${L.pairHelp}</p>
<form id="pairForm"><input id="code" aria-label="${L.codePlaceholder}" placeholder="${L.codePlaceholder}" type="text" inputmode="text" maxlength="32" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" pattern="(?:[0-9a-fA-F]{12}|[0-9a-fA-F]{32})" required /><button type="submit" class="primary" data-i18n="codeBtn">${L.codeBtn}</button></form>
<button type="button" id="scanBtn" class="secondary" data-i18n="scanBtn">${L.scanBtn}</button><div id="scanBox" hidden><video id="video" aria-label="${L.scanBtn}" autoplay muted playsinline></video><button type="button" id="scanCancel" class="secondary" data-i18n="scanCancel">${L.scanCancel}</button></div></section>
<section id="transcript" class="card" aria-label="${L.preview}" hidden><p id="previewHint" data-i18n="preview">${L.preview}</p><p id="partial" aria-live="polite"></p></section>
<section id="recordPanel" hidden><div id="signal" aria-hidden="true"><span></span><span></span><span></span><span></span><span></span></div><div id="hintSlot"><span id="hintReserve" data-i18n="captureHint" aria-hidden="true"></span><div id="captureHint">${L.captureHint}</div></div><button type="button" id="talk" disabled title="${L.hold}" aria-label="${L.hold}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/></svg><svg class="stop" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/></svg><span id="talkLabel">${L.hold}</span></button></section>
<footer><p id="footerText" data-i18n="connectedFooter">${L.connectedFooter}</p><div class="actions"><button type="button" id="unpair" class="text-button" hidden data-i18n="unpair">${L.unpair}</button><button type="button" id="install" class="text-button" hidden data-i18n="install">${L.install}</button></div>
<details id="serviceDetails" hidden><summary data-i18n="service">${L.service}</summary><p class="help" data-i18n="serviceHelp">${L.serviceHelp}</p><form id="serviceForm"><input id="serviceUrl" placeholder="${L.servicePlaceholder}" type="url" inputmode="url" autocomplete="url" aria-label="${L.service}" aria-describedby="serviceError" required /><p id="serviceError" role="alert" hidden></p><button type="submit" class="secondary" data-i18n="saveService">${L.saveService}</button></form></details></footer>
</main><script>
const BASE = ${inlineJson(base)}, ROOM = ${inlineJson(room)}, SERVER_LANG = ${inlineJson(serverLang)};
const TRANSPORT = ${inlineJson(transport ?? null)}, LAN = !!TRANSPORT;
const STRINGS = ${inlineJson(STRINGS)}, WORKLET_SOURCE = ${inlineJson(CAPTURE_WORKLET)};
${PHONE_CLIENT}
</script></body></html>`;
}
