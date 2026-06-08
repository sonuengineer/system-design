/**
 * SNS Example with LocalStack
 *
 * Demonstrates: Create topic, subscribe SQS queue to topic, publish message
 */

const { SNSClient, CreateTopicCommand, ListTopicsCommand, SubscribeCommand, PublishCommand } = require("@aws-sdk/client-sns");
const { SQSClient, CreateQueueCommand, ReceiveMessageCommand, GetQueueAttributesCommand } = require("@aws-sdk/client-sqs");

const ENDPOINT = process.env.AWS_ENDPOINT || "http://localhost:4566";
const REGION = process.env.AWS_REGION || "us-east-1";
const CREDENTIALS = { accessKeyId: "test", secretAccessKey: "test" };

const sns = new SNSClient({ endpoint: ENDPOINT, region: REGION, credentials: CREDENTIALS });
const sqs = new SQSClient({ endpoint: ENDPOINT, region: REGION, credentials: CREDENTIALS });

const TOPIC_NAME = "my-test-topic";
const QUEUE_NAME = "my-sns-queue";

async function run() {
  console.log("\n📢 SNS + SQS Example");
  console.log("═".repeat(50));

  // 1. Create SNS topic
  console.log(`Creating topic: ${TOPIC_NAME}...`);
  const { TopicArn } = await sns.send(new CreateTopicCommand({ Name: TOPIC_NAME }));
  console.log(`  ✅ Topic ARN: ${TopicArn}\n`);

  // 2. List topics
  const { Topics } = await sns.send(new ListTopicsCommand({}));
  console.log("Topics:", Topics.map((t) => t.TopicArn).join(", "), "\n");

  // 3. Create SQS queue and subscribe to SNS
  console.log(`Creating queue: ${QUEUE_NAME}...`);
  const { QueueUrl } = await sqs.send(new CreateQueueCommand({ QueueName: QUEUE_NAME }));

  // Get queue ARN
  const { Attributes } = await sqs.send(new GetQueueAttributesCommand({
    QueueUrl,
    AttributeNames: ["QueueArn"],
  }));
  const QueueArn = Attributes.QueueArn;

  console.log(`Subscribing queue to topic...`);
  await sns.send(new SubscribeCommand({
    TopicArn,
    Protocol: "sqs",
    Endpoint: QueueArn,
  }));
  console.log("  ✅ Queue subscribed to topic\n");

  // 4. Publish a message to SNS
  console.log("Publishing message to SNS...");
  await sns.send(new PublishCommand({
    TopicArn,
    Message: JSON.stringify({ event: "order.created", orderId: "ord-123", amount: 99.99 }),
    Subject: "New Order",
  }));
  console.log("  ✅ Message published\n");

  // 5. Read message from SQS (should have been delivered by SNS)
  console.log("Reading message from subscribed queue...");
  const { Messages } = await sqs.send(new ReceiveMessageCommand({
    QueueUrl,
    MaxNumberOfMessages: 10,
    WaitTimeSeconds: 2,
  }));

  if (Messages) {
    for (const msg of Messages) {
      console.log(`  📨 ${msg.Body}`);
    }
    console.log(`  ✅ ${Messages.length} messages received via SNS → SQS\n`);
  }

  console.log("✅ SNS Example Complete\n");
}

run().catch(console.error);
