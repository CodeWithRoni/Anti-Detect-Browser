'use strict';

const net = require('node:net');
const tls = require('node:tls');

/**
 * Minimal SMTP client (no dependencies): plain connect, EHLO, STARTTLS,
 * AUTH LOGIN, MAIL FROM / RCPT TO / DATA. Used only for registration
 * verification codes. Config from env:
 *   ANTIDETECT_SMTP_HOST, ANTIDETECT_SMTP_PORT (default 587),
 *   ANTIDETECT_SMTP_USER, ANTIDETECT_SMTP_PASS, ANTIDETECT_SMTP_FROM
 * (e.g. antidetect@example.com via your own hosting mail).
 * Returns { sent: true } or { sent: false, reason } — never throws for
 * a missing/unreachable mail server; the caller logs the code instead.
 */
function smtpConfig() {
  return {
    host: process.env.ANTIDETECT_SMTP_HOST || '',
    port: Number(process.env.ANTIDETECT_SMTP_PORT || 587),
    user: process.env.ANTIDETECT_SMTP_USER || '',
    pass: process.env.ANTIDETECT_SMTP_PASS || '',
    from: process.env.ANTIDETECT_SMTP_FROM || process.env.ANTIDETECT_SMTP_USER || '',
  };
}

function smtpConfigured() {
  const c = smtpConfig();
  return Boolean(c.host && c.user && c.pass && c.from);
}

function sendVerificationCode(to, code) {
  const cfg = smtpConfig();
  if (!smtpConfigured()) return Promise.resolve({ sent: false, reason: 'smtp_not_configured' });
  return new Promise((resolve) => {
    const finish = (result) => { try { socket.destroy(); } catch {} resolve(result); };
    let socket = net.connect(cfg.port, cfg.host);
    let stage = 0; // 0 greeting, 1 ehlo, 2 starttls, 3 ehlo-tls, 4 auth-user, 5 auth-pass, 6 mail, 7 rcpt, 8 data, 9 body
    let buf = '';
    const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
    const timeout = setTimeout(() => finish({ sent: false, reason: 'smtp_timeout' }), 20000);
    socket.setEncoding('utf8');
    socket.on('error', () => { clearTimeout(timeout); finish({ sent: false, reason: 'smtp_error' }); });
    socket.on('data', (chunk) => {
      buf += chunk;
      if (!buf.includes('\n')) return;
      const lines = buf.split('\r\n').filter(Boolean);
      buf = '';
      const last = lines[lines.length - 1] || '';
      const code3 = last.slice(0, 3);
      const send = (s) => { try { socket.write(s + '\r\n'); } catch {} };
      if (stage === 0 && code3 === '220') { stage = 1; send('EHLO antidetect'); }
      else if (stage === 1 && code3 === '250') { stage = 2; send('STARTTLS'); }
      else if (stage === 2 && code3 === '220') {
        stage = 3;
        const secure = tls.connect({ socket, servername: cfg.host });
        socket.removeAllListeners('data');
        socket = secure;
        socket.setEncoding('utf8');
        buf = '';
        socket.on('error', () => { clearTimeout(timeout); finish({ sent: false, reason: 'smtp_tls_error' }); });
        socket.on('data', (c2) => {
          buf += c2;
          if (!buf.includes('\n')) return;
          const ls = buf.split('\r\n').filter(Boolean);
          buf = '';
          const l = ls[ls.length - 1] || '';
          const c3 = l.slice(0, 3);
          const w = (s) => { try { socket.write(s + '\r\n'); } catch {} };
          if (stage === 3 && c3 === '250') { stage = 4; w('AUTH LOGIN'); }
          else if (stage === 4 && c3 === '334') { stage = 5; w(b64(cfg.user)); }
          else if (stage === 5 && c3 === '334') { stage = 6; w(b64(cfg.pass)); }
          else if (stage === 6 && c3 === '235') { stage = 7; w(`MAIL FROM:<${cfg.from}>`); }
          else if (stage === 7 && c3 === '250') { stage = 8; w(`RCPT TO:<${to}>`); }
          else if (stage === 8 && c3 === '250') { stage = 9; w('DATA'); }
          else if (stage === 9 && c3 === '354') {
            stage = 10;
            w(`From: AntiDetect Browser <${cfg.from}>\r\nTo: <${to}>\r\nSubject: Your AntiDetect Browser verification code\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nYour AntiDetect Browser verification code is: ${code}\r\n\r\nIt expires in 10 minutes. If you did not request this, ignore this email.\r\n.`);
          } else if (stage === 10 && c3 === '250') { clearTimeout(timeout); w('QUIT'); finish({ sent: true }); }
          else if (['421', '450', '451', '500', '501', '503', '535', '550', '554'].includes(c3)) { clearTimeout(timeout); finish({ sent: false, reason: `smtp_${c3}` }); }
        });
      } else if (['421', '450', '451', '500', '501', '503', '535', '550', '554'].includes(code3)) {
        clearTimeout(timeout); finish({ sent: false, reason: `smtp_${code3}` });
      }
    });
  });
}

module.exports = { smtpConfig, smtpConfigured, sendVerificationCode };
