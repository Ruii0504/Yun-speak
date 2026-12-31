import { LANGUAGE_COLUMN, WORKSPACE_COPY, type WorkspaceKey } from "./workspaceCopy";
import { VOICE_COPY, type VoiceKey } from "./voiceCopy";
import { makeTranslator, resolveLanguage, type Translator as SharedTranslator } from "../../shared/i18n";
import type { UiLanguage } from "../../shared/types";

/** 产品展示名独立于现有 preload、存储与安装包身份。 */
export const PRODUCT_NAME = "轻说";

const LAN_COPY = {
  "zh-CN": {
    "remoteMic.address": "电脑连接地址",
    "remoteMic.usb": "USB 数据线直连（127.0.0.1）",
    "remoteMic.usbSteps": "用 USB 数据线连接手机，开启 USB 调试，在电脑上运行以下命令，然后扫码。",
    "remoteMic.copyCommand": "复制命令",
    "remoteMic.commandCopied": "已复制命令",
    "remoteMic.commandCopyFailed": "复制失败，请手动复制命令。",
    "remoteMic.link": "备用完整链接",
    "remoteMic.copy": "复制完整链接",
    "remoteMic.copied": "已复制完整链接",
    "remoteMic.copyFailed": "复制失败，请选中下方完整链接手动复制。",
    "remoteMic.copyHint": "在轻说安卓 App 中粘贴完整链接，保留末尾 #fp= 证书指纹。配对链接请勿分享给他人。",
    "remoteMic.starting": "正在准备局域网连接与二维码…",
    "remoteMic.unavailable": "局域网连接尚未就绪，请关闭后重新开启手机麦克风。",
    "remoteMic.troubleshoot": "连接不上？",
    "remoteMic.network": "手机与电脑需连接同一局域网。电脑可用网线；手机请使用能访问电脑的 Wi-Fi。多网卡时切换电脑连接地址重新扫码，并检查 VPN、访客网络或 AP 隔离。",
    "remoteMic.permissions": "请允许轻说通过系统防火墙，并在安卓 App 中允许相机扫码和麦克风权限；电脑需保持唤醒。",
    "remoteMic.certificate": "请优先使用轻说安卓 App 扫码，完整链接中的证书指纹用于校验电脑身份。浏览器仅作辅助，证书或麦克风权限可能阻止连接；若 App 提示证书不匹配，请回电脑重新扫码。"
  },
  "zh-TW": {
    "remoteMic.address": "電腦連接位址",
    "remoteMic.usb": "USB 傳輸線直連（127.0.0.1）",
    "remoteMic.usbSteps": "用 USB 傳輸線連接手機，開啟 USB 偵錯，在電腦上執行以下指令，然後掃碼。",
    "remoteMic.copyCommand": "複製指令",
    "remoteMic.commandCopied": "已複製指令",
    "remoteMic.commandCopyFailed": "複製失敗，請手動複製指令。",
    "remoteMic.link": "備用完整連結",
    "remoteMic.copy": "複製完整連結",
    "remoteMic.copied": "已複製完整連結",
    "remoteMic.copyFailed": "複製失敗，請選取下方完整連結手動複製。",
    "remoteMic.copyHint": "在輕說安卓 App 貼上完整連結，保留末尾 #fp= 憑證指紋。請勿分享配對連結。",
    "remoteMic.starting": "正在準備區域網路連接與 QR 碼…",
    "remoteMic.unavailable": "區域網路連接尚未就緒，請關閉後重新開啟手機麥克風。",
    "remoteMic.troubleshoot": "無法連接？",
    "remoteMic.network": "手機與電腦需連接同一區域網路。電腦可用網路線；手機請使用能存取電腦的 Wi-Fi。多網卡時切換電腦位址重新掃碼，並檢查 VPN、訪客網路或 AP 隔離。",
    "remoteMic.permissions": "請允許輕說通過系統防火牆，並在安卓 App 允許相機掃碼和麥克風權限；電腦需保持喚醒。",
    "remoteMic.certificate": "請優先使用輕說安卓 App 掃碼，完整連結的憑證指紋用於驗證電腦身分。瀏覽器僅供輔助，憑證或麥克風權限可能阻止連接；App 提示憑證不符時，請回電腦重新掃碼。"
  },
  "en": {
    "remoteMic.address": "Computer connection address",
    "remoteMic.usb": "Direct USB connection (127.0.0.1)",
    "remoteMic.usbSteps": "Connect the phone by USB, enable USB debugging, run this command on your computer, then scan the QR code.",
    "remoteMic.copyCommand": "Copy command",
    "remoteMic.commandCopied": "Command copied",
    "remoteMic.commandCopyFailed": "Copy failed. Copy the command manually.",
    "remoteMic.link": "Full connection link",
    "remoteMic.copy": "Copy full link",
    "remoteMic.copied": "Full link copied",
    "remoteMic.copyFailed": "Copy failed. Select the full link below and copy it manually.",
    "remoteMic.copyHint": "Paste the full link into the 轻说 Android app. Keep the #fp= certificate fingerprint at the end. Keep this pairing link private.",
    "remoteMic.starting": "Preparing the LAN connection and QR code…",
    "remoteMic.unavailable": "The LAN connection is not ready. Turn the phone microphone off and on to retry.",
    "remoteMic.troubleshoot": "Trouble connecting?",
    "remoteMic.network": "Use the same LAN. The computer may use Ethernet; the phone must use Wi-Fi that can reach it. Try another computer address if multiple adapters are available. Check VPNs, guest networks and AP isolation.",
    "remoteMic.permissions": "Allow 轻说 through the system firewall, allow camera and microphone access in the Android app, and keep the computer awake.",
    "remoteMic.certificate": "Use the 轻说 Android app to scan. The full link includes a certificate fingerprint to verify the computer. Browsers are an auxiliary option: certificate or microphone restrictions may block them. If the app reports a certificate mismatch, scan again from the computer."
  },
  "ja": {
    "remoteMic.address": "PC の接続アドレス",
    "remoteMic.usb": "USB ケーブルで直接接続（127.0.0.1）",
    "remoteMic.usbSteps": "スマホを USB ケーブルで接続し、USB デバッグを有効にします。PC で次のコマンドを実行してから QR コードを読み取ります。",
    "remoteMic.copyCommand": "コマンドをコピー",
    "remoteMic.commandCopied": "コマンドをコピーしました",
    "remoteMic.commandCopyFailed": "コピーできません。コマンドを手動でコピーしてください。",
    "remoteMic.link": "完全な接続リンク",
    "remoteMic.copy": "リンク全体をコピー",
    "remoteMic.copied": "コピーしました",
    "remoteMic.copyFailed": "コピーできません。下のリンク全体を選択してコピーしてください。",
    "remoteMic.copyHint": "轻说 Android アプリにリンク全体を貼り付け、末尾の #fp= 証明書指紋を残してください。リンクは共有しないでください。",
    "remoteMic.starting": "LAN 接続と QR コードを準備中…",
    "remoteMic.unavailable": "LAN 接続の準備ができていません。スマホのマイクを一度オフにして再度オンにしてください。",
    "remoteMic.troubleshoot": "接続できない場合",
    "remoteMic.network": "同じ LAN を使用してください。PC は有線でも構いません。スマホは PC に到達できる Wi-Fi を使用してください。複数のアドレスがある場合は切り替え、VPN、ゲストネットワーク、AP 分離を確認してください。",
    "remoteMic.permissions": "ファイアウォールで轻说を許可し、Android アプリでカメラとマイクを許可してください。PC をスリープさせないでください。",
    "remoteMic.certificate": "轻说 Android アプリでのスキャンを推奨します。完全なリンクの証明書指紋で PC を確認します。ブラウザーは補助用で、証明書やマイクの制限で接続できない場合があります。アプリが証明書の不一致を表示したら PC から再スキャンしてください。"
  },
  "ko": {
    "remoteMic.address": "컴퓨터 연결 주소",
    "remoteMic.usb": "USB 케이블 직접 연결 (127.0.0.1)",
    "remoteMic.usbSteps": "USB 케이블로 휴대폰을 연결하고 USB 디버깅을 켜세요. 컴퓨터에서 다음 명령을 실행한 후 QR 코드를 스캔하세요.",
    "remoteMic.copyCommand": "명령 복사",
    "remoteMic.commandCopied": "명령이 복사되었습니다.",
    "remoteMic.commandCopyFailed": "복사하지 못했습니다. 명령을 직접 복사하세요.",
    "remoteMic.link": "전체 연결 링크",
    "remoteMic.copy": "전체 링크 복사",
    "remoteMic.copied": "전체 링크 복사됨",
    "remoteMic.copyFailed": "복사하지 못했습니다. 아래 링크 전체를 선택하여 직접 복사하세요.",
    "remoteMic.copyHint": "轻说 Android 앱에 전체 링크를 붙여넣고 끝의 #fp= 인증서 지문을 유지하세요. 연결 링크를 공유하지 마세요.",
    "remoteMic.starting": "LAN 연결과 QR 코드를 준비하는 중…",
    "remoteMic.unavailable": "LAN 연결이 준비되지 않았습니다. 휴대폰 마이크를 껐다가 다시 켜세요.",
    "remoteMic.troubleshoot": "연결이 안 되나요?",
    "remoteMic.network": "같은 LAN을 사용하세요. 컴퓨터는 유선도 가능합니다. 휴대폰은 컴퓨터에 접근 가능한 Wi-Fi를 사용하세요. 여러 주소가 있으면 바꿔 보고 VPN, 게스트 네트워크 및 AP 격리를 확인하세요.",
    "remoteMic.permissions": "방화벽에서 轻说를 허용하고 Android 앱에서 카메라와 마이크를 허용하세요. 컴퓨터가 절전 모드로 들어가지 않게 하세요.",
    "remoteMic.certificate": "轻说 Android 앱으로 스캔하세요. 전체 링크의 인증서 지문으로 컴퓨터를 확인합니다. 브라우저는 보조 수단이며 인증서나 마이크 제한으로 연결되지 않을 수 있습니다. 앱에서 인증서 불일치를 알리면 컴퓨터에서 다시 스캔하세요."
  }
} as const;

type RemoteMicKey = keyof typeof LAN_COPY["zh-CN"];
export const DIAGNOSIS_EXPORT_COPY = {
  "zh-CN": {
    "diagnosis.export.fixed": "导出到固定目录",
    "diagnosis.export.change": "更改导出目录",
    "diagnosis.export.directory": "当前导出目录：{path}",
    "diagnosis.export.saved": "已导出到：{path}",
    "diagnosis.export.changed": "导出目录已更改为：{path}"
  },
  "zh-TW": {
    "diagnosis.export.fixed": "匯出至固定目錄",
    "diagnosis.export.change": "變更匯出目錄",
    "diagnosis.export.directory": "目前匯出目錄：{path}",
    "diagnosis.export.saved": "已匯出至：{path}",
    "diagnosis.export.changed": "匯出目錄已變更為：{path}"
  },
  "en": {
    "diagnosis.export.fixed": "Export to fixed folder",
    "diagnosis.export.change": "Change export folder",
    "diagnosis.export.directory": "Current export folder: {path}",
    "diagnosis.export.saved": "Exported to: {path}",
    "diagnosis.export.changed": "Export folder changed to: {path}"
  },
  "ja": {
    "diagnosis.export.fixed": "固定フォルダーにエクスポート",
    "diagnosis.export.change": "保存先を変更",
    "diagnosis.export.directory": "現在の保存先：{path}",
    "diagnosis.export.saved": "エクスポート先：{path}",
    "diagnosis.export.changed": "保存先を変更しました：{path}"
  },
  "ko": {
    "diagnosis.export.fixed": "고정 폴더로 내보내기",
    "diagnosis.export.change": "내보내기 폴더 변경",
    "diagnosis.export.directory": "현재 내보내기 폴더: {path}",
    "diagnosis.export.saved": "내보낸 위치: {path}",
    "diagnosis.export.changed": "내보내기 폴더 변경됨: {path}"
  }
} as const;
type DiagnosisExportKey = keyof typeof DIAGNOSIS_EXPORT_COPY["en"];

export type Translator = (key: Parameters<SharedTranslator>[0] | RemoteMicKey | DiagnosisExportKey | WorkspaceKey | VoiceKey | "voice.locale", vars?: Record<string, string | number>) => string;

const FRONTEND_COPY: Record<Exclude<UiLanguage, "system">, Partial<Record<Parameters<SharedTranslator>[0], string>>> = {
  "zh-CN": {
    "settings.remoteMicHint": "手机与电脑连接同一局域网，用轻说安卓 App 扫码说话。",
    "settings.remoteMicModeHint": "手机与电脑连接同一局域网，用轻说安卓 App 扫码说话。",
    "settings.remoteMicScan": "用轻说安卓 App 扫码",
    "settings.remoteMicSteps": "手机与电脑连接同一局域网。在轻说安卓 App 中扫码连接，允许麦克风权限后点击开始录音，再次点击结束并发送到电脑。",
    "settings.about.privacyDesc": "设置、词典与历史记录保存在本机。手机麦克风通过同一局域网连接；语音识别和润色按所选服务处理。"
  },
  "zh-TW": {
    "settings.remoteMicHint": "手機與電腦連接同一區域網路，用輕說安卓 App 掃碼說話。",
    "settings.remoteMicModeHint": "手機與電腦連接同一區域網路，用輕說安卓 App 掃碼說話。",
    "settings.remoteMicScan": "用輕說安卓 App 掃碼",
    "settings.remoteMicSteps": "手機與電腦連接同一區域網路。在輕說安卓 App 掃碼連接，允許麥克風權限後點擊開始錄音，再次點擊結束並傳送到電腦。",
    "settings.about.privacyDesc": "設定、詞典與歷史記錄儲存在本機。手機麥克風透過同一區域網路連接；語音辨識和潤色依所選服務處理。"
  },
  "en": {
    "settings.remoteMicHint": "Connect your phone and computer to the same LAN, then scan with the 轻说 Android app.",
    "settings.remoteMicModeHint": "Connect your phone and computer to the same LAN, then scan with the 轻说 Android app.",
    "settings.remoteMicScan": "Scan with the 轻说 Android app",
    "settings.remoteMicSteps": "Connect phone and PC to the same LAN. Scan with the 轻说 Android app and allow microphone access. Tap to start recording; tap again to stop and send to your computer.",
    "settings.about.privacyDesc": "Settings, dictionary and history are stored on this computer. The phone microphone connects over the same LAN. Recognition and polishing use your selected services."
  },
  "ja": {
    "settings.remoteMicHint": "スマホと PC を同じ LAN に接続し、軽説（轻说）Android アプリでスキャンします。",
    "settings.remoteMicModeHint": "スマホと PC を同じ LAN に接続し、軽説（轻说）Android アプリでスキャンします。",
    "settings.remoteMicScan": "轻说 Android アプリでスキャン",
    "settings.remoteMicSteps": "スマホと PC を同じ LAN に接続し、轻说 Android アプリでスキャンしてマイクを許可します。タップして録音を開始し、もう一度タップして終了・送信します。",
    "settings.about.privacyDesc": "設定、辞書、履歴はこの PC に保存されます。スマホのマイクは同じ LAN で接続します。音声認識と文章の整形には選択したサービスを使用します。"
  },
  "ko": {
    "settings.remoteMicHint": "휴대폰과 컴퓨터를 같은 LAN에 연결하고 轻说 Android 앱으로 스캔하세요.",
    "settings.remoteMicModeHint": "휴대폰과 컴퓨터를 같은 LAN에 연결하고 轻说 Android 앱으로 스캔하세요.",
    "settings.remoteMicScan": "轻说 Android 앱으로 스캔",
    "settings.remoteMicSteps": "휴대폰과 PC를 같은 LAN에 연결하고 轻说 Android 앱으로 스캔하여 마이크를 허용하세요. 탭하여 녹음을 시작하고 다시 탭하여 종료 및 전송하세요.",
    "settings.about.privacyDesc": "설정, 사전, 기록은 이 컴퓨터에 저장됩니다. 휴대폰 마이크는 같은 LAN으로 연결됩니다. 음성 인식과 문장 다듬기는 선택한 서비스에서 처리됩니다."
  }
};

export function getT(uiLanguage: UiLanguage, systemLocale: string): Translator {
  const lang = resolveLanguage(uiLanguage, systemLocale);
  const translate = makeTranslator(lang);
  return (key, vars) => {
    if (key.startsWith("ui.")) {
      const text = WORKSPACE_COPY[key as WorkspaceKey][LANGUAGE_COLUMN[lang]];
      return text.replace(/\{(\w+)\}/g, (match, name: string) => String(vars?.[name] ?? match));
    }
    if (key.startsWith("diagnosis.export.")) {
      const text = DIAGNOSIS_EXPORT_COPY[lang][key as DiagnosisExportKey];
      return text.replace(/\{(\w+)\}/g, (match, name: string) => String(vars?.[name] ?? match));
    }
    if (key === "app.name") return PRODUCT_NAME;
    if (key === "app.tagline") return VOICE_COPY[lang]["voice.tag"];
    if (key === "voice.locale") return lang;
    if (key.startsWith("voice.")) {
      const localized = VOICE_COPY[lang as Exclude<UiLanguage, "system">] as Record<string, string>;
      return (localized[key] ?? key).replace(/\{(\w+)\}/g, (match: string, name: string) => String(vars?.[name] ?? match));
    }
    if (key.startsWith("remoteMic.")) return LAN_COPY[lang][key as RemoteMicKey];
    const sharedKey = key as Parameters<SharedTranslator>[0];
    const overrides = FRONTEND_COPY[lang];
    const override = overrides[sharedKey];
    if (override !== undefined) return override;
    // 说明文案里出现的磁盘路径按原文返回，与实际存储位置保持一致。
    return translate(sharedKey, vars);
  };
}

