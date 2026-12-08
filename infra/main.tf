terraform {
  required_version = ">= 1.6"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region = var.region
}

# One table holds both payment requests and idempotency keys, told apart by
# the prefix of the partition key. That lets one transaction write both.
# DynamoDB Local cannot run this (see the README), so the same key schema is
# created locally by src/store/dynamodb.ts. Keep the two in step.
resource "aws_dynamodb_table" "payreq" {
  name         = var.table_name
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"

  attribute {
    name = "pk"
    type = "S"
  }

  point_in_time_recovery {
    enabled = true
  }

  deletion_protection_enabled = true
}
