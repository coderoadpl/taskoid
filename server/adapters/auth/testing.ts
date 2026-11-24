const emailAuthPaths = { signUp: '/api/auth/sign-up/email', signIn: '/api/auth/sign-in/email' } as const;

export const emailAuthRequest = (baseUrl: string, operation: keyof typeof emailAuthPaths, body: unknown): Request =>
  new Request(new URL(emailAuthPaths[operation], baseUrl), {
    method: 'POST', headers: { 'content-type': 'application/json', origin: baseUrl }, body: JSON.stringify(body),
  });
