import { readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { URL } from 'node:url';

import { createMockOidcIssuer, readBody, serveFromIssuer } from './mock-oidc-issuer.ts';

const required = (name) => {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`mock-issuer: ${name} is missing`);
  return value;
};

const ownerSubject = required('TOGETHER_OIDC_OWNER_SUBJECT');
const issuer = createMockOidcIssuer({
  issuer: required('TOGETHER_OIDC_ISSUER'),
  clientId: required('TOGETHER_OIDC_CLIENT_ID'),
  clientSecret: required('TOGETHER_OIDC_CLIENT_SECRET'),
  redirectUri: new URL('/api/auth/together/callback', required('APP_BASE_URL')).toString(),
});
issuer.identity.sub = ownerSubject;

const answer = (outgoing, status) => {
  outgoing.writeHead(status).end();
};

const replaceState = ({ subject = ownerSubject, faults = {}, claims, rotateSigningKey = false }) => {
  issuer.reset();
  issuer.identity.sub = subject;
  issuer.faults = claims === undefined ? faults : { ...faults, claims: (baseline) => ({ ...baseline, ...claims }) };
  if (rotateSigningKey) issuer.rotateSigningKey();
};

const serve = (incoming, outgoing) => {
  if (incoming.url === '/healthz') {
    answer(outgoing, 204);
    return;
  }
  serveFromIssuer(issuer, incoming, outgoing).catch(() => {
    outgoing.destroy();
  });
};

const control = async (incoming, outgoing) => {
  if (incoming.method !== 'PUT' || incoming.url !== '/state') {
    answer(outgoing, 404);
    return;
  }
  try {
    replaceState(JSON.parse((await readBody(incoming)).toString('utf8')));
    answer(outgoing, 204);
  } catch {
    answer(outgoing, 400);
  }
};

const listen = (server, portName, host) =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(required(portName)), host, () => resolve(server.address().port));
  });

const tls = { cert: readFileSync(required('MOCK_ISSUER_TLS_CERT_FILE')), key: readFileSync(required('MOCK_ISSUER_TLS_KEY_FILE')) };
const ports = {
  http: await listen(createHttpServer(serve), 'MOCK_ISSUER_HTTP_PORT'),
  tls: await listen(createHttpsServer(tls, serve), 'MOCK_ISSUER_TLS_PORT', '127.0.0.1'),
  control: await listen(createHttpServer(control), 'MOCK_ISSUER_CONTROL_PORT', '127.0.0.1'),
};
process.stdout.write(`${JSON.stringify({ listening: ports })}\n`);
