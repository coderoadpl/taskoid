const AUTH_BASE_PATH = '/api/auth';
const emailAuthPaths = { signUp: '/sign-up/email', signIn: '/sign-in/email' } as const;

export const authRequest = (baseUrl: string, path: string, body?: unknown, headers: Record<string, string> = {}): Request =>
  new Request(new URL(`${AUTH_BASE_PATH}${path}`, baseUrl), body === undefined
    ? { headers: { origin: baseUrl, ...headers } }
    : { method: 'POST', headers: { 'content-type': 'application/json', origin: baseUrl, ...headers }, body: JSON.stringify(body) });

export const emailAuthRequest = (baseUrl: string, operation: keyof typeof emailAuthPaths, body: unknown): Request =>
  authRequest(baseUrl, emailAuthPaths[operation], body);

/** The `Cookie` header a browser would send back; cleared cookies are left out. */
export const cookieHeader = (response: Response): string =>
  response.headers.getSetCookie()
    .map((entry) => entry.split(';')[0] ?? '')
    .filter((pair) => !pair.endsWith('='))
    .join('; ');
