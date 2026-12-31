// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import QRCode from "qrcode";
vi.mock("../api", () => ({ api: {} }));
import { lanMicAddresses, RemoteMicConnectionView, type LanMicInfo } from "./RemoteMicConnection";
import { RemoteMicPanel } from "./RemoteMicPanel";
import { RemoteAudioControls } from "../pages/settings/AudioPreferencesSection";
import { createPrototypePreferences, preferencesPatch } from "../pages/settings/prototypeTypes";
import { getT } from "../i18n";
import type { Settings } from "../../../shared/types";

const t = getT("zh-CN", "zh-CN");
const token = "12".repeat(16);
const url = "https://192.168.1.12:43117/?t=" + token + "#fp=" + "ab".repeat(32);
const secondUrl = "https://10.0.0.8:43117/?t=" + token + "#fp=" + "ab".repeat(32);
const usbUrl = url.replace("192.168.1.12", "127.0.0.1");
let info: LanMicInfo;
beforeAll(async () => { info = { running: true, url, qrDataUrl: await QRCode.toDataURL(url), clients: 0, lanAddresses: [ { address: "10.0.0.8", label: "以太网", url: secondUrl, qrDataUrl: await QRCode.toDataURL(secondUrl) }, { address: "192.168.1.12", label: "Wi-Fi", url, qrDataUrl: await QRCode.toDataURL(url) } ] }; });
const settings = { asrProvider: "openai", localModel: "sensevoice-small", remoteMicEnabled: true, remoteMicMode: "relay", remoteRelayUrl: "https://secret-relay.example", remoteRelayRoom: "secret-room" } as Settings;
const view = (remote: LanMicInfo | null, failed = false) => renderToStaticMarkup(<RemoteMicConnectionView t={t} remote={remote} failed={failed} />);

describe("production LAN phone microphone views", () => {
  it("switches from Wi-Fi to USB and copies the command and full link independently", async () => {
    const usb = { address: "127.0.0.1", label: "USB (127.0.0.1)", url: usbUrl, qrDataUrl: await QRCode.toDataURL(usbUrl) };
    const writeText = vi.fn(async () => {});
    const host = document.createElement("div");
    const root = createRoot(host);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    try {
      const remote = { ...info, lanAddresses: [...info.lanAddresses!, usb] };
      await act(async () => root.render(<RemoteMicConnectionView t={t} remote={remote} />));
      const select = host.querySelector("select")!;
      expect(select.value).toBe(url);
      await act(async () => {
        select.value = usbUrl;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(host.querySelector("img")!.src).toBe(usb.qrDataUrl);
      const buttons = host.querySelectorAll("button");
      await act(async () => buttons[0]!.click());
      await act(async () => buttons[1]!.click());
      expect(writeText.mock.calls).toEqual([["adb reverse tcp:43117 tcp:43117"], [usbUrl]]);
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });
  it("uses the default URL's real QR even if addresses arrive in another order", () => { const html = view(info); expect(html).toContain('src="' + info.qrDataUrl + '"'); expect(html).toContain(url); expect(html).toContain('value="' + url + '" selected=""'); expect(html).toContain("用轻说安卓 App 扫码"); expect(html).toContain("备用完整链接"); expect(html).toContain("等待手机连接"); expect(html).not.toMatch(/公网|中转|部署|配对码/); });
  it("supports the default url and qrDataUrl without the optional address list", () => { const remote = { ...info, lanAddresses: undefined }; expect(lanMicAddresses(remote)).toMatchObject([{ url, qrDataUrl: info.qrDataUrl }]); expect(view(remote)).not.toContain("<select"); });
  it("shows actual connected clients", () => { expect(view({ ...info, clients: 2 })).toContain("已连接 2 台设备"); });
  it("does not expose stale relay URLs, rooms or raw relay errors", () => { const html = view({ ...info, lanAddresses: undefined, url: "https://secret-relay.example/?room=secret-room", pairCode: "secret-room", error: "部署 https://secret-relay.example failed" }); expect(html).not.toMatch(/secret-relay|secret-room|部署|<img|<textarea/); expect(html).toContain("局域网连接尚未就绪"); });
  it("never substitutes an icon or sample QR for missing service data", () => { expect(view({ ...info, qrDataUrl: "", lanAddresses: [] })).not.toContain("<img"); expect(view(null)).toContain("正在准备"); expect(view(null, true)).toContain("局域网连接尚未就绪"); expect(view({ ...info, running: false })).not.toContain("<img"); });
  it("does not offer a malformed loopback, public relay or HTTP address", () => { for (const bad of ["https://127.0.0.1/?t=x", "https://relay.example/?t=x", "http://192.168.1.12/?t=x"]) expect(lanMicAddresses({ ...info, lanAddresses: undefined, url: bad })).toEqual([]); });
  it.each(["43117", "43126"])("shows the USB QR, link and actual ADB port %s", async port => {
    const url = usbUrl.replace("43117", port);
    const usb = { address: "127.0.0.1", label: "USB (127.0.0.1)", url, qrDataUrl: await QRCode.toDataURL(url) };
    const html = view({ ...info, ...usb, lanAddresses: [usb] });
    expect(html).toContain(usb.qrDataUrl);
    expect(html).toContain(url);
    expect(html).toContain("USB 数据线直连（127.0.0.1）");
    expect(html).toContain(`adb reverse tcp:${port} tcp:${port}`);
    expect(html).toContain("复制命令");
    expect(html).not.toContain("同一局域网");
    const mixed = view({ ...info, lanAddresses: [...info.lanAddresses!, usb] });
    expect(mixed).toContain('value="' + info.url + '" selected=""');
    expect(mixed).toContain(usb.label);
    expect(mixed).not.toContain("adb reverse");
  });
  it.each([
    ["other loopback", usbUrl.replace("127.0.0.1", "127.0.0.2")],
    ["localhost", usbUrl.replace("127.0.0.1", "localhost")],
    ["wildcard", usbUrl.replace("127.0.0.1", "0.0.0.0")],
    ["USB without port", usbUrl.replace(":43117", "")],
    ["USB without token", usbUrl.replace(/\?t=[^#]+/, "")],
    ["USB without fingerprint", usbUrl.split("#")[0]!],
    ["legacy link missing fingerprint", url.split("#")[0]!],
    ["empty fingerprint", url.replace(/#fp=.*/, "#fp=")],
    ["short fingerprint", url.slice(0, -1)],
    ["nonhex fingerprint", url.slice(0, -1) + "g"],
    ["legacy nonhex token", url.replace(token, "phone-token")],
    ["short token", url.replace(token, token.slice(0, -1))],
    ["long token", url.replace(token, token + "a")],
    ["missing explicit port", url.replace(":43117", "")],
    ["port zero", url.replace(":43117", ":0")],
    ["port out of range", url.replace(":43117", ":65536")],
    ["port alias with leading zero", url.replace(":43117", ":043117")],
    ["non-root path", url.replace("/?t=", "/app?t=")],
    ["extra query fields", url.replace("#fp=", "&room=x#fp=")],
    ["link-local IPv4", url.replace("192.168.1.12", "169.254.1.1")],
    ["carrier-grade NAT IPv4", url.replace("192.168.1.12", "100.64.1.1")],
    ["IPv6", url.replace("192.168.1.12", "[fd00::1]")],
    ["mDNS hostname", url.replace("192.168.1.12", "qingshuo.local")],
    ["IPv4 alias with leading zero", url.replace("192.168.1.12", "192.168.001.12")],
    ["non-RFC1918 IPv4", url.replace("192.168.1.12", "172.32.1.1")],
    ["trailing whitespace", url + "\n"],
  ])("hides an Android-incompatible pairing: %s", (_name, invalid) => {
    const badAddress = { address: "192.168.1.12", label: "Wi-Fi", url: invalid, qrDataUrl: info.qrDataUrl };
    const remote = { ...info, url: invalid, lanAddresses: [badAddress] };
    expect(lanMicAddresses(remote)).toEqual([]);
    expect(view(remote)).not.toMatch(/<img|<textarea|<select/);
    expect(view(remote)).toContain("局域网连接尚未就绪");
  });
  it.each(["10.0.0.1", "172.16.0.1", "172.31.255.254", "192.168.1.12"])("accepts a pinned RFC1918 pairing for %s", (host) => {
    const good = { ...info, url: url.replace("192.168.1.12", host), lanAddresses: undefined };
    expect(lanMicAddresses(good)).toHaveLength(1);
  });
  it("accepts an explicitly specified HTTPS port 443 without URL normalization", () => {
    expect(lanMicAddresses({ ...info, url: url.replace(":43117", ":443"), lanAddresses: undefined })).toHaveLength(1);
  });
  it("includes network, Android permissions and cautious browser certificate guidance", () => { const html = view(info); expect(html).toContain("防火墙"); expect(html).toContain("相机扫码和麦克风权限"); expect(html).toContain("AP 隔离"); expect(html).toContain("浏览器仅作辅助"); expect(html).toContain("证书或麦克风权限可能阻止连接"); expect(html).not.toContain("继续访问"); });
  it.each(["zh-CN", "zh-TW", "en", "ja", "ko"] as const)("keeps %s home/settings LAN-only for legacy settings", (language) => { for (const variant of ["home", "settings"] as const) { const translate = getT(language, language); const html = renderToStaticMarkup(<RemoteMicPanel t={translate} s={settings} update={() => undefined} variant={variant} />); expect(html).not.toMatch(/secret-relay|secret-room|value="relay"|公网|公網|中转|中轉|internet relay|インターネット中継|인터넷 중계/i); expect(html).toContain(translate("settings.remoteMicHint")); expect(translate("settings.remoteMicSteps")).not.toMatch(/继续访问|Proceed|公網|公网/); expect(translate("settings.about.privacyDesc")).not.toMatch(/公网|公網|中转|中轉|relay|中継|중계/); } });
  it("keeps the audio fallback free of sample QRs and relay controls", () => { const html = renderToStaticMarkup(<RemoteAudioControls value={{ deviceId: "", remoteEnabled: true, remoteMode: "relay", relayUrl: "https://secret-relay.example" }} onChange={() => undefined} />); expect(html).not.toMatch(/secret-relay|示例|公网|中转|<img|<select/); expect(html).toContain("正在准备"); });
  it("normalizes audio preferences and enables LAN without changing archived relay data", () => { const full = { ...settings, hotkeyHold: "RightCtrl", hotkeyTranslation: "RightAlt", translationTargetLanguage: "en" } as Settings; const before = createPrototypePreferences({ ...full, remoteMicEnabled: false }); expect(before.audio.remoteMode).toBe("lan"); const patch = preferencesPatch(before, { ...before, audio: { ...before.audio, remoteEnabled: true } }); expect(patch).toEqual({ remoteMicEnabled: true, remoteMicMode: "lan" }); });
});
