const { Kafka } = require("kafkajs");

const KAFKA_BROKER = process.env.KAFKA_BROKER || "localhost:9092";
const CLIENT_ID = process.env.KAFKA_CLIENT_ID || "saga";

const kafka = new Kafka({
  clientId: CLIENT_ID,
  brokers: [KAFKA_BROKER],
  retries: 10,
  retry: { initialRetryTime: 100, retries: 10 },
});

// Saga Topics
const TOPICS = {
  ORDER_CREATED: "saga.order.created",
  PAYMENT_PROCESSED: "saga.payment.processed",
  PAYMENT_FAILED: "saga.payment.failed",
  INVENTORY_RESERVED: "saga.inventory.reserved",
  INVENTORY_FAILED: "saga.inventory.failed",
  ORDER_CANCELLED: "saga.order.cancelled",
  PAYMENT_REFUND: "saga.payment.refund",
  INVENTORY_RELEASE: "saga.inventory.release",
};

async function ensureTopics(admin) {
  const existing = await admin.listTopics();
  for (const [name, topic] of Object.entries(TOPICS)) {
    if (!existing.includes(topic)) {
      await admin.createTopics({
        topics: [{ topic, numPartitions: 1, replicationFactor: 1 }],
      });
      console.log(`[kafka] Created topic "${topic}"`);
    }
  }
}

module.exports = { kafka, TOPICS, ensureTopics };
