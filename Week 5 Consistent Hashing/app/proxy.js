const express = require("express");
const http = require("http");
const ConsistentHash = require("./consistent-hash");

const app = express();
const PORT = process.env.PORT || 4000;
const ring = new ConsistentHash(10);
const routeHistory = [];

const NODES = (process.env.NODES || "redis1:3000,redis2:3000,redis3:3000").split(",");
NODES.forEach(ns => {
  const [host, port] = ns.split(":");
  ring.addNode(host, host, parseInt(port));
  console.log("Added node: " + host + ":" + port);
});

app.use(express.json());
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "*");
  next();
});

function forward(nodeId, path, method, body, cb) {
  const info = ring.getNodeInfo(nodeId);
  if (!info) return cb(new Error("Node " + nodeId + " not found"));
  const opts = {
    hostname: info.host, port: info.port, path, method,
    headers: { "Content-Type": "application/json" },
  };
  const r = http.request(opts, (res) => {
    let data = "";
    res.on("data", c => data += c);
    res.on("end", () => { try { cb(null, JSON.parse(data)); } catch(e) { cb(null, data); } });
  });
  r.on("error", cb);
  if (body) r.write(JSON.stringify(body));
  r.end();
}

app.post("/set", (req, res) => {
  const { key, value } = req.body;
  if (!key) return res.status(400).json({ error: "key required" });
  const target = ring.getNode(key);
  const start = Date.now();
  forward(target, "/set", "POST", { key, value }, (err, result) => {
    if (err) return res.status(500).json({ error: err.message });
    routeHistory.push({ key, node: target, duration: (Date.now() - start) + "ms", timestamp: new Date().toISOString() });
    res.json({ key, value, routedTo: target, duration: (Date.now() - start) + "ms", nodeResult: result });
  });
});

app.get("/get/:key", (req, res) => {
  const key = req.params.key;
  const target = ring.getNode(key);
  const start = Date.now();
  forward(target, "/get/" + key, "GET", null, (err, result) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ key, routedTo: target, duration: (Date.now() - start) + "ms", nodeResult: result });
  });
});

app.get("/ring", (req, res) => {
  res.json({ nodes: ring.getNodes(), virtualNodes: ring.getVirtualNodeCount(), distribution: ring.getDistribution(), nodeKeys: ring.getNodeKeys(), segments: ring.getRingSegments() });
});

app.get("/history", (req, res) => {
  res.json({ history: routeHistory.slice(-100) });
});

app.post("/simulate-removal/:nodeId", (req, res) => {
  try {
    const result = ring.simulateNodeRemoval(req.params.nodeId);
    res.json({ simulation: true, nodeRemoved: req.params.nodeId, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/remove-node/:nodeId", (req, res) => {
  try {
    const keysOnNode = Array.from(ring.nodeKeys.get(req.params.nodeId) || []);
    ring.removeNode(req.params.nodeId);
    res.json({ nodeRemoved: req.params.nodeId, keysReassigned: keysOnNode.length, remainingNodes: ring.getNodes() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/add-node", (req, res) => {
  try {
    const { nodeId, host, port } = req.body;
    ring.addNode(nodeId, host || nodeId, port || 3000);
    res.json({ nodeAdded: nodeId, nodes: ring.getNodes() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/map-keys", (req, res) => {
  const { keys } = req.body;
  if (!keys || !Array.isArray(keys)) return res.status(400).json({ error: "keys array required" });
  const mapping = {};
  keys.forEach(k => {
    const n = ring.mapKey(k);
    if (!mapping[n]) mapping[n] = [];
    mapping[n].push(k);
  });
  res.json({ mapping, distribution: ring.getDistribution() });
});

app.get("/", (req, res) => {
  res.json({ service: "Consistent Hashing Proxy", nodes: ring.getNodes(), virtualNodes: ring.getVirtualNodeCount() });
});

app.listen(PORT, () => console.log("Proxy running on port " + PORT + ", nodes: " + ring.getNodes().join(", ")));