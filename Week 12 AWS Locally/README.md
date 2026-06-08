# Week 12: AWS Locally — Learn AWS with LocalStack

> **Run S3, SQS, SNS, Lambda, and DynamoDB on your local machine — for free.**

## Quick Start

```bash
cd "Week 12 AWS Locally"
docker compose up -d --build
```

This starts:
- **LocalStack** on port `4566` (all AWS services)
- **Examples runner** — automatically runs all AWS examples

To manually run examples:
```bash
docker compose run examples node demo.js        # All services
docker compose run examples node s3-example.js  # Just S3
```

## Services Covered

| Service | Port | Example File | What It Does |
|---|---|---|---|
| **S3** | 4566 | s3-example.js | Create bucket, upload/download, list objects |
| **SQS** | 4566 | sqs-example.js | Create queue, send/receive/delete messages |
| **SNS** | 4566 | sns-example.js | Create topic, subscribe SQS, publish |
| **Lambda** | 4566 | lambda-example.js | Create function, invoke |
| **DynamoDB** | 4566 | dynamodb-example.js | Create table, CRUD, query, scan |
