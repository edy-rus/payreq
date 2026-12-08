variable "region" {
  description = "AWS region for the table."
  type        = string
}

variable "table_name" {
  description = "Name of the DynamoDB table."
  type        = string
  default     = "payreq"
}
