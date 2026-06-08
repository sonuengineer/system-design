const crypto = require("crypto");

class ConsistentHash {
  constructor(virtualNodes = 10, hashAlgorithm = "sha256") {
    this.virtualNodes = virtualNodes;
    this.hashAlgorithm = hashAlgorithm;
    this.ring = [];
    this.nodes = new Map();
    this.nodeKeys = new Map();
  }

  _hash(key) {
    const h = crypto.createHash(this.hashAlgorithm).update(key).digest("hex");
    return parseInt(h.substring(0, 12), 16);
  }

  addNode(nodeId, host = "localhost", port = 3000) {
    if (this.nodes.has(nodeId)) throw new Error("Node " + nodeId + " already exists");
    this.nodes.set(nodeId, { id: nodeId, host, port });
    this.nodeKeys.set(nodeId, new Set());
    for (let i = 0; i < this.virtualNodes; i++) {
      const vk = nodeId + ":vnode-" + i;
      this.ring.push({ hash: this._hash(vk), node: nodeId, vnode: vk });
    }
    this.ring.sort((a, b) => a.hash - b.hash);
    this._rebalance();
  }

  removeNode(nodeId) {
    if (!this.nodes.has(nodeId)) throw new Error("Node " + nodeId + " does not exist");
    this.ring = this.ring.filter(e => e.node !== nodeId);
    this.nodes.delete(nodeId);
    this.nodeKeys.delete(nodeId);
    this._rebalance();
  }

  getNode(key) {
    if (this.ring.length === 0) return null;
    const hash = this._hash(key);
    let lo = 0, hi = this.ring.length - 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (this.ring[mid].hash < hash) lo = mid + 1;
      else hi = mid;
    }
    return this.ring[lo].hash >= hash ? this.ring[lo].node : this.ring[0].node;
  }

  getNodes() { return Array.from(this.nodes.keys()); }
  getNodeInfo(id) { return this.nodes.get(id) || null; }
  getVirtualNodeCount() { return this.ring.length; }

  mapKey(key) {
    const node = this.getNode(key);
    if (node && this.nodeKeys.has(node)) this.nodeKeys.get(node).add(key);
    return node;
  }

  getDistribution() {
    const d = {};
    for (const [n, ks] of this.nodeKeys) d[n] = ks.size;
    return d;
  }

  getRingSegments() {
    if (!this.ring.length) return [];
    const sorted = [...this.ring].sort((a, b) => a.hash - b.hash);
    const segs = [];
    for (let i = 0; i < sorted.length; i++) {
      const cur = sorted[i];
      const next = sorted[(i + 1) % sorted.length];
      segs.push({
        node: cur.node, vnode: cur.vnode,
        startHash: cur.hash, endHash: next.hash,
        span: next.hash > cur.hash
          ? next.hash - cur.hash
          : (Number.MAX_SAFE_INTEGER - cur.hash) + next.hash,
      });
    }
    return segs;
  }

  getNodeKeys() {
    const r = {};
    for (const [n, ks] of this.nodeKeys) r[n] = Array.from(ks);
    return r;
  }

  _rebalance() {
    const all = new Set();
    for (const [, ks] of this.nodeKeys) for (const k of ks) all.add(k);
    for (const [, ks] of this.nodeKeys) ks.clear();
    for (const k of all) {
      const n = this.getNode(k);
      if (n && this.nodeKeys.has(n)) this.nodeKeys.get(n).add(k);
    }
  }

  simulateNodeRemoval(nodeId) {
    const current = this.getNodeKeys();
    const keysOnTarget = Array.from(this.nodeKeys.get(nodeId) || []);
    const savedRing = [...this.ring];
    const savedNodes = new Map(this.nodes);
    const savedNodeKeys = new Map();
    for (const [n, ks] of this.nodeKeys) savedNodeKeys.set(n, new Set(ks));
    this.removeNode(nodeId);
    const newMapping = {};
    for (const key of keysOnTarget) {
      const n = this.getNode(key);
      if (!newMapping[n]) newMapping[n] = [];
      newMapping[n].push(key);
    }
    this.ring = savedRing;
    this.nodes = savedNodes;
    this.nodeKeys = savedNodeKeys;
    const total = Object.values(current).flat().length;
    return {
      movedKeys: keysOnTarget.length, totalKeys: total,
      keysMoved: keysOnTarget, redistribution: newMapping,
      percentMoved: total > 0 ? (keysOnTarget.length / total * 100) : 0,
    };
  }
}

module.exports = ConsistentHash;