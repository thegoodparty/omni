# Braintrust Integration

Braintrust provides LLM observability, evaluation, and prompt management for gp-ai.

## Enablement Strategy

**API key presence controls enablement:**
- `BRAINTRUST_API_KEY` present → Braintrust enabled
- `BRAINTRUST_API_KEY` absent → gracefully disabled (no-op, no errors)

This follows the principle of least privilege: services only get credentials they need.

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `BRAINTRUST_API_KEY` | No | None | Enables Braintrust when set |

## Project Naming

Each folder in gp-ai maps to a Braintrust project. Pass the project name in code:

| Folder | Braintrust Project |
|--------|-------------------|
| `serve/hierarchical_discovery` | `hierarchical-discovery` |
| `ai_generated_campaign_plan` | `campaign-plan` |
| `serve/analyze_texts` | `analyze-texts` |
| `hubspot_ddhq_match` | `hubspot-ddhq-match` |

Within `hierarchical-discovery`, `ClusterAnalyzer` loads one of two prompt slugs
to name a cluster's theme, picked by the v1_pipeline orchestrator from the
run's `SOURCE_TYPE`: `cluster-analysis` for poll runs (SMS poll replies), and
`feedback-cluster-analysis` for issue-capture feedback runs (canvasser notes,
product-neutral wording since the run doesn't know Win vs. Serve) -- see
`serve/v1_pipeline/README.md` § Feedback source.

## Usage

```python
from shared.braintrust import (
    init_braintrust,
    traced_llm_call,
    load_prompt_from_braintrust,
    flush_logs,
    is_enabled,
    get_client,
    BraintrustClient,
)

# Initialize at startup with project name (required)
init_braintrust(project="hierarchical-discovery")

# Wrap LLM calls for tracing
result = traced_llm_call(
    name="cluster_analysis",
    input_data={"cluster_id": 5, "messages": ["..."]},
    llm_call_fn=lambda: client.generate_content(prompt),
    prompt=prompt_text,  # Optional: log the prompt separately
    metadata={"source": "hierarchical_discovery"},
    tags=["production", "v1"]  # Optional: tags for filtering in UI
)

# Load prompts from Braintrust (with local fallback). Hosted prompts render in
# strict mode: a placeholder the variables do not cover raises, and the call
# falls back to fallback_prompt with a warning instead of sending blanks.
prompt = load_prompt_from_braintrust(
    prompt_name="cluster-analysis-v1",
    fallback_prompt="Analyze this: {input}",
    variables={"input": data}
)

# Which source load_prompt() used for this name ("hosted" or "fallback"),
# across every call made for it since the client was (re)initialized, or
# None if it was never called. Sticky to "fallback": one run calls
# load_prompt() once per cluster, and once any of those calls falls back
# this stays "fallback" even if a later call for the same name renders
# hosted. The v1_pipeline orchestrator reads this for "cluster-analysis"
# and carries it onto the pollAnalysisComplete / feedbackSynthesisComplete
# completion events as promptSource, so a fallback is visible in gp-api's
# logs (which reach Grafana, unlike this service's) and pages through the
# shared-synthesis-prompt-fallback alert there.
source = get_client().get_prompt_source("cluster-analysis-v1")

# Why it fell back: "mismatch" (the hosted prompt rendered but strict mode
# refused the variables this code sends) or "unavailable" (the prompt could
# not be fetched at all -- a rejected API key, a network failure, or a slug
# that does not exist), or None when it did not fall back. Recorded first-
# reason-wins, and carried onto the completion events as
# promptFallbackReason so gp-api's warning line and the
# shared-synthesis-prompt-fallback alert say which of the two happened
# instead of sending the reader to compare prompt placeholders every time.
reason = get_client().get_prompt_fallback_reason("cluster-analysis-v1")

# Both reasons are decided in `load_prompt`, not where the SDK happens to
# raise: `braintrust.load_prompt` only returns a wrapper around a LazyValue,
# and the HTTP fetch runs on the first metadata access, which is inside
# `prompt.build()` -- the same place strict mode refuses the variables. So
# shared/braintrust.py resolves the fetch (`prompt.slug`) before building:
# a raise there can only mean "the prompt never arrived" and reports
# `unavailable`, and a raise out of `build()` afterwards is a strict-mode
# refusal and reports `mismatch`. Without that, a rejected API key is
# labelled `mismatch` and the alert sends the reader to compare prompt text.

# Flush logs before shutdown
flush_logs()

# Check if enabled
if is_enabled():
    print("Braintrust is active")

# Get direct access to the singleton client
client = get_client()
print(f"Current project: {client.get_project()}")

# Reset for testing (clears singleton, allows re-initialization)
BraintrustClient.reset_instance()
```

## How to Enable for a New Service

### 1. Add Secret to AWS Secrets Manager

The API key should already be in `AI_SECRETS_DEV` and `AI_SECRETS_PROD`. If not:

```bash
# Get current secret value
aws secretsmanager get-secret-value --secret-id AI_SECRETS_DEV --query SecretString --output text | jq '.'

# Update with new key (merge with existing)
aws secretsmanager update-secret --secret-id AI_SECRETS_DEV --secret-string '{"GEMINI_API_KEY":"...", "BRAINTRUST_API_KEY":"sk-xxx", ...}'
```

### 2. Add Secret Reference in Terraform

In your service's Terraform module (e.g., `infrastructure/modules/serve-analyze-fargate/main.tf`), add to `container_definitions` secrets:

```hcl
secrets = [
  # ... existing secrets ...
  {
    name      = "BRAINTRUST_API_KEY"
    valueFrom = "arn:aws:secretsmanager:${data.aws_region.current.name}:${data.aws_caller_identity.current.account_id}:secret:AI_SECRETS_${upper(var.environment)}:BRAINTRUST_API_KEY::"
  }
]
```

### 3. Initialize in Code

In your service code, call `init_braintrust` with the project name:

```python
from shared.braintrust import init_braintrust

init_braintrust(project="your-project-name")
```

### 4. Deploy

```bash
cd infrastructure/environments/dev/serve-analyze-fargate
terraform apply
```

## Rollout History

| Service | Environment | Status | Date |
|---------|-------------|--------|------|
| serve-analyze (hierarchical_discovery) | dev | Experiment | TBD |

## Architecture Notes

- **Singleton pattern**: One BraintrustClient instance per process
- **Graceful degradation**: If braintrust package not installed or API key missing, all functions become no-ops
- **No double LLM calls**: The `traced_llm_call` function executes the LLM call once, then logs. If logging fails, the result is still returned.

## Troubleshooting

**Braintrust not logging:**
1. Check if `BRAINTRUST_API_KEY` is set: `echo $BRAINTRUST_API_KEY`
2. Check logs for "Braintrust initialized" or "BRAINTRUST_API_KEY not set"
3. Verify `braintrust` package is installed: `uv add braintrust`
