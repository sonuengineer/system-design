Architecture:

Order
 ↓
Payment
 ↓
Inventory

AI Prompt:

Create Saga Orchestration.

Flow:

Order Created
Payment Success
Inventory Reserved

If payment fails:

Cancel Order
Release Inventory

Use Kafka events.

Goal:

Understand distributed transactions.