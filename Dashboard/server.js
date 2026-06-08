/**
 * Dashboard Status Server
 *
 * Serves the System Design Mastery dashboard with a live /api/status endpoint
 * that detects which weeks' Docker containers are currently running.
 *
 * Usage:
 *   npm install
 *   node server.js
 *   → Dashboard at http://localhost:3456
 *   → Status API at http://localhost:3456/api/status
 */

const express = require('express');
const { exec } = require('child_process');
const path = require('path');
const fs = require('fs');

const PORT = process.env.PORT || 3456;
const POLL_INTERVAL_MS = 5000;

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname)));

// ── Week Detection Rules ─────────────────────────────────────
// Each week defines container name patterns to look for.
// `keyContainers` are essential — if none are found, week is "stopped".
// If at least one key container is found, week is "running".
// If non-key but related containers are found, week is "partial".

const WEEK_RULES = {
  1: {
    name: "Docker & Node.js Foundation",
    dir: "Week 1_Docker_Node.js_Foundation/mini-amazon",
    patterns: [
      { pattern: "ma-gateway",     key: true },
      { pattern: "ma-user-service", key: true },
      { pattern: "ma-product-service", key: true },
      { pattern: "ma-order-service", key: true },
      { pattern: "ma-postgres",    key: true },
      { pattern: "ma-redis",       key: false },
    ],
    portCheck: [8080],
  },
  2: {
    name: "Load Balancing",
    dir: "Week 2_Load Balancing",
    patterns: [
      { pattern: "nginx",          key: true },
      { pattern: "node1",          key: true },
      { pattern: "node2",          key: false },
      { pattern: "node3",          key: false },
      { pattern: "node4",          key: false },
      { pattern: "node5",          key: false },
    ],
    portCheck: [80],
  },
  3: {
    name: "Redis Caching",
    dir: "Week 1_Docker_Node.js_Foundation/mini-amazon",
    patterns: [
      { pattern: "ma-product-service", key: true },
      { pattern: "ma-postgres",    key: true },
      { pattern: "ma-redis",       key: true },
      { pattern: "ma-gateway",     key: true },
    ],
    portCheck: [8080, 6379],
    note: "Shares Week 1 infra",
  },
  4: {
    name: "PostgreSQL Replication",
    dir: "Week 4 PostgreSQL Replication",
    patterns: [
      { pattern: "primary",        key: true },
      { pattern: "replica",        key: true },
    ],
    portCheck: [5432, 5433],
  },
  5: {
    name: "Consistent Hashing",
    dir: "Week 5 Consistent Hashing",
    patterns: [
      { pattern: "proxy",          key: true },
      { pattern: "redis1",         key: true },
      { pattern: "redis2",         key: true },
      { pattern: "redis3",         key: true },
    ],
    portCheck: [4000],
  },
  6: {
    name: "Kafka — Event-Driven",
    dir: "Week 6Kafka",
    patterns: [
      { pattern: "order-service",  key: true },
      { pattern: "email-service",  key: true },
      { pattern: "inventory-service", key: true },
      { pattern: "analytics-service", key: true },
      { pattern: "redpanda",       key: true },
      { pattern: "redpanda-console", key: false },
    ],
    portCheck: [3001, 3002, 3003, 3004],
    // Exclude saga and tracing containers with similar names
    excludePatterns: ["saga-redpanda", "saga-order", "saga-payment", "saga-inventory",
                       "tracing-order", "tracing-payment", "tracing-inventory"],
  },
  7: {
    name: "Transactional Outbox",
    dir: "Week 7Outbox Pattern",
    patterns: [
      { pattern: "fake-kafka",     key: true },
      { pattern: "order-worker",   key: true },
    ],
    portCheck: [3000, 4080],
    excludePatterns: ["ma-postgres", "tracing-order", "saga-order"],
  },
  8: {
    name: "Saga Pattern",
    dir: "Week 8Saga Pattern",
    patterns: [
      { pattern: "saga-redpanda",  key: true },
      { pattern: "saga-order",     key: true },
      { pattern: "saga-payment",   key: true },
      { pattern: "saga-inventory", key: true },
      { pattern: "saga-console",   key: false },
    ],
    portCheck: [3001, 3002, 3003],
  },
  9: {
    name: "Idempotency",
    dir: "Week 9Idempotency",
    patterns: [
      { pattern: "idempotency-payment", key: true },
    ],
    portCheck: [4000],
  },
  10: {
    name: "Distributed Tracing",
    dir: "Week 10Distributed Tracing",
    patterns: [
      { pattern: "jaeger",         key: true },
      { pattern: "tracing-gateway", key: true },
      { pattern: "tracing-order",  key: true },
      { pattern: "tracing-payment", key: true },
      { pattern: "tracing-inventory", key: true },
    ],
    portCheck: [4000, 16686],
  },
  11: {
    name: "Monitoring",
    dir: "Week 11Monitoring",
    patterns: [
      { pattern: "monitored-app",  key: true },
      { pattern: "prometheus",     key: true },
      { pattern: "grafana",        key: true },
    ],
    portCheck: [5000, 9090, 3000],
  },
  12: {
    name: "AWS Locally (LocalStack)",
    dir: "Week 12 AWS Locally",
    patterns: [
      { pattern: "localstack",     key: true },
    ],
    portCheck: [4566],
  },
  13: {
    name: "Kubernetes (kind)",
    dir: "Week 13Kubernetes",
    isK8s: true,
    patterns: [],
    portCheck: [],
  },
};

// ── State ──────────────────────────────────────────────────────
let cachedStatus = {
  server: "dashboard-server",
  uptime: 0,
  weeks: {},
  summary: { running: 0, partial: 0, stopped: 0, totalContainers: 0 },
};
let lastPoll = 0;
let serverStart = Date.now();

// ── Run docker ps and parse JSON output ──────────────────────
function getDockerContainers() {
  return new Promise((resolve) => {
    exec(
      'docker ps --format \'{{json .}}\' 2>&1',
      { maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          // Docker not running or not installed
          resolve([]);
          return;
        }
        const lines = stdout.trim().split('\n').filter(Boolean);
        const containers = lines.map(line => {
          try { return JSON.parse(line); }
          catch { return null; }
        }).filter(Boolean);
        resolve(containers);
      }
    );
  });
}

// ── Check if a port is listening (Windows compatible) ─────────
function checkPort(port) {
  return new Promise((resolve) => {
    const cmd = process.platform === 'win32'
      ? `netstat -an | findstr ":${port} "`
      : `ss -tln | grep ":${port} " || netstat -an | grep ":${port} "`;
    exec(cmd, { maxBuffer: 256 * 1024 }, (error, stdout) => {
      resolve(!error && stdout.trim().length > 0);
    });
  });
}

// ── Check if kind cluster exists ─────────────────────────────
function checkKindCluster() {
  return new Promise((resolve) => {
    exec('kind get clusters 2>&1', { maxBuffer: 256 * 1024 }, (error, stdout) => {
      if (error) { resolve(false); return; }
      const clusters = stdout.trim().split('\n').filter(Boolean);
      resolve(clusters.some(c => c.toLowerCase().includes('mini-amazon') || c.toLowerCase().includes('kind')));
    });
  });
}

// ── Map containers to weeks ──────────────────────────────────
function detectWeekStatus(containers, weekNum, rules) {
  if (rules.isK8s) {
    // Handled separately below
    return null;
  }

  const containerNames = containers.map(c => (c.Names || c.name || '').toLowerCase());
  const containerImages = containers.map(c => (c.Image || c.image || '').toLowerCase());
  const allNames = [...containerNames, ...containerImages];

  let foundKey = 0;
  let foundAny = 0;
  const matchedContainers = [];

  for (const rule of rules.patterns) {
    const pattern = rule.pattern.toLowerCase();
    const matching = allNames.filter(n => n.includes(pattern));

    // Exclude patterns that match containers from other weeks
    const excludePatterns = rules.excludePatterns || [];
    const filtered = matching.filter(n =>
      !excludePatterns.some(ex => n.includes(ex.toLowerCase()))
    );

    if (filtered.length > 0) {
      if (rule.key) foundKey++;
      foundAny++;
      matchedContainers.push(...filtered.slice(0, 3));
    }
  }

  const keyCount = rules.patterns.filter(p => p.key).length;
  const runningKeyContainers = foundKey;
  const totalKeyContainers = keyCount;

  let status = 'stopped';
  if (runningKeyContainers >= keyCount && keyCount > 0) {
    status = 'running';
  } else if (runningKeyContainers > 0) {
    status = 'partial';
  } else if (foundAny > 0) {
    status = 'partial';
  }

  return { status, runningKeyContainers, totalKeyContainers, matchedCount: foundAny, matchedContainers };
}

// ── Poll Docker and build status ─────────────────────────────
async function pollStatus() {
  const containers = await getDockerContainers();
  const result = {};

  let totalRunning = 0;
  let totalPartial = 0;
  let totalStopped = 0;

  for (const [numStr, rules] of Object.entries(WEEK_RULES)) {
    const num = parseInt(numStr);

    if (rules.isK8s) {
      const kindRunning = await checkKindCluster();
      result[num] = {
        week: num,
        name: rules.name,
        status: kindRunning ? 'running' : 'stopped',
        runningKeyContainers: kindRunning ? 1 : 0,
        totalKeyContainers: 1,
        matchedContainers: kindRunning ? ['kind-mini-amazon'] : [],
        isK8s: true,
      };
      if (kindRunning) totalRunning++;
      else totalStopped++;
      continue;
    }

    const detection = detectWeekStatus(containers, num, rules);
    if (!detection) {
      result[num] = { week: num, name: rules.name, status: 'stopped', runningKeyContainers: 0, totalKeyContainers: 0, matchedContainers: [], isK8s: false };
      totalStopped++;
      continue;
    }

    const { status, runningKeyContainers, totalKeyContainers, matchedContainers } = detection;

    // Also check ports for a more definitive signal
    let portsUp = 0;
    if (rules.portCheck && status === 'stopped') {
      for (const port of rules.portCheck) {
        if (await checkPort(port)) portsUp++;
      }
      if (portsUp > 0) {
        // Override to partial if ports are listening
        result[num] = { week: num, name: rules.name, status: 'partial', runningKeyContainers, totalKeyContainers, matchedContainers, portsUp, isK8s: false };
        totalPartial++;
        continue;
      }
    }

    result[num] = { week: num, name: rules.name, status, runningKeyContainers, totalKeyContainers, matchedContainers, isK8s: false };
    if (status === 'running') totalRunning++;
    else if (status === 'partial') totalPartial++;
    else totalStopped++;
  }

  // Count total unique containers
  const uniqueNames = new Set(
    containers.map(c => (c.Names || c.name || '').toLowerCase())
  );

  cachedStatus = {
    server: "dashboard-server",
    uptime: Math.floor((Date.now() - serverStart) / 1000),
    lastPoll: new Date().toISOString(),
    weeks: result,
    summary: {
      running: totalRunning,
      partial: totalPartial,
      stopped: totalStopped,
      totalContainers: uniqueNames.size,
      totalDockerContainers: containers.length,
    },
  };
  lastPoll = Date.now();
}

// ── Helper: resolve absolute path for a week ─────────────────
function getWeekDir(weekNum) {
  const rules = WEEK_RULES[weekNum];
  if (!rules) return null;
  return path.resolve(__dirname, '..', rules.dir);
}

// ── Helper: run a shell command and return {exitCode, stdout, stderr} ─
function runCommand(cmd, cwd) {
  return new Promise((resolve) => {
    exec(cmd, { cwd, maxBuffer: 1024 * 1024, timeout: 120_000 }, (error, stdout, stderr) => {
      resolve({
        exitCode: error ? (error.code || 1) : 0,
        stdout: (stdout || '').trim(),
        stderr: (stderr || '').trim(),
        error: error ? error.message : null,
      });
    });
  });
}

// ── API Routes ────────────────────────────────────────────────

// Status endpoint — returns per-week Docker status
app.get('/api/status', async (req, res) => {
  // Always do a fresh poll for live data
  await pollStatus();
  res.json(cachedStatus);
});

// Health check
app.get('/api/health', async (req, res) => {
  res.json({
    status: 'ok',
    uptime: Math.floor((Date.now() - serverStart) / 1000),
    lastPoll: cachedStatus.lastPoll,
    summary: cachedStatus.summary,
  });
});

// ── Start: docker compose up -d --build ───────────────────────
app.post('/api/week/:num/start', async (req, res) => {
  const num = parseInt(req.params.num);
  const rules = WEEK_RULES[num];
  if (!rules) return res.status(404).json({ status: 'error', error: `Week ${num} not found` });

  if (rules.isK8s) {
    return res.json({
      status: 'info',
      message: 'Week 13 uses kind (Kubernetes in Docker), not docker compose. Please run the setup steps manually from the terminal:\n\n' +
               '  kind create cluster --config kind.yaml --wait 120s\n' +
               '  docker build -t mini-amazon/order-service:latest ./app/order-service/\n' +
               '  kind load docker-image mini-amazon/order-service:latest --name mini-amazon\n' +
               '  kubectl apply -f k8s/base/namespace.yaml -f k8s/base/configmap.yaml\n' +
               '  kubectl apply -f k8s/base/redpanda.yaml -f k8s/apps/',
    });
  }

  const dir = getWeekDir(num);
  const cmd = 'docker compose up -d --build';
  const result = await runCommand(cmd, dir);

  if (result.exitCode === 0) {
    // Poll immediately to reflect new state
    await pollStatus();
    res.json({ status: 'ok', week: num, message: `Week ${num} started successfully`, output: result.stdout });
  } else {
    res.status(500).json({ status: 'error', week: num, message: result.stderr || result.error, output: result.stdout });
  }
});

// ── Stop: docker compose down ─────────────────────────────────
app.post('/api/week/:num/stop', async (req, res) => {
  const num = parseInt(req.params.num);
  const rules = WEEK_RULES[num];
  if (!rules) return res.status(404).json({ status: 'error', error: `Week ${num} not found` });

  if (rules.isK8s) {
    return res.json({
      status: 'info',
      message: 'Week 13 uses kind. To stop, run in terminal:\n\n  kind delete cluster --name mini-amazon',
    });
  }

  const dir = getWeekDir(num);
  const cmd = 'docker compose down';
  const result = await runCommand(cmd, dir);

  if (result.exitCode === 0) {
    await pollStatus();
    res.json({ status: 'ok', week: num, message: `Week ${num} stopped successfully`, output: result.stdout });
  } else {
    res.status(500).json({ status: 'error', week: num, message: result.stderr || result.error, output: result.stdout });
  }
});

// ── Restart: docker compose down && docker compose up -d --build ─
app.post('/api/week/:num/restart', async (req, res) => {
  const num = parseInt(req.params.num);
  const rules = WEEK_RULES[num];
  if (!rules) return res.status(404).json({ status: 'error', error: `Week ${num} not found` });

  if (rules.isK8s) {
    return res.json({
      status: 'info',
      message: 'Week 13 uses kind. To restart, delete and recreate the cluster in terminal.',
    });
  }

  const dir = getWeekDir(num);
  const cmd = 'docker compose down && docker compose up -d --build';
  const result = await runCommand(cmd, dir);

  if (result.exitCode === 0) {
    await pollStatus();
    res.json({ status: 'ok', week: num, message: `Week ${num} restarted successfully`, output: result.stdout });
  } else {
    res.status(500).json({ status: 'error', week: num, message: result.stderr || result.error, output: result.stdout });
  }
});

// ── Start ─────────────────────────────────────────────────────
async function start() {
  // Initial poll
  await pollStatus();
  console.log(`✅ Dashboard status server started`);
  console.log(`   Dashboard:  http://localhost:${PORT}`);
  console.log(`   Status API: http://localhost:${PORT}/api/status`);
  console.log(`   Poll interval: ${POLL_INTERVAL_MS}ms`);

  // Periodic polling in background
  setInterval(async () => {
    try { await pollStatus(); }
    catch (err) { console.error('Poll error:', err.message); }
  }, POLL_INTERVAL_MS);

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`   Listening on port ${PORT}`);
  });
}

start().catch(err => {
  console.error('Failed to start:', err);
  process.exit(1);
});
