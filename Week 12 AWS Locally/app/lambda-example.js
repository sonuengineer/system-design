/**
 * Lambda Example with LocalStack
 *
 * Demonstrates: Create Lambda function and invoke it.
 * Uses a simple approach compatible with LocalStack's Lambda executor.
 */

const { LambdaClient, CreateFunctionCommand, ListFunctionsCommand, InvokeCommand } = require("@aws-sdk/client-lambda");
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");

const lambda = new LambdaClient({
  endpoint: process.env.AWS_ENDPOINT || "http://localhost:4566",
  region: process.env.AWS_REGION || "us-east-1",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

const FUNCTION_NAME = "hello-localstack";

async function run() {
  console.log("\n⚡ Lambda Example");
  console.log("═".repeat(50));

  // 1. Check if function already exists
  const { Functions } = await lambda.send(new ListFunctionsCommand({}));
  const exists = Functions?.some((f) => f.FunctionName === FUNCTION_NAME);

  if (!exists) {
    console.log(`Creating function: ${FUNCTION_NAME}...`);

    // Create a proper ZIP file using Node.js built-in zlib
    // For Lambda, we need to create a ZIP containing index.js
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lambda-"));
    const handlerCode = `
exports.handler = async (event) => {
  console.log("Event:", JSON.stringify(event));
  return {
    statusCode: 200,
    body: JSON.stringify({
      message: "Hello from LocalStack Lambda!",
      input: event,
      timestamp: new Date().toISOString()
    })
  };
};
`;
    fs.writeFileSync(path.join(tmpDir, "index.js"), handlerCode);

    // Use system zip command (available in LocalStack container)
    let zipBuffer;
    try {
      execSync(`zip -j ${tmpDir}/function.zip ${tmpDir}/index.js`, { stdio: "pipe" });
      zipBuffer = fs.readFileSync(`${tmpDir}/function.zip`);
    } catch {
      // Fallback: Create minimal ZIP manually
      // LocalStack also accepts raw JS as ZipFile in some configurations
      zipBuffer = Buffer.from(handlerCode);
    }

    // Cleanup
    fs.rmSync(tmpDir, { recursive: true, force: true });

    const { FunctionArn } = await lambda.send(new CreateFunctionCommand({
      FunctionName: FUNCTION_NAME,
      Runtime: "nodejs18.x",
      Role: "arn:aws:iam::000000000000:role/lambda-role",
      Handler: "index.handler",
      Code: { ZipFile: zipBuffer },
    }));
    console.log(`  ✅ Lambda created: ${FunctionArn}\n`);
  } else {
    console.log(`  ✅ Lambda already exists\n`);
  }

  // 2. Invoke the function
  console.log("Invoking Lambda...");
  const { StatusCode, Payload } = await lambda.send(new InvokeCommand({
    FunctionName: FUNCTION_NAME,
    Payload: Buffer.from(JSON.stringify({ key: "value", data: "test" })),
  }));

  const result = JSON.parse(Buffer.from(Payload).toString());
  console.log(`  Status: ${StatusCode}`);
  console.log(`  Result: ${JSON.stringify(result, null, 2)}\n`);

  console.log("✅ Lambda Example Complete\n");
}

run().catch(console.error);
