const { Kafka } = require("kafkajs");

const KAFKA_BROKER = process.env.KAFKA_BROKER || "redpanda:29092";
const CLIENT_ID = process.env.KAFKA_CLIENT_ID || "mini-amazon";

const kafka = new Kafka({
  clientId: CLIENT_ID,
  brokers: [KAFKA_BROKER],
  retries: 10,
  retry: {
    initialRetryTime: 100,
    retries: 10,
  },
});

const TOPIC = "order-created";

async function ensureTopic(admin, topic = TOPIC, numPartitions = 3) {
  try {
    const existing = await admin.listTopics();
    if (!existing.includes(topic)) {
      await admin.createTopics({
        topics: [{ topic, numPartitions, replicationFactor: 1 }],
      });
      console.log(`[kafka] Created topic "${topic}" with ${numPartitions} partitions`);
    } else {
      console.log(`[kafka] Topic "${topic}" already exists`);
    }
  } catch (err) {
    console.warn("[kafka] Topic creation warning:", err.message);
  }
}

module.exports = { kafka, TOPIC, ensureTopic };
