'use strict';
/* Per-row inline "Check Proxy" button in the Profile List proxy cell
   (user, 2026-12-11). proxyCell lives in renderer/app.js; the test loads
   that exact shipped code (plus esc/t stubs) so it cannot drift. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const appSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8');
const maskStart = appSrc.indexOf('function maskProxyStr(p) {');
const cellStart = appSrc.indexOf('function proxyCell(p) {');
const cellEnd = appSrc.indexOf('\nfunction fmtTime(', cellStart);
assert.ok(maskStart >= 0 && cellStart > maskStart && cellEnd > cellStart, 'proxyCell/maskProxyStr present in renderer/app.js');
const stub = `
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const t = (k) => k;
`;
const proxyCell = new Function(`${stub}${appSrc.slice(maskStart, cellEnd)}\nreturn proxyCell;`)();

test('row proxy check: proxied profile gets a Check Proxy button + result span', () => {
  const html = proxyCell({ proxy: 'socks5://user:pass123@127.0.0.1:1080', proxyCountryCode: 'US', proxyCountry: 'United States' });
  assert.ok(html.includes('Check Proxy'), html);
  assert.ok(html.includes('data-proxy-check="socks5://user:pass123@127.0.0.1:1080"'), html);
  assert.ok(html.includes('data-proxy-result'), html);
  assert.ok(html.includes('US · United States'), html); // country chip
  assert.ok(html.includes('user:••••@'), html); // password masked in display
});

test('row proxy check: no button for direct / ssh / tor / dynamic profiles', () => {
  assert.ok(!proxyCell({}).includes('Check Proxy'));
  assert.ok(!proxyCell({ proxyType: 'ssh', ssh: { user: 'u', host: 'h', port: 22 } }).includes('Check Proxy'));
  assert.ok(!proxyCell({ proxyType: 'tor' }).includes('Check Proxy'));
  assert.ok(!proxyCell({ proxyType: 'dynamic', dynamicProxy: { url: 'https://x.example/get' } }).includes('Check Proxy'));
  assert.ok(!proxyCell({ proxyType: 'localhost', proxy: 'http://127.0.0.1:8080' }).includes('Check Proxy'));
});
