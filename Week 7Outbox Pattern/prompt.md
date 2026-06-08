Problem:

DB Success

Kafka Publish Fail

Data Inconsistency

AI Prompt:

Implement Outbox Pattern.

Tables:

orders
outbox

Transaction:

1. Insert Order
2. Insert Outbox Event

Worker:

Read Outbox
Publish Kafka
Mark Sent

Provide complete implementation.

Goal:

Understand reliable event publishing.