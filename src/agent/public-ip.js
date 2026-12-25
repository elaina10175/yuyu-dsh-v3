import { BlockList, isIP } from 'node:net';

const blockedV4 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blockedV4.addSubnet(address, prefix, 'ipv4');

const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
const blockedV6 = new BlockList();
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  blockedV6.addSubnet(address, prefix, 'ipv6');
}

export const isInternalHostname = hostname => !hostname || /(?:^|\.)(?:localhost|local|internal)$/iu.test(hostname);

export function isPublicIp(ip) {
  if (typeof ip !== 'string' || ip.includes('%')) return false;
  const family = isIP(ip);
  if (family === 4) return !blockedV4.check(ip, 'ipv4');
  return family === 6 && publicV6.check(ip, 'ipv6') && !blockedV6.check(ip, 'ipv6');
}
