const PROBE_ORIGIN = 'https://taskoid.invalid';
const CONTROL_OR_BACKSLASH = /[\u0000-\u001f\u007f\\]/;

export const safeReturnTo = (raw: string | null | undefined): string | null => {
  if (raw === null || raw === undefined || !raw.startsWith('/') || raw.startsWith('//')) return null;
  if (CONTROL_OR_BACKSLASH.test(raw)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (decoded.startsWith('//') || CONTROL_OR_BACKSLASH.test(decoded)) return null;
  const url = new URL(raw, PROBE_ORIGIN);
  if (url.origin !== PROBE_ORIGIN) return null;
  if (url.pathname === '/login' || url.pathname.startsWith('/login/')) return null;
  const result = `${url.pathname}${url.search}${url.hash}`;
  if (!result.startsWith('/') || result.startsWith('//') || CONTROL_OR_BACKSLASH.test(result)) return null;
  if (new URL(result, PROBE_ORIGIN).origin !== PROBE_ORIGIN) return null;
  return result;
};
