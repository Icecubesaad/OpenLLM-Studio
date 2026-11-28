variable "aws_region" {
  description = "AWS region for the OpenLLM VPC deployment."
  type        = string
  default     = "us-east-1"
}

variable "name" {
  description = "Name prefix for all created resources."
  type        = string
  default     = "openllm"
}

variable "vpc_id" {
  description = "Existing VPC id. OpenLLM does not create or modify the VPC."
  type        = string
}

variable "private_subnet_ids" {
  description = "PRIVATE subnet ids in the VPC. Never pass public subnets."
  type        = list(string)
}

variable "allowed_ingress_cidrs" {
  description = "CIDRs allowed to reach the gateway on port 8080 (e.g. corporate VPN)."
  type        = list(string)
  default     = []
}

variable "allowed_egress_cidrs" {
  description = "CIDRs the task may reach. Defaults to HTTPS-only internet for AWS APIs."
  type        = list(string)
  default     = ["0.0.0.0/0"]
}

variable "image" {
  description = "Container image (ECR URI recommended)."
  type        = string
}

variable "gateway_token_secret_arn" {
  description = "Secrets Manager / SSM Parameter ARN holding OPENLLM_GATEWAY_TOKEN."
  type        = string
}

variable "task_role_arn" {
  description = "IAM role ARN the task assumes (Bedrock/SageMaker/S3 permissions live here)."
  type        = string
}

variable "execution_role_arn" {
  description = "ECS task execution role ARN (ECR pull + CloudWatch logs)."
  type        = string
}

variable "efs_file_system_id" {
  description = "EFS file system id mounted at /data. Must have a mount target in each private subnet."
  type        = string
}

variable "trusted_signing_pubkey" {
  description = "Optional 64-hex Ed25519 PUBLIC key pinning passport/receipt signatures. Empty means self-attested; a malformed non-empty value fails closed at verification time. This is public data, not a secret."
  type        = string
  default     = ""

  validation {
    condition     = var.trusted_signing_pubkey == "" || can(regex("^[0-9a-fA-F]{64}$", var.trusted_signing_pubkey))
    error_message = "trusted_signing_pubkey must be empty or a 64-character hex Ed25519 public key."
  }
}

variable "log_retention_days" {
  description = "CloudWatch log retention in days."
  type        = number
  default     = 90
}

variable "cpu" {
  type    = number
  default = 1024
}

variable "memory" {
  type    = number
  default = 2048
}

variable "desired_count" {
  type    = number
  default = 1
}

variable "tags" {
  type        = map(string)
  default     = {}
}
