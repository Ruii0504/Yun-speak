/** Public phone microphone access needs a trusted HTTPS endpoint. HTTP is restricted to local tests. */
export function relayAddress(input: string): { base: string; websocket: string; origin: string } {
  if (!input.trim()) throw new Error("请先填写自己的轻说中转服务 HTTPS 地址");
  const url = new URL(input.includes("://") ? input.trim() : "https://" + input.trim());
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) throw new Error("公网中转必须使用 HTTPS 地址");
  if (url.username || url.password || url.search || url.hash) throw new Error("中转地址不能包含账号、查询参数或片段");
  const base = url.origin + url.pathname.replace(/\/+$/, "");
  return { base, websocket: base.replace(/^http/, "ws"), origin: url.origin };
}
