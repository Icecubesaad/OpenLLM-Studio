terraform {
  required_version = ">= 1.5"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

provider "aws" {
  region = var.aws_region
  default_tags {
    tags = merge({ ManagedBy = "terraform", Product = "OpenLLM" }, var.tags)
  }
}

locals {
  name = var.name
  # The task definition is a static artifact; only environment-specific values
  # are substituted. No credentials are ever written into Terraform state here.
  task_definition_json = replace(replace(replace(replace(replace(replace(replace(replace(
    file("${path.module}/../ecs/task-definition.json"),
    "__TASK_ROLE_ARN__", var.task_role_arn),
    "__EXECUTION_ROLE_ARN__", var.execution_role_arn),
    "__IMAGE__", var.image),
    "__GATEWAY_TOKEN_SECRET_ARN__", var.gateway_token_secret_arn),
    "__LOG_GROUP__", aws_cloudwatch_log_group.openllm.name),
    "__AWS_REGION__", var.aws_region),
    "__EFS_FILE_SYSTEM_ID__", var.efs_file_system_id),
    "__TRUSTED_SIGNING_PUBKEY__", var.trusted_signing_pubkey)
}

# ---------------------------------------------------------------------------
# Network — security group only. No VPC, IGW, NAT or public IP is created.
# ---------------------------------------------------------------------------

resource "aws_security_group" "openllm" {
  name        = "${local.name}-gateway"
  description = "OpenLLM team gateway in private subnets (no public ingress)"
  vpc_id      = var.vpc_id

  # Ingress is restricted to explicit corporate/CIDR ranges. An empty list
  # means nothing can reach the gateway — deliberately fail closed.
  dynamic "ingress" {
    for_each = toset(var.allowed_ingress_cidrs)
    content {
      description = "OpenLLM gateway from ${ingress.value}"
      from_port   = 8080
      to_port     = 8080
      protocol    = "tcp"
      cidr_blocks = [ingress.value]
    }
  }

  egress {
    description = "AWS APIs / model endpoints"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = var.allowed_egress_cidrs
  }

  # EFS NFS for /data persistence.
  egress {
    description = "EFS NFS"
    from_port   = 2049
    to_port     = 2049
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = { Name = "${local.name}-gateway" }
}

resource "aws_cloudwatch_log_group" "openllm" {
  name              = "/ecs/${local.name}-headless"
  retention_in_days = var.log_retention_days
}

resource "aws_ecs_cluster" "openllm" {
  name = "${local.name}-vpc"
  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

resource "aws_ecs_task_definition" "openllm" {
  family                   = "${local.name}-headless"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = tostring(var.cpu)
  memory                   = tostring(var.memory)
  task_role_arn            = var.task_role_arn
  execution_role_arn       = var.execution_role_arn
  container_definitions    = local.task_definition_json

  volume {
    name = "openllm-data"
    efs_volume_configuration {
      file_system_id     = var.efs_file_system_id
      root_directory     = "/openllm"
      transit_encryption = "ENABLED"
    }
  }

  tags = { Name = "${local.name}-headless" }
}

resource "aws_ecs_service" "openllm" {
  name            = "${local.name}-gateway"
  cluster         = aws_ecs_cluster.openllm.id
  task_definition = aws_ecs_task_definition.openllm.arn
  desired_count   = var.desired_count
  launch_type     = "FARGATE"

  # VPC-safe: private subnets only, and explicitly no public IP assignment.
  network_configuration {
    subnets          = var.private_subnet_ids
    security_groups  = [aws_security_group.openllm.id]
    assign_public_ip = false
  }

  health_check_grace_period_seconds = 60

  lifecycle {
    ignore_changes = [desired_count]
  }

  tags = { Name = "${local.name}-gateway" }
}
