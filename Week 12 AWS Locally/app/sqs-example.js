/**
 * SQS Example with LocalStack
 *
 * Demonstrates: Create queue, send message, receive message, delete message
 */

const { SQSClient, CreateQueueCommand, ListQueuesCommand, SendMessageCommand, ReceiveMessageCommand, DeleteMessageCommand } = require("@aws-sdk/client-sqs");

const sqs = new SQSClient({
  endpoint: process.env.AWS_ENDPOINT || "http://localhost:4566",
  region: process.env.AWS_REGION || "us-east-1",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

const QUEUE_NAME = "my-test-queue";

async function run() {
  console.log("\n📬 SQS Example");
  console.log("═".repeat(50));

  // 1. Create queue
  console.log(`Creating queue: ${QUEUE_NAME}...`);
  const { QueueUrl } = await sqs.send(new CreateQueueCommand({ QueueName: QUEUE_NAME }));
  console.log(`  ✅ Queue URL: ${QueueUrl}\n`);

  // 2. List queues
  const { QueueUrls } = await sqs.send(new ListQueuesCommand({}));
  console.log("Queues:", QueueUrls.join(", "), "\n");

  // 3. Send a message
  console.log("Sending 3 messages...");
  for (let i = 1; i <= 3; i++) {
    await sqs.send(new SendMessageCommand({
      QueueUrl,
      MessageBody: JSON.stringify({ id: i, text: `Message ${i}`, timestamp: Date.now() }),
    }));
  }
  console.log("  ✅ Messages sent\n");

  // 4. Receive messages
  console.log("Receiving messages...");
  const { Messages } = await sqs.send(new ReceiveMessageCommand({
    QueueUrl,
    MaxNumberOfMessages: 10,
    WaitTimeSeconds: 2,
  }));

  if (Messages) {
    for (const msg of Messages) {
      console.log(`  📨 ${msg.Body} (ID: ${msg.MessageId})`);
      // 5. Delete each message after processing
      await sqs.send(new DeleteMessageCommand({
        QueueUrl,
        ReceiptHandle: msg.ReceiptHandle,
      }));
    }
    console.log(`  ✅ ${Messages.length} messages processed and deleted\n`);
  }

  console.log("✅ SQS Example Complete\n");
}

run().catch(console.error);
