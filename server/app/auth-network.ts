import { BlockList, isIP } from 'node:net';

export type TrustedProxyMatcher = (address: string) => boolean;

const IPV4_MAPPED_PREFIX = '::ffff:';

const normalizeAddress = (address: string) =>
  address.startsWith(IPV4_MAPPED_PREFIX) && isIP(address.slice(IPV4_MAPPED_PREFIX.length)) === 4
    ? address.slice(IPV4_MAPPED_PREFIX.length)
    : address;

const familyOf = (address: string) => (isIP(address) === 6 ? 'ipv6' : 'ipv4');

export const trustedProxyMatcher = (entries: readonly string[]): TrustedProxyMatcher => {
  const trusted = new BlockList();
  for (const entry of entries) {
    const [address = '', prefix] = entry.split('/');
    if (prefix === undefined) trusted.addAddress(address, familyOf(address));
    else trusted.addSubnet(address, Number(prefix), familyOf(address));
  }
  return (address) => {
    const normalized = normalizeAddress(address);
    return isIP(normalized) !== 0 && trusted.check(normalized, familyOf(normalized));
  };
};

const ipv4MappedRange = trustedProxyMatcher(['::ffff:0:0/96']);

export const trustedProxyProblem = (entry: string): string | undefined => {
  const [address = '', prefix] = entry.split('/');
  if (prefix === undefined) return undefined;
  if (Number(prefix) === 0) return `${entry} would trust every address`;
  const reachesMappedIpv4 = isIP(address) === 6 && (ipv4MappedRange(address) || trustedProxyMatcher([entry])('::ffff:0:0'));
  return reachesMappedIpv4 ? `${entry} covers IPv4-mapped addresses; write the subnet in IPv4 form` : undefined;
};

export const trustedAuthHeaders = (
  source: Headers,
  remoteAddress: string | undefined,
  isTrustedProxy: TrustedProxyMatcher,
): Headers => {
  const headers = new Headers(source);
  if (remoteAddress === undefined) {
    headers.delete('x-forwarded-for');
  } else if (!isTrustedProxy(remoteAddress)) {
    headers.set('x-forwarded-for', normalizeAddress(remoteAddress));
  }
  return headers;
};

export const clientAddress = (headers: Headers, isTrustedProxy: TrustedProxyMatcher): string => {
  const hops = (headers.get('x-forwarded-for') ?? '').split(',').map((hop) => hop.trim()).filter((hop) => hop !== '');
  return hops.findLast((hop) => !isTrustedProxy(hop)) ?? 'unknown';
};
