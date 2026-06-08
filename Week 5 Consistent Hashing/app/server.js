const express = require("express");
const app = express();
const PORT = process.env.PORT || 3000;
const INSTANCE_ID = process.env.INSTANCE_ID || "unknown";
const store = new Map();

app.use(express.json());
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "*");
  next();
});

app.get("/health", (req, res) => {
  res.json({ status: "healthy", server: INSTANCE_ID, port: PORT, keys: store.size });
});

app.get("/get/:key", (req, res) => {
  const key = req.params.key;
  const val = store.get(key);
  res.json({ server: INSTANCE_ID, key, value: val !== undefined ? val : null, found: val !== undefined });
});

app.post("/set", (req, res) => {
  const { key, value } = req.body;
  if (!key) return res.status(400).json({ error: "key required" });
  store.set(key, value);
  console.log("[" + INSTANCE_ID + "] SET " + key + " = " + value + " (total: " + store.size + ")");
  res.json({ server: INSTANCE_ID, key, value, stored: true });
});

app.get("/keys", (req, res) => {
  const keys = Array.from(store.entries()).map(([k, v]) => ({ key: k, value: v }));
  res.json({ server: INSTANCE_ID, keys, count: store.size });
});

app.get("/", (req, res) => {
  res.json({ server: INSTANCE_ID, port: PORT, keys: store.size, message: "Redis node " + INSTANCE_ID + " running" });
});

app.listen(PORT, () => console.log("[" + INSTANCE_ID + "] Running on port " + PORT));