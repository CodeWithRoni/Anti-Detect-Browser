'use strict';
const { spawn } = require('child_process');
const net = require('net');
/** SSH proxy: `ssh -D <localPort>` dynamic SOCKS5 tunnel per profile. */
function buildSshArgs(ssh, localPort) {
  if (!ssh || !ssh.host) throw new Error('SSH proxy: host is required');
  const args = [
    '-D', `127.0.0.1:${localPort}`,
    '-N', '-T',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ServerAliveInterval=30',
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=10',
  ];
  if (ssh.port && Number(ssh.port) !== 22) args.push('-p', String(Number(ssh.port)));
  if (ssh.keyPath) args.push('-i', String(ssh.keyPath), '-o', 'IdentitiesOnly=yes');
  args.push(ssh.user ? `${ssh.user}@${ssh.host}` : String(ssh.host));
  return args;
}
function waitForPort(port, timeoutMs = 15000, proc = null) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      if (proc && proc.exitCode !== null && proc.exitCode !== undefined) {
        return reject(new Error(`SSH tunnel exited early (code ${proc.exitCode}). Check host/user/key.`));
      }
      const sock = net.connect(port, '127.0.0.1');
      sock.on('connect', () => { sock.destroy(); resolve(); });
      sock.on('error', () => {
        sock.destroy();
        if (Date.now() > deadline) reject(new Error(`SSH tunnel did not open local port ${port} within ${timeoutMs}ms`));
        else setTimeout(tryOnce, 250);
      });
    };
    tryOnce();
  });
}
/** spawnImpl injectable for tests (mock ssh). */
async function startSshTunnel(ssh, { localPort, spawnImpl = spawn, timeoutMs = 15000, waitImpl = waitForPort } = {}) {
  if (!localPort) throw new Error('SSH tunnel: localPort required');
  const args = buildSshArgs(ssh, localPort);
  const proc = spawnImpl('ssh', args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let errText = '';
  if (proc.stderr) proc.stderr.on('data', (d) => { errText = (errText + d).slice(-2000); });
  try { await waitImpl(localPort, timeoutMs, proc); }
  catch (e) { try { proc.kill(); } catch {} throw new Error(`${e.message}${errText ? ' — ssh: ' + errText.trim().split('\n').pop() : ''}`); }
  return {
    port: localPort, proc, args,
    proxyString: `socks5://127.0.0.1:${localPort}`,
    close: () => { try { proc.kill(); } catch {} },
  };
}
module.exports = { buildSshArgs, startSshTunnel, waitForPort };
