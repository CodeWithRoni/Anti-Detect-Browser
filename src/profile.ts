export const platforms = ['Windows', 'macOS', 'Linux', 'iOS', 'Android'] as const;
export const proxyTypes = ['Direct', 'HTTP', 'HTTPS', 'SOCKS4', 'SOCKS5'] as const;
export type Profile = {
  id: string;
  name: string;
  group: string;
  tags?: string[];
  favorite?: boolean;
  lastOpened?: string;
  notes?: string;
  startUrl?: string;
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

export function parseTags(value: string): string[] {
  return [...new Set(value.split(',').map(tag => tag.trim().slice(0, 40)).filter(Boolean))].slice(0, 20);
}

export function webAddress(value: string): string {
  const address = value.trim();
  if (!address) return '';
  const url = new URL(address);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Enter a complete HTTP or HTTPS URL without credentials.');
  }
  return url.href;
}
