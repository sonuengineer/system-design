const express = require('express');
const { createProxyMiddleware } = require('http-proxy-middleware');
const os = require('os');
const { randomUUID } = require('crypto');

const PORT = parseInt(process.env.PORT || '3000', 10);
const SERVICE_NAME = process.env.SERVICE_NAME || 'gateway';

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', true);

let requestsTotal = 0;
let activeRequests = 0;
const startTime = Date.now();

app.use((req, res, next) => {
  req.id = req.headers['x-request-id'] || randomUUID();
  res.setHeader('X-Request-ID', req.id);
  res.setHeader('X-Service', SERVICE_NAME);
  next();
});

app.use((req, res, next) => {
  const start = process.hrtime.bigint();
  activeRequests++;
  res.on('finish', () => {
    activeRequests--;
    requestsTotal++;
    const durMs = Number(process.hrtime.bigint() - start) / 1e6;
    console.log(JSON.stringify({
      ts: new Date().toISOString(),
      level: 'info',
      service: SERVICE_NAME,
      requestId: req.id,
      method: req.method,
      path: req.originalUrl,
      status: res.statusCode,
      durationMs: Math.round(durMs * 100) / 100,
      ip: req.ip,
    }));
  });
  next();
});

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    service: SERVICE_NAME,
    pid: process.pid,
    host: os.hostname(),
    uptimeSec: Math.round(process.uptime()),
    startedAt: new Date(startTime).toISOString(),
    version: process.env.npm_package_version || '1.0.0',
  });
});

app.get('/metrics', (req, res) => {
  const mem = process.memoryUsage();
  const metrics = [
    `# HELP service_uptime_seconds Service uptime in seconds`,
    `# TYPE service_uptime_seconds gauge`,
    `service_uptime_seconds ${process.uptime()}`,
    ``,
    `# HELP service_requests_total Total HTTP requests handled`,
    `# TYPE service_requests_total counter`,
    `service_requests_total{service="${SERVICE_NAME}"} ${requestsTotal}`,
    ``,
    `# HELP service_active_requests Currently in-flight HTTP requests`,
    `# TYPE service_active_requests gauge`,
    `service_active_requests{service="${SERVICE_NAME}"} ${activeRequests}`,
    ``,
    `# HELP process_resident_memory_bytes Resident memory in bytes`,
    `# TYPE process_resident_memory_bytes gauge`,
    `process_resident_memory_bytes ${mem.rss}`,
    ``,
  ].join('\n');
  res.setHeader('Content-Type', 'text/plain; version=0.0.4');
  res.send(metrics);
});

app.get('/', (req, res) => {
  res.json({
    service: SERVICE_NAME,
    routes: [
      { path: '/health',                  target: 'self' },
      { path: '/metrics',                 target: 'self' },
      { path: '/api/users/*',             target: 'user-service:3001' },
      { path: '/api/products/*',          target: 'product-service:3002' },
      { path: '/api/orders/*',            target: 'order-service:3003' },
    ],
  });
});

const ROUTES = [
  { mount: '/api/users',    target: 'http://user-service:3001',    servicePath: '/users'    },
  { mount: '/api/products', target: 'http://product-service:3002', servicePath: '/products' },
  { mount: '/api/orders',   target: 'http://order-service:3003',   servicePath: '/orders'   },
];

for (const { mount, target, servicePath } of ROUTES) {
  app.use(
    mount,
    createProxyMiddleware({
      target,
      changeOrigin: true,
      timeout: 5000,
      proxyTimeout: 5000,
      // Express stripped the mount prefix already, so we prepend the service's path
      pathRewrite: (path) => servicePath + (path === '/' ? '' : path),
      on: {
        proxyReq: (proxyReq, req) => {
          proxyReq.setHeader('X-Request-ID', req.id);
          proxyReq.setHeader('X-Forwarded-For', req.ip);
        },
        error: (err, req, res) => {
          console.error(JSON.stringify({
            level: 'error',
            service: SERVICE_NAME,
            requestId: req.id,
            msg: 'proxy error',
            target,
            err: err.message,
            code: err.code,
          }));
          if (!res.headersSent) {
            res.status(502).json({
              error: 'Bad Gateway',
              service: SERVICE_NAME,
              requestId: req.id,
            });
          }
        },
      },
    })
  );
}

app.use((req, res) => {
  res.status(404).json({ error: 'Not Found', path: req.originalUrl });
});

app.use((err, req, res, next) => {
  console.error(JSON.stringify({
    level: 'error',
    service: SERVICE_NAME,
    requestId: req.id,
    msg: 'unhandled error',
    err: err.message,
    stack: err.stack,
  }));
  if (!res.headersSent) {
    res.status(500).json({ error: 'Internal Server Error', requestId: req.id });
  }
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(JSON.stringify({
    level: 'info',
    service: SERVICE_NAME,
    msg: `API Gateway listening`,
    port: PORT,
    pid: process.pid,
  }));
});

const shutdown = (signal) => {
  console.log(JSON.stringify({
    level: 'info',
    service: SERVICE_NAME,
    msg: `Received ${signal}, draining connections...`,
  }));
  server.close(() => {
    console.log(JSON.stringify({ level: 'info', service: SERVICE_NAME, msg: 'HTTP server closed' }));
    process.exit(0);
  });
  setTimeout(() => {
    console.error(JSON.stringify({ level: 'error', service: SERVICE_NAME, msg: 'Force exit after 10s' }));
    process.exit(1);
  }, 10_000).unref();
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));
process.on('uncaughtException', (err) => {
  console.error(JSON.stringify({ level: 'fatal', service: SERVICE_NAME, msg: 'uncaughtException', err: err.message, stack: err.stack }));
});
process.on('unhandledRejection', (reason) => {
  console.error(JSON.stringify({ level: 'fatal', service: SERVICE_NAME, msg: 'unhandledRejection', reason: String(reason) }));
});
