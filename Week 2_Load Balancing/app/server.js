const express = require("express");

const app = express();
const PORT = 3000;
const INSTANCE_ID = process.env.INSTANCE_ID || "unknown";

// CORS — allow the frontend dashboard (opened in browser) to call this API
app.use((_req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (_req.method === "OPTIONS") {
    return res.sendStatus(204);
  }
  next();
});

app.get("/", (_req, res) => {
  res.json({
    server: `instance-${INSTANCE_ID}`,
    timestamp: new Date().toISOString(),
    pid: process.pid,
  });
});

app.get("/health", (_req, res) => {
  res.status(200).json({ status: "healthy", server: `instance-${INSTANCE_ID}` });
});

app.listen(PORT, () => {
  console.log(`[instance-${INSTANCE_ID}] Server running on port ${PORT}`);
});
