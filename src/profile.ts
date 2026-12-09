export const platforms = ['Windows', 'macOS', 'Linux', 'iOS', 'Android'] as const;
export const proxyTypes = ['Direct', 'HTTP', 'HTTPS', 'SOCKS4', 'SOCKS5'] as const;
export type Profile = {
  id: string;
  name: string;
  group: string;
  platform: typeof platforms[number];
  proxy: typeof proxyTypes[number];
  host: string;
  port: string;
};

export function isPort(port: string): boolean {
  return /^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) <= 65535;
}

export function isHost(host: string): boolean {
  return /^(?:[a-z0-9][a-z0-9.-]*|\[[a-f0-9:]+\])$/i.test(host);
}

export function parseProxyPaste(value: string) {
  const match = /^([^:\r\n]+):([^:\r\n]+):(\[[a-f0-9:]+\]|[^:\r\n]+):(\d+)$/i.exec(value.trim());
  if (!match) return null;
  const [, username, password, host, port] = match;
  return isHost(host) && isPort(port) ? { username, password, host, port } : null;
}
