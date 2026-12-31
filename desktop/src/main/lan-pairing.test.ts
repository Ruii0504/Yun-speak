import { beforeAll, describe, expect, it } from "vitest";
import selfsigned from "selfsigned";
import type { NetworkInterfaceInfo } from "node:os";
import { certificateFingerprint, discoverLanAddresses, isLoopbackIpv4, isPrivateLanIpv4, lanPairingUrl, reusableLanCertificate, usbPairingUrl } from "./lan-pairing";

const nic = (address: string, extra: Partial<NetworkInterfaceInfo> = {}): NetworkInterfaceInfo => ({ address, family: "IPv4", internal: false, netmask: "255.255.255.0", mac: "00:00:00:00:00:00", cidr: address + "/24", ...extra } as NetworkInterfaceInfo);

describe("LAN pairing authority", () => {
  it("keeps USB pairing distinct from LAN discovery", () => {
    expect(isPrivateLanIpv4("127.0.0.1")).toBe(false);
    expect(discoverLanAddresses({ USB: [nic("127.0.0.1")] })).toEqual([]);
    expect(isLoopbackIpv4("127.0.0.1")).toBe(true);
    for (const ip of ["127.0.0.2", "127.1", "localhost", "::1", "::ffff:127.0.0.1", "0.0.0.0"]) expect(isLoopbackIpv4(ip)).toBe(false);
    const token = "ab".repeat(16), fingerprint = "cd".repeat(32);
    expect(usbPairingUrl(43117, token, fingerprint)).toBe(`https://127.0.0.1:43117/?t=${token}#fp=${fingerprint}`);
    expect(() => lanPairingUrl("127.0.0.1", 43117, token, fingerprint)).toThrow();
    expect(() => usbPairingUrl(0, token, fingerprint)).toThrow();
    expect(() => usbPairingUrl(43117, "x", fingerprint)).toThrow();
    expect(() => usbPairingUrl(43117, token, "x")).toThrow();
  });
  it("accepts only canonical RFC1918 IPv4 authorities", () => {
    for (const ip of ["10.0.0.1", "172.16.0.1", "172.31.255.254", "192.168.1.20"]) expect(isPrivateLanIpv4(ip), ip).toBe(true);
    for (const ip of ["127.0.0.1", "169.254.1.1", "172.15.1.1", "172.32.1.1", "8.8.8.8", "192.168.001.1", "192.168.1.256", "10.1.1", "::1", "192.168.1.1@evil.example"]) expect(isPrivateLanIpv4(ip), ip).toBe(false);
  });
  it("prefers physical networks, keeps virtual choices, and deduplicates addresses", () => {
    expect(discoverLanAddresses({
      "vEthernet (WSL)": [nic("172.20.0.1")],
      "Tunnel VPN": [nic("10.0.0.2")],
      "Wi-Fi": [nic("192.168.1.9"), nic("192.168.1.9"), nic("::1", { family: "IPv6" })],
      "Other": [nic("192.168.2.9"), nic("127.0.0.1", { internal: true }), nic("8.8.8.8")],
    })).toEqual([
      { address: "192.168.1.9", label: "Wi-Fi" }, { address: "192.168.2.9", label: "Other" },
      { address: "10.0.0.2", label: "Tunnel VPN" }, { address: "172.20.0.1", label: "vEthernet (WSL)" },
    ]);
  });
  it("puts the certificate pin only in the scanner fragment", () => {
    const url = new URL(lanPairingUrl("192.168.1.9", 43117, "ab".repeat(16), "cd".repeat(32)));
    expect(url.origin).toBe("https://192.168.1.9:43117");
    expect(url.search).toBe("?t=" + "ab".repeat(16));
    expect(url.hash).toBe("#fp=" + "cd".repeat(32));
    for (const args of [["8.8.8.8", 43117, "ab".repeat(16), "cd".repeat(32)], ["192.168.1.9", 65536, "ab".repeat(16), "cd".repeat(32)], ["192.168.1.9", 43117, "x", "cd".repeat(32)], ["192.168.1.9", 43117, "ab".repeat(16), "x"]] as const) expect(() => lanPairingUrl(args[0], args[1], args[2], args[3])).toThrow();
  });
});

describe("persisted LAN certificate", () => {
  let one: { private: string; cert: string }, other: { private: string; cert: string };
  beforeAll(async () => {
    one = await selfsigned.generate([{ name: "commonName", value: "qingshuo.local" }], { keySize: 2048, notAfterDate: new Date(Date.now() + 7 * 86400000) });
    other = await selfsigned.generate([{ name: "commonName", value: "other.local" }], { keySize: 2048, notAfterDate: new Date(Date.now() + 7 * 86400000) });
  });
  it("reuses only the matching live certificate and rotates before expiration", () => {
    expect(certificateFingerprint(one.cert)).toMatch(/^[a-f0-9]{64}$/);
    expect(certificateFingerprint(one.cert)).not.toBe(certificateFingerprint(other.cert));
    expect(reusableLanCertificate(one.private, one.cert)).toBe(true);
    expect(reusableLanCertificate(other.private, one.cert)).toBe(false);
    expect(reusableLanCertificate(one.private, one.cert, Date.now() + 8 * 86400000)).toBe(false);
    expect(reusableLanCertificate(one.private, one.cert, 0)).toBe(false);
    expect(reusableLanCertificate("invalid", one.cert)).toBe(false);
    expect(reusableLanCertificate(one.private, "invalid")).toBe(false);
  });
});
