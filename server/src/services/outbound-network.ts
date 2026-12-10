import { lookup } from 'node:dns';
import { lookup as resolveHost } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Agent, buildConnector } from 'undici';

export function allowPrivateDestinations(): boolean {
  return process.env.ALLOW_PRIVATE_IPS === 'true';
}

const nonPublic = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) nonPublic.addSubnet(address, prefix, 'ipv4');

for (const [address, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
] as const) nonPublic.addSubnet(address, prefix, 'ipv6');

const globalIpv6 = new BlockList();
globalIpv6.addSubnet('2000::', 3, 'ipv6');

export function isPrivateIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return nonPublic.check(ip, 'ipv4');
  return family !== 6 || !globalIpv6.check(ip, 'ipv6') || nonPublic.check(ip, 'ipv6');
}

class BlockedTargetError extends Error {
  constructor() {
    super('Blocked: target resolves to a private IP. Set ALLOW_PRIVATE_IPS=true to reach internal services.');
  }
}

const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, '');
    } else if (!addresses.length || addresses.some(({ address }) => isPrivateIp(address))) {
      callback(new BlockedTargetError(), '');
    } else if (options.all) {
      callback(null, addresses);
    } else {
      callback(null, addresses[0].address, addresses[0].family);
    }
  });
};

export async function resolveDestination(host: string): Promise<string> {
  const addresses = isIP(host) ? [{ address: host }] : await resolveHost(host, { all: true });
  if (!addresses.length) throw new Error('Destination did not resolve');
  if (!allowPrivateDestinations() && addresses.some(({ address }) => isPrivateIp(address))) {
    throw new BlockedTargetError();
  }
  return addresses[0].address;
}

export function createDispatcher(ignoreTls = false): Agent {
  const allowPrivate = allowPrivateDestinations();
  const connect = buildConnector({
    rejectUnauthorized: !ignoreTls,
    lookup: allowPrivate ? undefined : publicLookup,
  });
  return new Agent({
    maxResponseSize: 1024 * 1024,
    connect(options, callback) {
      // IP literals bypass DNS. Apply the policy before every new connection.
      const hostname = options.hostname.replace(/^\[|\]$/g, '');
      if (!allowPrivate && isIP(hostname) && isPrivateIp(hostname)) {
        callback(new BlockedTargetError(), null);
        return;
      }
      connect(options, callback);
    },
  });
}
