'use strict';

const { createApp } = require('./app');

const port = Number(process.env.PORT) || 8787;
const host = process.env.HOST || '127.0.0.1';

const app = createApp();

app
  .listen(port, host)
  .then((addr) => {
    console.log(`[antidetect] sync server listening on http://${addr.address}:${addr.port}`);
    console.log(`[antidetect] data dir: ${app.dataDir}`);
  })
  .catch((err) => {
    console.error('[antidetect] failed to start:', err.message);
    process.exit(1);
  });

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    console.log(`[antidetect] ${signal} received, shutting down`);
    app.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
