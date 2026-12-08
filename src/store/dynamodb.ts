import {
  ConditionalCheckFailedException,
  CreateTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
  ResourceInUseException,
  TransactionCanceledException,
  waitUntilTableExists,
} from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, PutCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import type { PaymentRequest, Status } from "../domain/payment-request.ts";
import type { IdempotencyRecord, Store } from "./store.ts";

export interface DynamoDBOptions {
  table: string;
  region: string;
  endpoint?: string;
}

// Requests and idempotency keys share one table, told apart by the key prefix.
const requestKey = (id: string) => `request#${id}`;
const idempotencyKey = (key: string) => `idempotency#${key}`;

function withoutKey<T>(item: Record<string, unknown> | undefined): T | undefined {
  if (!item) return undefined;
  const copy = { ...item };
  delete copy.pk;
  return copy as T;
}

export class DynamoDBStore implements Store {
  private readonly table: string;
  private readonly client: DynamoDBClient;
  private readonly doc: DynamoDBDocumentClient;

  constructor({ table, region, endpoint }: DynamoDBOptions) {
    this.table = table;
    // Short timeouts so a slow or missing database fails a request quickly
    // instead of holding it open.
    this.client = new DynamoDBClient({
      region,
      endpoint,
      requestHandler: { connectionTimeout: 1000, requestTimeout: 3000 },
    });
    this.doc = DynamoDBDocumentClient.from(this.client);
  }

  async get(id: string) {
    const result = await this.doc.send(
      new GetCommand({ TableName: this.table, Key: { pk: requestKey(id) }, ConsistentRead: true }),
    );
    return withoutKey<PaymentRequest>(result.Item);
  }

  async create(pr: PaymentRequest, idempotency?: IdempotencyRecord) {
    const puts: Record<string, unknown>[] = [{ pk: requestKey(pr.id), ...pr }];
    if (idempotency) puts.push({ pk: idempotencyKey(idempotency.key), ...idempotency });

    try {
      await this.doc.send(
        new TransactWriteCommand({
          TransactItems: puts.map((Item) => ({
            Put: { TableName: this.table, Item, ConditionExpression: "attribute_not_exists(pk)" },
          })),
        }),
      );
      return undefined;
    } catch (error) {
      const keyTaken =
        idempotency &&
        error instanceof TransactionCanceledException &&
        error.CancellationReasons?.[1]?.Code === "ConditionalCheckFailed";
      if (!keyTaken) throw error;

      const existing = await this.doc.send(
        new GetCommand({ TableName: this.table, Key: { pk: idempotencyKey(idempotency.key) }, ConsistentRead: true }),
      );
      return withoutKey<IdempotencyRecord>(existing.Item);
    }
  }

  async update(pr: PaymentRequest, expected: Status) {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.table,
          Item: { pk: requestKey(pr.id), ...pr },
          ConditionExpression: "#status = :expected",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: { ":expected": expected },
        }),
      );
      return true;
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return false;
      throw error;
    }
  }

  async ping() {
    await this.client.send(new DescribeTableCommand({ TableName: this.table }));
  }

  // For DynamoDB Local only. Real tables come from infra/main.tf, which must
  // keep the same key schema.
  async createTable() {
    try {
      await this.client.send(
        new CreateTableCommand({
          TableName: this.table,
          BillingMode: "PAY_PER_REQUEST",
          AttributeDefinitions: [{ AttributeName: "pk", AttributeType: "S" }],
          KeySchema: [{ AttributeName: "pk", KeyType: "HASH" }],
        }),
      );
    } catch (error) {
      if (!(error instanceof ResourceInUseException)) throw error;
    }
    await waitUntilTableExists({ client: this.client, maxWaitTime: 30 }, { TableName: this.table });
  }
}
