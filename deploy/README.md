# VPC deployment (C4 + C5)

Run the team gateway, console and provider router **inside the customer's own
VPC/account**. Nothing here calls an OpenLLM-hosted service. The container
reuses the same Rust library as the desktop app (`src-tauri`); there is no
forked logic.

```
deploy/
├── Dockerfile                  # console build + headless Rust build + slim runtime
├── docker-compose.yml          # local / single-node VPC, loopback-only ports
├── headless/                   # tiny axum binary: gateway + console + provider API
│   ├── Cargo.toml
│   └── src/main.rs
├── helm/                       # Kubernetes (ClusterIP, non-root, PVC, no ingress object)
├── ecs/task-definition.json    # Fargate task (awsvpc, no public IP, Secrets Manager token)
├── terraform/                  # VPC-safe network + ECS module
└── README.md
```

## Quick start (single node)

```bash
cp .env.example .env
# set OPENLLM_GATEWAY_TOKEN to a random 32-byte value, e.g. openssl rand -hex 32
docker compose -f deploy/docker-compose.yml --env-file .env up --build
curl http://127.0.0.1:8080/healthz
```

The container refuses to start unless `OPENLLM_GATEWAY_TOKEN` is set and at
least 16 characters long. The console is served at `/`; the OpenAI-compatible
team gateway is at `/v1/*`; provider routing is at `/api/providers*`.

Optional S3-compatible registry: `docker compose --profile registry up`.

## Environment variables

### Required / host

| Variable | Meaning |
|---|---|
| `OPENLLM_GATEWAY_TOKEN` | Bearer token for `/v1/*` and `/api/providers*`. Inject from a Secret/SSM; never bake into the image. Min 16 chars. |
| `OPENLLM_BIND_ADDR` | Listen address. Default `0.0.0.0:8080` inside the container; publish only through an internal load balancer. |
| `OPENLLM_DB_PATH` | Path to the SQLite team database. Default `/data/openllm.db`. Mount persistent storage at `/data`. |
| `OPENLLM_CONSOLE_DIR` | Directory containing the built Vite console. Default `/app/console`. |
| `RUST_LOG` | Log filter (`info`, `warn`, `openllm_headless=debug`, …). |
| `OPENLLM_TRUSTED_SIGNING_PUBKEY` | Optional 64-hex Ed25519 **public** key that pins passport/receipt signatures. Empty/omitted = `self-attested`. A present-but-malformed value **fails closed** and is never treated as absent. Inject via the compose `.env`, Helm `.Values.env`, or Terraform `trusted_signing_pubkey`. Never put a private key here. |
| `OPENLLM_ENVIRONMENT` | Set to `production`/`prod` to require that every gateway client key is explicitly bound to an approved use-case intake (`intake_id` + `approval_json`). Unset/other values keep sandbox keys ungoverned. |

### Inference / provider routing

| Variable | Meaning |
|---|---|
| `OPENLLM_INFERENCE_BASE_URL` | OpenAI-compatible runtime used by the legacy gateway (vLLM, SGLang, Ollama, llama.cpp). If unset, gateway uses `Auto`. |
| `OPENLLM_INFERENCE_API_KEY` | Optional key for that runtime. |
| `OPENLLM_PROVIDERS_JSON` | JSON array registering C2 providers at startup. Example: `[{"id":"local-vllm","type":"vllm","base_url":"http://vllm:8000/v1","model":"llama3.2:1b","data_class":"confidential"},{"id":"bedrock","type":"openai","base_url":"https://gateway.internal/v1","model":"claude","data_class":"internal","auth_mode":"aws_iam:us-east-1"}]` |
| `OPENLLM_PROVIDER_KIND` | `local` or `cloud` for generic `type: openai` entries; cloud is capped at `internal` data by the policy matrix. |
| `OPENLLM_MTLS_CERT_DIR` | Directory holding `<cert-id>-cert.pem` and `<cert-id>-key.pem` when `auth_mode: mtls:<cert-id>` is used. Mount as read-only. |

### AWS (Bedrock / SageMaker / S3 registry)

Credentials are resolved in this order and are **never logged**:

1. `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, optional `AWS_SESSION_TOKEN`
2. `AWS_WEB_IDENTITY_TOKEN_FILE` + `AWS_ROLE_ARN` (EKS IRSA / OIDC federation)
3. `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` / `AWS_CONTAINER_CREDENTIALS_FULL_URI` (ECS task role)
4. IMDSv2 (EC2 instance role), unless `AWS_EC2_METADATA_DISABLED=true`

`AWS_REGION` / `AWS_DEFAULT_REGION` selects the region. An explicit `role_arn`
in the registration request forces an STS `AssumeRole` / `AssumeRoleWithWebIdentity`;
a missing credential source is a hard error — unsigned requests are never sent.

### Vertex AI

`GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_REGION`, and either
`GOOGLE_OAUTH_ACCESS_TOKEN` or a GCP workload identity exposing the metadata
token endpoint. For S3-compatible stores set `AWS_*` credentials as above and
configure `path_style: true` in the registry request (MinIO, Ceph, R2).

## Trust-anchor bootstrap (passport verification)

Passports are signed by the device's Ed25519 receipt key. Without a pinned
public key a verifier can only say the document is *self-attested*; pinning the
key turns it into an attributable, independently verifiable artifact.

1. Generate the first passport on the device that will produce evidence and
   export it (e.g. the `generate_compliance_passport` command / the UI export).
2. Read **only** the public field `signing_public_key` (64 hex characters) from
   that JSON. Do **not** export or ship `receipt-signing.key` — the private seed
   stays on the device.
3. Pin that value on every verifier/deployment by either:
   - writing it to `<app_data>/openllm-studio/trusted-signing.pub` (override the
     directory with `OPENLLM_TRUST_ANCHOR_DIR` in tests/CI), or
   - setting `OPENLLM_TRUSTED_SIGNING_PUBKEY=<64-hex>` in the process environment
     (compose `.env`, Helm `env`, ECS/Terraform variable as described above).
   The environment value takes precedence over the file. One line, no quotes,
   no PEM header.
4. Verify with `verify --passport exported.json --anchor <same-hex>` (or let the
   app verifier read the configured anchor). `anchor_status` in the JSON verdict
   reports `provided`, `pinned`, `not_configured`, or `malformed: <reason>`.

Pin the key **after** the first passport is generated but **before** anyone
relies on verification: rotating the device key or pinning the wrong key makes
older passports fail closed, which is the intended signal.

## Cloud model registry (C5)

Tauri commands (also available as Rust functions):

- `cloud_registry_push(config, local_path, name, version, filename)` — signs the
  local bundle with the device Notary key, streams it to S3 with SigV4, and
  uploads `<key>.notary.json` beside it.
- `cloud_registry_pull(config, name, version, destination, trusted_pubkey)` —
  downloads to a `.partial` file, checks SHA-256 **and** Ed25519 with
  `notary::verify_record_with_key`, then atomically promotes it. Bad bundles
  are deleted, never promoted.
- `cloud_registry_list(config, prefix)` — signed ListObjectsV2.
- `cloud_registry_verify(config, local_path, record, trusted_pubkey)` — offline
  verification.

`trusted_signer_pubkey` (hex-encoded Ed25519 verifying key) is the trust root.
If omitted, the local device key is used. Pin the org's public key in every
site for multi-site distribution.

## Kubernetes

```bash
kubectl create secret generic openllm-gateway \
  --from-literal=OPENLLM_GATEWAY_TOKEN="$(openssl rand -hex 32)"
helm upgrade --install openllm deploy/helm \
  --set image.repository=<your-ecr>/openllm-studio \
  --set image.tag=0.1.7
```

Defaults are ClusterIP-only, non-root (`10001`), no privilege escalation, all
capabilities dropped, and a 10Gi PVC. Ingress is deliberately not created —
add an internal ingress/gateway with TLS yourself.

## ECS / Terraform

`deploy/ecs/task-definition.json` uses `awsvpc`, Fargate, an EFS mount at
`/data`, CloudWatch logs, and reads the token from Secrets Manager. Terraform
(`deploy/terraform/`) creates **only** a security group, log group, cluster,
task definition and service. It never creates a VPC, IGW, NAT gateway or public
IP; `assign_public_ip = false` is explicit and `allowed_ingress_cidrs` defaults
to empty (fail closed).

```bash
cd deploy/terraform
terraform init
terraform apply \
  -var='vpc_id=vpc-...' \
  -var='private_subnet_ids=["subnet-a","subnet-b"]' \
  -var='allowed_ingress_cidrs=["10.0.0.0/8"]' \
  -var='image=<account>.dkr.ecr.<region>.amazonaws.com/openllm-studio:0.1.7' \
  -var='gateway_token_secret_arn=arn:aws:secretsmanager:...' \
  -var='task_role_arn=arn:aws:iam::...:role/openllm-task' \
  -var='execution_role_arn=arn:aws:iam::...:role/openllm-exec' \
  -var='efs_file_system_id=fs-...'
```

The task role (not the container) should hold Bedrock/SageMaker/S3 IAM
permissions. This is the "runs in your account, under your IAM roles" story.

## Security notes

- No credentials, tokens or signed headers are ever logged or returned by a
  command. `AwsCredentials` has a redacting `Debug` impl.
- `Confidential` data can never be routed to a cloud provider: enforcement is
  in Rust (`ProviderRegistry::route_decision`), not the UI.
- The container has no Tauri webview and needs no X display; system webkit
  libraries are present only because the reused library links them.
