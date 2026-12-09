const platforms = ['Windows', 'macOS', 'Linux', 'iOS', 'Android'];
const proxyTypes = ['Direct', 'HTTP', 'HTTPS', 'SOCKS4', 'SOCKS5'];

function isPort(port) {
  return /^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) <= 65535;
}

function isHost(host) {
  return /^(?:[a-z0-9][a-z0-9.-]*|\[[a-f0-9:]+\])$/i.test(host);
}

function parseProxyPaste(value) {
  const match = /^([^:\r\n]+):([^:\r\n]+):(\[[a-f0-9:]+\]|[^:\r\n]+):(\d+)$/i.exec(value.trim());
  if (!match) return null;
  const [, username, password, host, port] = match;
  return isHost(host) && isPort(port) ? { username, password, host, port } : null;
}

function parseTags(value) {
  return [...new Set(value.split(',').map(tag => tag.trim().slice(0, 40)).filter(Boolean))].slice(0, 20);
}

function webAddress(value) {
  const address = value.trim();
  if (!address) return '';
  const url = new URL(address);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Enter a complete HTTP or HTTPS URL without credentials.');
  }
  return url.href;
}

module.exports = { platforms, proxyTypes, isPort, isHost, parseProxyPaste, parseTags, webAddress };
