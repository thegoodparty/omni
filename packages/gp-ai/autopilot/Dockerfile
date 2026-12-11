# Build context is packages/gp-ai (same as engineer_agent/Dockerfile), PLUS two
# named additional contexts: "runbooks" (packages/runbooks) and, since
# ENG-11149, "omni-checkout" (the repo root) — the warm-image bake below COPYs
# CI's own already-authenticated, already-shallow checkout rather than cloning
# omni again over the network. Build locally from packages/gp-ai — every path
# below is relative to that cwd, matching how this file was actually built and
# verified:
#
#   docker buildx build \
#     --build-context runbooks=../runbooks \
#     --build-context omni-checkout=../.. \
#     -f autopilot/Dockerfile \
#     --build-arg INSTALL_PLAYWRIGHT=false \
#     -t autopilot-agent .
#
# Requires a buildx-capable builder (the plain legacy `docker build` does not
# understand --build-context). CI already sets up docker/setup-buildx-action
# for gp-ai; wiring this image in needs one extra `build-contexts` input
# alongside the existing `context: packages/gp-ai` — since actions/checkout
# puts CI's cwd at the repo root (not packages/gp-ai), that line reads
# `build-contexts: runbooks=packages/runbooks,omni-checkout=.`,
# repo-root-relative rather than the packages/gp-ai-relative `../..` used
# above. See gp-ai.yml's build job (task 13).

# Stage 1: Builder
FROM public.ecr.aws/docker/library/python:3.12-slim AS builder

WORKDIR /app

# Install uv
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

# Install git for cloning repos
RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    openssh-client \
    && rm -rf /var/lib/apt/lists/*

# Copy workspace files
COPY uv.lock ./
COPY pyproject.toml ./
COPY shared/pyproject.toml ./shared/
COPY autopilot/pyproject.toml ./autopilot/

# Copy source code
COPY shared/ ./shared/
COPY autopilot/ ./autopilot/

# Install dependencies for this package only
RUN uv sync --frozen --no-dev --package gp-autopilot

# Stage 2: Runtime
FROM public.ecr.aws/docker/library/python:3.12-slim

WORKDIR /app

# Install runtime dependencies
RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    openssh-client \
    curl \
    unzip \
    ca-certificates \
    xz-utils \
    procps \
    jq \
    && rm -rf /var/lib/apt/lists/*

# Install Node.js via official binary (avoids python3 dependency issues)
RUN ARCH=$(uname -m) && \
    if [ "$ARCH" = "x86_64" ]; then NODE_ARCH="x64"; \
    elif [ "$ARCH" = "aarch64" ]; then NODE_ARCH="arm64"; fi && \
    curl -fsSL "https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-${NODE_ARCH}.tar.xz" -o node.tar.xz && \
    tar -xJf node.tar.xz -C /usr/local --strip-components=1 && \
    rm node.tar.xz

# Install Claude CLI globally
RUN npm install -g @anthropic-ai/claude-code

# Install AWS CLI (multi-arch)
RUN ARCH=$(uname -m) && \
    if [ "$ARCH" = "x86_64" ]; then \
        curl "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o "awscliv2.zip"; \
    elif [ "$ARCH" = "aarch64" ]; then \
        curl "https://awscli.amazonaws.com/awscli-exe-linux-aarch64.zip" -o "awscliv2.zip"; \
    fi && \
    unzip awscliv2.zip && \
    ./aws/install && \
    rm -rf awscliv2.zip aws

# Install GitHub CLI (multi-arch)
RUN ARCH=$(uname -m) && \
    if [ "$ARCH" = "x86_64" ]; then GH_ARCH="amd64"; \
    elif [ "$ARCH" = "aarch64" ]; then GH_ARCH="arm64"; fi && \
    curl -sL "https://github.com/cli/cli/releases/download/v2.63.2/gh_2.63.2_linux_${GH_ARCH}.tar.gz" | tar xz && \
    mv gh_2.63.2_linux_${GH_ARCH}/bin/gh /usr/local/bin/ && \
    rm -rf gh_2.63.2_linux_${GH_ARCH}

# Copy virtual environment from builder
COPY --from=builder /app/.venv /app/.venv

# Copy source code
COPY --from=builder /app/shared /app/shared
COPY --from=builder /app/autopilot /app/autopilot

# Create non-root user (Claude CLI refuses to run as root with bypassPermissions)
RUN useradd -m -s /bin/bash agent && \
    mkdir -p /workspace /home/agent/.ssh /home/agent/.aws && \
    chown -R agent:agent /workspace /home/agent /app

# Configure git for the agent user
RUN git config --system user.email "gp-bot@goodparty.org" && \
    git config --system user.name "GP Bot"

# Bake a runbooks checkout into the image (the "runbooks" named build context,
# see header comment) so the runbooks skills' resolve-runbooks-dir block finds a
# real repo at $RUNBOOKS_DIR. This is a point-in-time copy, not a live clone —
# unlike ops/delegate/worker, which clones omni fresh on every boot (see
# packages/runbooks/AGENTS.md "Used by the delegate worker"), an autopilot
# image only picks up runbooks changes on its next image build. Repo-scoped
# skills (e.g. /ship-pr, /work-on-clickup) need no separate step: they arrive with the omni
# checkout workspace.prepare_omni_workspace puts in place at container start
# (the warm bake below, refreshed onto origin/main; or a cold clone_omni
# fallback).
COPY --from=runbooks . /opt/runbooks
ENV RUNBOOKS_DIR="/opt/runbooks"

# install.sh's default destination is $CLAUDE_CONFIG_DIR, falling back to
# $HOME/.claude only if unset — this RUN executes as root (before `USER
# agent` below), so $HOME here is /root, not /home/agent. CLAUDE_CONFIG_DIR
# must be set explicitly so the subagents land where the agent user (and
# Claude CLI, run as that user at container start) will actually look.
ENV CLAUDE_CONFIG_DIR="/home/agent/.claude"
RUN /opt/runbooks/install.sh copy user && \
    chown -R agent:agent "$CLAUDE_CONFIG_DIR"

# Warm-image bake (ENG-11149): every stage run used to start from a fresh
# network clone + agent/scripts/worktree-setup.sh-equivalent work the MODEL
# itself paid to run (5-10 min/run, and the source of the ENOSPC incident
# PR #1989's 60 GiB ephemeral storage papers over). Baking omni's source and
# its installed node_modules here turns that into a `git fetch` + `git reset
# --hard` the HARNESS does before the model's first turn (agent/workspace.py's
# prepare_omni_workspace) — unpaid, and seconds instead of minutes.
#
# COPY, not `git clone`: the CI checkout that builds this image is already an
# authenticated, shallow clone of the exact commit being baked (the
# "omni-checkout" named context, see the header comment) — cloning again over
# the network would just re-fetch what's already sitting in the build context,
# for no benefit and one more place a clone could hang or fail. The runtime
# fetch+reset (workspace.py) re-authenticates with that run's own short-lived
# token; nothing bakes a credential here.
#
# --ignore-scripts is the load-bearing half of "no credential in a layer": an
# npm postinstall/prepare script — the repo's own root one, or a transitive
# dependency's — is arbitrary code, and this build passes it no build-time
# secret to find, but ignore-scripts removes the question rather than relying
# on that staying true forever. The skipped lifecycle (root package.json's
# workspace-internal builds, Prisma generation)
# runs once at container start instead (workspace.py's run_post_bake_setup),
# where the run's own real env is in scope and there is no image layer for
# anything to leak into.
#
# The lockfile hash is written to a file OUTSIDE the checkout (a sibling, not
# inside /opt/omni-bake/omni) so `git reset --hard` at runtime can never touch
# it — workspace.py's npm_ci_needed reads it to decide whether the baked
# node_modules still matches HEAD's package-lock.json, or has drifted enough
# since this build that a real `npm ci` is required.
ENV BAKED_OMNI_DIR="/opt/omni-bake"
COPY --from=omni-checkout . "$BAKED_OMNI_DIR/omni"
#
# The bake is best-effort (ENG-11442): it is only a speed-up. If `npm ci` hits
# a registry network error (ECONNRESET) the build still succeeds, with no
# lockfile hash written, and workspace.py's npm_ci_needed treats a missing hash
# as a mismatch and runs a real `npm ci` at container start. The hash is
# written only after a successful install so it can never vouch for a partial
# node_modules.
RUN cd "$BAKED_OMNI_DIR/omni" && \
    { npm ci --ignore-scripts --fetch-retries=5 --fetch-retry-mintimeout=20000 \
        && sha256sum package-lock.json | awk '{print $1}' > "$BAKED_OMNI_DIR/lockfile.sha256" \
      || { echo "WARN: baked npm ci failed; skipping bake, runtime will npm ci" >&2; \
           rm -rf node_modules "$BAKED_OMNI_DIR/lockfile.sha256"; }; } && \
    chown -R agent:agent "$BAKED_OMNI_DIR"

# ARG, not ENV: only needs to affect this build's layers, never the running
# container's environment.
ARG INSTALL_PLAYWRIGHT=false

# Fixed, non-HOME-relative browsers path: this RUN executes as root (before
# `USER agent`), so Playwright's default $HOME/.cache/ms-playwright would
# land the download under /root, unreadable to the agent user the qa stage
# actually runs as. Set before the install so the download itself goes here,
# and left in ENV so the Playwright MCP process (run as agent, at container
# start) resolves the same path instead of looking under /home/agent.
ENV PLAYWRIGHT_BROWSERS_PATH="/opt/ms-playwright"

# Kept LAST (after every base layer above) so an image built with
# INSTALL_PLAYWRIGHT=false never pays for — or invalidates the cache of —
# this layer, and the two variants keep sharing every earlier layer.
#
# Pinned, not `@latest` (ENG-11598): a floating tag made the build depend on
# npm having propagated the newest playwright-core (a fresh release returned
# ETARGET and blocked the dev deploy). It is now the only pin on the browser
# this image bakes, so it and PLAYWRIGHT_MCP_VERSION below have to agree
# (1.59.x) — nothing in the gp-ai uv workspace pins playwright any more.
#
# PLAYWRIGHT_MCP_VERSION is the @playwright/mcp release the agent runs at
# container start (workspace.pin_playwright_mcp_version swaps it into the
# clone's .mcp.json, whose repo default stays @latest for engineers). It must
# bundle a playwright-core whose chromium revision matches the browser baked
# below, or the MCP looks for a revision that isn't in PLAYWRIGHT_BROWSERS_PATH.
# 0.0.69 bundles 1.59.0-alpha-1774912654000: chromium 1217, same as 1.59.0.
# Bump the two together; check with
#   npm view @playwright/mcp@<v> dependencies.playwright-core
# and compare chromium "revision" in each playwright-core's browsers.json.
ARG PLAYWRIGHT_VERSION=1.59.0
ENV PLAYWRIGHT_MCP_VERSION=0.0.69
RUN if [ "$INSTALL_PLAYWRIGHT" = "true" ]; then \
        npx -y playwright@${PLAYWRIGHT_VERSION} install --with-deps chromium && \
        chown -R agent:agent "$PLAYWRIGHT_BROWSERS_PATH"; \
    fi

# Set environment
ENV PATH="/app/.venv/bin:$PATH"
ENV PYTHONPATH="/app"
ENV PYTHONUNBUFFERED=1
ENV WORKSPACE_DIR="/workspace"
ENV HOME="/home/agent"

# Switch to non-root user
USER agent
WORKDIR /workspace

# Mirrors engineer_agent/entrypoint.sh's actual invocation (a bare `python -m
# <package>.agent.main`, not `uv run ...`): the venv is already baked and PATH
# above already points into it, so nothing at container start needs `uv` to
# re-resolve the workspace project.
ENTRYPOINT ["python", "-m", "autopilot.agent.main"]
