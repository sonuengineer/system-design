// broker/healthcheck.js
// Used by docker HEALTHCHECK. Calls /health and exits 0 on 200, 1 otherwise.
const http = require('http');
const req = http.request({ host: '127.0.0.1', port: 4000, path: '/health', method: 'GET', timeout: 3000 }, (res) => {
  process.exit(res.statusCode === 200 ? 0 : 1);
});
req.on('error', () => process.exit(1));
req.on('timeout', () => { req.destroy(); process.exit(1); });
req.end();
