import { X509Certificate, createPrivateKey, createPublicKey } from "node:crypto";
import type { NetworkInterfaceInfo } from "node:os";

export function isLoopbackIpv4(ip: string): boolean {
  return ip === "127.0.0.1";
}

export function isPrivateLanIpv4(address: string): boolean {
  if (!/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(address)) return false;
  const octets = address.split(".");
  const parts = octets.map(Number);
  if (parts.some((part, i) => part > 255 || String(part) !== octets[i])) return false;
  const [first = -1, second = -1] = parts;
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

/** Keep virtual adapters selectable, while preferring the physical Wi-Fi/Ethernet network. */
export function discoverLanAddresses(nets: NodeJS.Dict<NetworkInterfaceInfo[]>): Array<{ address: string; label: string }> {
  const found = new Map<string, { address: string; label: string; score: number }>();
  for (const [name, interfaces] of Object.entries(nets)) {
    for (const net of interfaces ?? []) {
      if (net.family !== "IPv4" || net.internal || !isPrivateLanIpv4(net.address)) continue;
      const virtual = /virtual|vmware|vbox|vethernet|hyper-v|docker|wsl|vpn|tun|tap|tailscale|zerotier|clash|mihomo|loopback/i.test(name);
      const physical = /wi-?fi|wireless|wlan|ethernet|以太网|无线/i.test(name);
      const score = virtual ? 2 : physical ? 0 : 1;
      const prior = found.get(net.address);
      if (!prior || score < prior.score) found.set(net.address, { address: net.address, label: name, score });
    }
  }
  return [...found.values()].sort((a, b) => a.score - b.score || a.address.localeCompare(b.address)).map(({ address, label }) => ({ address, label }));
}

export function certificateFingerprint(cert: string): string {
  return new X509Certificate(cert).fingerprint256.replaceAll(":", "").toLowerCase();
}

export function reusableLanCertificate(key: string, cert: string, now = Date.now()): boolean {
  try {
    const x509 = new X509Certificate(cert);
    if (Date.parse(x509.validFrom) > now || Date.parse(x509.validTo) < now + 86_400_000) return false;
    const actual = createPublicKey(createPrivateKey(key)).export({ type: "spki", format: "der" });
    return actual.equals(x509.publicKey.export({ type: "spki", format: "der" }));
  } catch { return false; }
}

export function lanPairingUrl(address: string, port: number, token: string, fingerprint: string): string {
  if (!isPrivateLanIpv4(address)) throw new Error("无效的局域网配对参数");
  return pairingUrl(address, port, token, fingerprint);
}

export function usbPairingUrl(port: number, token: string, fingerprint: string): string {
  return pairingUrl("127.0.0.1", port, token, fingerprint);
}

function pairingUrl(address: string, port: number, token: string, fingerprint: string): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[0-9a-f]{32}$/.test(token) || !/^[0-9a-f]{64}$/.test(fingerprint)) throw new Error("无效的局域网配对参数");
  return "https://" + address + ":" + port + "/?t=" + token + "#fp=" + fingerprint;
}
