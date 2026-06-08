/**
 * DynamoDB Example with LocalStack
 *
 * Demonstrates: Create table, put item, get item, query, scan, update, delete
 */

const { DynamoDBClient, CreateTableCommand, ListTablesCommand, DeleteTableCommand } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, PutCommand, GetCommand, QueryCommand, ScanCommand, UpdateCommand, DeleteCommand } = require("@aws-sdk/lib-dynamodb");

const client = new DynamoDBClient({
  endpoint: process.env.AWS_ENDPOINT || "http://localhost:4566",
  region: process.env.AWS_REGION || "us-east-1",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

const docClient = DynamoDBDocumentClient.from(client);

const TABLE = "orders";
const items = [
  { orderId: "ord-001", userId: "user-1", item: "Wireless Mouse", amount: 29.99, status: "shipped", createdAt: "2024-01-15" },
  { orderId: "ord-002", userId: "user-2", item: "Mechanical Keyboard", amount: 89.99, status: "pending", createdAt: "2024-01-16" },
  { orderId: "ord-003", userId: "user-1", item: "USB-C Hub", amount: 34.99, status: "delivered", createdAt: "2024-01-17" },
  { orderId: "ord-004", userId: "user-3", item: "Monitor Arm", amount: 59.99, status: "shipped", createdAt: "2024-01-18" },
  { orderId: "ord-005", userId: "user-2", item: "Laptop Stand", amount: 44.99, status: "pending", createdAt: "2024-01-19" },
];

async function run() {
  console.log("\n🗄️  DynamoDB Example");
  console.log("═".repeat(50));

  // 1. List tables
  let { TableNames } = await client.send(new ListTablesCommand({}));
  console.log("Existing tables:", TableNames?.join(", ") || "none");

  // 2. Create table (if not exists)
  if (!TableNames?.includes(TABLE)) {
    console.log(`Creating table: ${TABLE}...`);
    await client.send(new CreateTableCommand({
      TableName: TABLE,
      AttributeDefinitions: [
        { AttributeName: "orderId", AttributeType: "S" },
        { AttributeName: "userId", AttributeType: "S" },
      ],
      KeySchema: [
        { AttributeName: "orderId", KeyType: "HASH" },
      ],
      GlobalSecondaryIndexes: [
        {
          IndexName: "userId-index",
          KeySchema: [{ AttributeName: "userId", KeyType: "HASH" }],
          Projection: { ProjectionType: "ALL" },
          ProvisionedThroughput: { ReadCapacityUnits: 5, WriteCapacityUnits: 5 },
        },
      ],
      ProvisionedThroughput: { ReadCapacityUnits: 5, WriteCapacityUnits: 5 },
    }));
    console.log("  ✅ Table created\n");
  } else {
    console.log("  ✅ Table already exists\n");
  }

  // 3. Insert items
  console.log("Inserting items...");
  for (const item of items) {
    await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  }
  console.log(`  ✅ ${items.length} items inserted\n`);

  // 4. Get single item
  const { Item } = await docClient.send(new GetCommand({
    TableName: TABLE,
    Key: { orderId: "ord-001" },
  }));
  console.log("Get Item (ord-001):", JSON.stringify(Item), "\n");

  // 5. Query by userId (using GSI)
  const { Items: userOrders } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    IndexName: "userId-index",
    KeyConditionExpression: "userId = :uid",
    ExpressionAttributeValues: { ":uid": "user-1" },
  }));
  console.log(`Orders for user-1: ${userOrders.length}`);
  userOrders.forEach((o) => console.log(`  📦 ${o.orderId}: ${o.item} ($${o.amount})`));
  console.log();

  // 6. Scan all items
  const { Items: allItems } = await docClient.send(new ScanCommand({ TableName: TABLE }));
  console.log(`Total items (scan): ${allItems.length}\n`);

  // 7. Update an item
  await docClient.send(new UpdateCommand({
    TableName: TABLE,
    Key: { orderId: "ord-002" },
    UpdateExpression: "SET #status = :status",
    ExpressionAttributeNames: { "#status": "status" },
    ExpressionAttributeValues: { ":status": "shipped" },
  }));
  const { Item: updated } = await docClient.send(new GetCommand({
    TableName: TABLE, Key: { orderId: "ord-002" },
  }));
  console.log(`Updated ord-002 status: ${updated.status}\n`);

  // 8. Delete item
  await docClient.send(new DeleteCommand({ TableName: TABLE, Key: { orderId: "ord-005" } }));
  console.log("Deleted ord-005\n");

  console.log("✅ DynamoDB Example Complete\n");
}

run().catch(console.error);
