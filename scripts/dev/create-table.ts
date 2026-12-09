// Creates the table in DynamoDB Local. Real AWS tables come from infra/.
// Usage: STORE=dynamodb AWS_REGION=us-east-1 DYNAMODB_ENDPOINT=http://localhost:8000 node scripts/dev/create-table.ts
import { loadStoreConfig } from "../../src/config.ts";
import { DynamoDBStore } from "../../src/store/dynamodb.ts";

const config = loadStoreConfig();
if (config.kind !== "dynamodb" || !config.endpoint) {
  throw new Error("Set STORE=dynamodb and DYNAMODB_ENDPOINT, this script is for DynamoDB Local only");
}
await new DynamoDBStore(config).createTable();
console.log(`Table ${config.table} is ready`);
