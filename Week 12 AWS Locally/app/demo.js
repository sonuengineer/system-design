/**
 * Week 12: AWS Locally — Combined Demo Runner
 *
 * Runs all AWS LocalStack examples sequentially.
 * Usage: node demo.js
 *
 * Make sure LocalStack is running:
 *   docker compose up -d
 */

console.log("\n╔══════════════════════════════════════════════╗");
console.log("║  Week 12: AWS Locally with LocalStack        ║");
console.log("║  Learn AWS services without paying            ║");
console.log("╚══════════════════════════════════════════════╝");

const args = process.argv.slice(2);
const service = args[0];

async function main() {
  if (!service || service === "s3") {
    await require("./s3-example");
  }

  if (!service || service === "sqs") {
    await require("./sqs-example");
  }

  if (!service || service === "sns") {
    await require("./sns-example");
  }

  if (!service || service === "lambda") {
    await require("./lambda-example");
  }

  if (!service || service === "dynamodb") {
    await require("./dynamodb-example");
  }

  console.log("\n╔══════════════════════════════════════════════╗");
  console.log("║  All AWS examples completed!                ║");
  console.log("╚══════════════════════════════════════════════╝");
}

main().catch(console.error);
