Architecture:

Order Service
      |
      ↓
    Kafka
   /  |  \
Email Inventory Analytics

AI Prompt:

Create event driven architecture.

Services:

- Order Service
- Email Service
- Inventory Service

When order created:

Publish event:
order-created

Consumers should process event.

Use KafkaJS.

Practice:

Generate:

100000 order events

Observe:

Throughput
Consumer Lag
Partitions