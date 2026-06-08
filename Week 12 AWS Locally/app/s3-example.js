/**
 * S3 Example with LocalStack
 *
 * Demonstrates: Create bucket, list buckets, upload file, download file, list objects
 */

const { S3Client, CreateBucketCommand, ListBucketsCommand, PutObjectCommand, GetObjectCommand, ListObjectsCommand } = require("@aws-sdk/client-s3");

const s3 = new S3Client({
  endpoint: process.env.AWS_ENDPOINT || "http://localhost:4566",
  region: process.env.AWS_REGION || "us-east-1",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
  forcePathStyle: true,
});

const BUCKET = "my-test-bucket";

async function run() {
  console.log("\n📦 S3 Example");
  console.log("═".repeat(50));

  // 1. Create bucket
  console.log(`Creating bucket: ${BUCKET}...`);
  await s3.send(new CreateBucketCommand({ Bucket: BUCKET }));
  console.log("  ✅ Bucket created\n");

  // 2. List buckets
  const { Buckets } = await s3.send(new ListBucketsCommand({}));
  console.log("Buckets:", Buckets.map((b) => b.Name).join(", "), "\n");

  // 3. Upload a file
  const key = "hello.txt";
  const content = "Hello from LocalStack!";
  console.log(`Uploading ${key}...`);
  await s3.send(new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    Body: content,
    ContentType: "text/plain",
  }));
  console.log("  ✅ Uploaded\n");

  // 4. List objects
  const { Contents } = await s3.send(new ListObjectsCommand({ Bucket: BUCKET }));
  console.log("Objects in bucket:");
  Contents.forEach((o) => console.log(`  📄 ${o.Key} (${o.Size} bytes)`));
  console.log();

  // 5. Download and read
  const { Body } = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  const data = await Body.transformToString();
  console.log(`Downloaded ${key}: "${data}"\n`);

  console.log("✅ S3 Example Complete\n");
}

run().catch(console.error);
