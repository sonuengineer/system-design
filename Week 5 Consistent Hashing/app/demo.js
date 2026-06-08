const ConsistentHash = require("./consistent-hash");

console.log("\n═══════════════════════════════════════");
console.log("   Consistent Hashing Demo");
console.log("═══════════════════════════════════════\n");

// Initialize ring with 3 nodes (10 virtual nodes each)
const ring = new ConsistentHash(10);
["redis1", "redis2", "redis3"].forEach(n => ring.addNode(n));
console.log("Nodes on ring: " + ring.getNodes().join(", "));
console.log("Virtual nodes per physical node: 10");
console.log("Total ring positions: " + ring.getVirtualNodeCount() + "\n");

// Map 8 users
const users = ["User1", "User2", "User3", "User4", "User5", "User6", "User7", "User8"];
console.log("═══ Initial Mapping (3 nodes) ═══");
const mapping = {};
users.forEach(u => {
  const n = ring.mapKey(u);
  if (!mapping[n]) mapping[n] = [];
  mapping[n].push(u);
});
Object.entries(mapping).forEach(([node, keys]) => {
  console.log("  " + node + " -> " + keys.join(", "));
});
console.log("\nDistribution: " + JSON.stringify(ring.getDistribution()) + "\n");

// Simulate removing redis2
console.log("═══ Simulating Removal of redis2 ═══");
const sim = ring.simulateNodeRemoval("redis2");
console.log("  Total keys: " + sim.totalKeys);
console.log("  Keys that need to move: " + sim.movedKeys);
console.log("  Percent that moves: " + sim.percentMoved.toFixed(1) + "%");
console.log("  Keys on redis2: " + sim.keysMoved.join(", "));
console.log("  Redistributed to:");
Object.entries(sim.redistribution).forEach(([node, keys]) => {
  console.log("    " + node + " -> " + keys.join(", "));
});
console.log("");

// Actually remove redis2
console.log("═══ Actually Removing redis2 ═══");
ring.removeNode("redis2");
console.log("Remaining nodes: " + ring.getNodes().join(", ") + "\n");

// Show new mapping
console.log("═══ New Mapping (2 nodes) ═══");
const newMapping = {};
users.forEach(u => {
  const n = ring.getNode(u);
  if (!newMapping[n]) newMapping[n] = [];
  newMapping[n].push(u);
});
Object.entries(newMapping).forEach(([node, keys]) => {
  console.log("  " + node + " -> " + keys.join(", "));
});
console.log("New Distribution: " + JSON.stringify(ring.getDistribution()));

// Show which keys stayed and which moved
console.log("\n═══ Key Movement Summary ═══");
let stayed = 0, moved = 0;
users.forEach(u => {
  const orig = Object.entries(mapping).find(([, ks]) => ks.includes(u))?.[0];
  const now = ring.getNode(u);
  if (orig === now) { stayed++; console.log("  " + u + ": " + orig + " (stayed)"); }
  else { moved++; console.log("  " + u + ": " + orig + " -> " + now + " (MOVED)"); }
});
console.log("\nStayed: " + stayed + "  |  Moved: " + moved + " (only " + moved + "/" + (stayed + moved) + " = " + (moved / (stayed + moved) * 100).toFixed(0) + "%)");
console.log("In a naive hash (hash % N), removing 1 of 3 nodes would move " + ((stayed + moved) / 3 * 2).toFixed(0) + " of " + (stayed + moved) + " keys (~67%).");
console.log("Consistent hashing moved only " + moved + " of " + (stayed + moved) + " keys (~" + (moved / (stayed + moved) * 100).toFixed(0) + "%) -- minimal disruption!\n");