# GP AI Projects

AI-powered tools for political campaign planning, message analysis, and voter data matching at GoodParty.org.

## What is here

A `uv` workspace. Each workspace member is its own deployable; the infrastructure
that runs them is Terraform under `infrastructure/`.

### Serve Pipeline (`serve/`)
Production message analysis system deployed on AWS ECS Fargate.

- **`v1_pipeline/`** — workspace member. Message consolidation, classification,
  clustering, DynamoDB upload.
- **`hierarchical_discovery/`** — not a member, but ships inside the
  `v1_pipeline` image: the Dockerfile COPYs it and the pipeline's clustering
  adapter imports it.

### Autopilot (`autopilot/`)
The conductor Lambda plus its stage-runner agent: scheduled sweeps that drive
work across ClickUp and the product, and the Playwright-installed agent image
variant that does the browser work.

### Infrastructure (`infrastructure/`)
Terraform modules and per-environment roots for everything above, including the
`case-scout` bucket that the in-gp-api case scout writes to.

## Setup

### Prerequisites
```bash
curl -LsSf https://astral.sh/uv/install.sh | sh
```

### Environment Setup
```bash
uv sync --all-packages
source .venv/bin/activate
```

`--all-packages` is required. A bare `uv sync` at the workspace root installs
only the root project's dependencies, and the first member test that imports a
member-only dep fails with `ModuleNotFoundError`.

### Required API Keys
Create a `.env` file:
```bash
GEMINI_API_KEY=your_gemini_api_key
TAVILY_API_KEY=your_tavily_api_key
DATABRICKS_API_KEY=your_databricks_api_key
DATABRICKS_SERVER_HOSTNAME=your-workspace.cloud.databricks.com
DATABRICKS_HTTP_PATH=/sql/1.0/warehouses/your-warehouse-id
BRAINTRUST_API_KEY=your_braintrust_api_key  # For LLM tracing
```

## Running

### Serve Pipeline
```bash
# V1 pipeline with test mode
uv run serve/v1_pipeline/scripts/run_pipeline.py --campaign berkley --test

# Debug mode
ENVIRONMENT=development uv run serve/v1_pipeline/scripts/run_pipeline.py --campaign berkley --test
```

## Workspace Structure

This is a **uv workspace** with multiple packages, so each image installs only
what it needs:

```
packages/gp-ai/
├── pyproject.toml                 # Root: deps for local development across all members
├── shared/
│   └── pyproject.toml             # gp-shared: core utilities
├── serve/v1_pipeline/
│   └── pyproject.toml             # gp-v1-pipeline: pipeline-specific deps
└── autopilot/
    └── pyproject.toml             # autopilot Lambda and stage-runner agent
```

**Adding dependencies:**
- Shared utilities (llm, logger, braintrust) → `shared/pyproject.toml`
- Pipeline-specific (matplotlib, scipy) → `serve/v1_pipeline/pyproject.toml`

Docker builds use `uv sync --package <name>` to install only required dependencies.

## Project Structure

```
packages/gp-ai/
├── serve/                        # Message analysis
│   ├── v1_pipeline/              # Main pipeline (Docker-deployed)
│   └── hierarchical_discovery/   # Multi-cluster analysis, COPYd into the pipeline image
├── autopilot/                    # Conductor Lambda + stage-runner agent
├── shared/                       # Shared libraries
│   ├── llm_gemini.py             # Gemini client (primary)
│   ├── braintrust.py             # LLM tracing integration
│   ├── logger.py                 # Environment-aware logging
│   └── databricks_client.py      # Databricks connector
└── infrastructure/               # Terraform
    ├── environments/             # dev/prod roots
    └── modules/                  # Reusable modules
```

## Key Libraries

| Library | Purpose |
|---------|---------|
| `google-genai` | Gemini LLM completions and embeddings |
| `braintrust` | LLM call tracing and monitoring |
| `pandas`, `pyarrow` | Data processing |
| `tavily-python` | Web search integration |
| `boto3` | AWS services (S3, DynamoDB) |

## Debug Mode

```bash
ENVIRONMENT=development uv run <script>
```

## Deployment

Docker images are built for ARM64 (Graviton) and deployed via:
- **ECS Fargate** — container execution
- **Lambda** — triggers and scheduled jobs
- **Secrets Manager** — API key management

See `infrastructure/` for Terraform configurations.

## Important Notes

- **Databricks**: READ-ONLY access (SELECT queries only)
- **LLM Client**: Use `shared/llm_gemini.py` (not deprecated `llm.py`)
- **Tracing**: Braintrust integration for production LLM monitoring
- **Cost Tracking**: Built-in token usage and API cost tracking
