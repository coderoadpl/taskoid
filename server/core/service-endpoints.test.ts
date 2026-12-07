import { describe, expect, it } from 'vitest';

import { resolveDatabaseUrl, resolveMailpitApiUrl, resolveMailpitSmtpPort } from './config.js';

describe('service endpoints', () => {
  it('uses the dev database and Mailpit endpoints by default', () => {
    expect(resolveDatabaseUrl({})).toBe('postgresql://taskoid:taskoid@localhost:46354/taskoid');
    expect(resolveMailpitSmtpPort({})).toBe(46325);
    expect(resolveMailpitApiUrl({})).toBe('http://localhost:46380');
  });

  it('uses the same environment variables as the CI service step', () => {
    const env = {
      DATABASE_URL: 'postgresql://taskoid:taskoid@localhost:38111/taskoid',
      MAILPIT_SMTP_PORT: '38113',
      MAILPIT_API_URL: 'http://localhost:38114',
      MAILPIT_API_PORT: '38115',
    };
    expect(resolveDatabaseUrl(env)).toBe(env.DATABASE_URL);
    expect(resolveMailpitSmtpPort(env)).toBe(38113);
    expect(resolveMailpitApiUrl(env)).toBe(env.MAILPIT_API_URL);
  });

  it('falls back to the configured dev stack Mailpit ports', () => {
    expect(resolveMailpitSmtpPort({ MAILPIT_SMTP_PORT: '41525' })).toBe(41525);
    expect(resolveMailpitApiUrl({ MAILPIT_API_PORT: '41580' })).toBe('http://localhost:41580');
    expect(resolveMailpitApiUrl({ MAILPIT_API_URL: '', MAILPIT_API_PORT: '41580' })).toBe('http://localhost:41580');
  });

  it('keeps the harness on Mailpit when SMTP_PORT points at another relay', () => {
    expect(resolveMailpitSmtpPort({ SMTP_PORT: '587', MAILPIT_SMTP_PORT: '45001' })).toBe(45001);
    expect(resolveMailpitSmtpPort({ SMTP_PORT: '587' })).toBe(46325);
  });

  it('rejects invalid endpoints', () => {
    expect(() => resolveMailpitSmtpPort({ MAILPIT_SMTP_PORT: '65536' })).toThrow(
      /MAILPIT_SMTP_PORT must be a TCP port/,
    );
    expect(() => resolveMailpitApiUrl({ MAILPIT_API_PORT: '0' })).toThrow(/MAILPIT_API_PORT must be a TCP port/);
    expect(() => resolveMailpitApiUrl({ MAILPIT_API_URL: 'ftp://localhost:8025' })).toThrow();
  });
});
