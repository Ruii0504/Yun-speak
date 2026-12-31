export function normalizeBaseUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return trimmed;
  try {
    const u = new URL(trimmed);
    return u.origin + u.pathname.replace(/\/+$/, "") + u.search;
  } catch {
    return trimmed;
  }
}
