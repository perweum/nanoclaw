---
name: add-github
description: Add GitHub integration to NanoClaw. Agents can list PRs, post reviews, check CI status, create issues, and manage repositories using the gh CLI.
---

# Add GitHub Integration

This skill gives NanoClaw agents access to GitHub via the `gh` CLI. It installs `gh` into the container image, passes your GitHub token to the container, and rebuilds the image.

**Status in official nanoclaw repo:** PR #101 (open, not yet merged) proposes a similar approach.

## Phase 1: Pre-flight

Read `.nanoclaw/state.yaml`. If `github` is in `applied_skills`, skip to Phase 3 (Verify token is set).

## Phase 2: Get GitHub Token

Use `AskUserQuestion`:

> To connect GitHub, I need a Personal Access Token (classic):
>
> 1. Go to **github.com → Settings → Developer settings → Personal access tokens → Tokens (classic)**
> 2. Click **Generate new token (classic)**
> 3. Name it "NanoClaw" and select scopes:
>    - `repo` — full repo access (read + write PRs, issues, code)
>    - `workflow` — trigger and manage GitHub Actions (optional)
>    - `read:org` — read org membership (optional, for org repos)
> 4. Click **Generate token** and copy it
>
> Paste your token here (starts with `ghp_`):

Wait for the token, then save it:

```bash
# Save to nanoclaw .env
```

Use `write_env_key` or append to `.env`:
```
GITHUB_TOKEN=ghp_...
```

## Phase 3: Pass Token to Container

The token needs to be added to `readSecrets()` in `src/container-runner.ts` so it's forwarded to the container environment where `gh` can use it.

Find this function in `src/container-runner.ts`:

```typescript
function readSecrets(): Record<string, string> {
  return readEnvFile([
    'CLAUDE_CODE_OAUTH_TOKEN',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_BASE_URL',
    'ANTHROPIC_AUTH_TOKEN',
  ]);
}
```

Add `'GITHUB_TOKEN'` to the array:

```typescript
function readSecrets(): Record<string, string> {
  return readEnvFile([
    'CLAUDE_CODE_OAUTH_TOKEN',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_BASE_URL',
    'ANTHROPIC_AUTH_TOKEN',
    'GITHUB_TOKEN',
  ]);
}
```

**Why this works:** The `gh` CLI automatically uses the `GITHUB_TOKEN` environment variable. It is NOT in the `SECRET_ENV_VARS` striplist in the agent runner, so Bash subprocesses (where `gh` runs) have full access to it.

## Phase 4: Record in state.yaml

Add to `.nanoclaw/state.yaml` under `applied_skills`:

```yaml
  - applied_at: <current ISO timestamp>
    name: github
    mode: tool-only
    version: 1.0.0
```

## Phase 5: Rebuild container and restart

The `gh` CLI must be installed in the container image. Run a full container rebuild:

```bash
./container/build.sh
```

Then rebuild the host process and restart nanoclaw:
```bash
npm run build && launchctl kickstart -k gui/$(id -u)/com.nanoclaw  # macOS
# Linux: npm run build && systemctl --user restart nanoclaw
```

Both steps are required — the container image change is what installs `gh`, and the host restart picks up the new `GITHUB_TOKEN` from `.env`.

## Phase 6: Verify

Tell the user to test with a real repository they have access to:

> GitHub is connected! Try asking:
>
> `@Andy list the open PRs on owner/repo`
>
> Replace `owner/repo` with a real repository (e.g. `perweum/blueprint-ui`).

Check logs if needed:
```bash
tail -f logs/nanoclaw.log
```

## What agents can do with GitHub

The `gh` CLI supports everything via Bash:

```bash
# List open PRs
gh pr list -R owner/repo --json number,title,author,reviewDecision

# View PR diff
gh pr diff 42 -R owner/repo

# Post a review comment
gh pr review 42 -R owner/repo --comment --body "Looks good overall, one suggestion: ..."

# Approve a PR
gh pr review 42 -R owner/repo --approve

# Request changes
gh pr review 42 -R owner/repo --request-changes --body "Please fix the failing tests first."

# List issues
gh issue list -R owner/repo --state open --json number,title,labels

# Create an issue
gh issue create -R owner/repo --title "Bug: ..." --body "..."

# Check CI status
gh pr checks 42 -R owner/repo

# Post a comment on a PR or issue
gh pr comment 42 -R owner/repo --body "..."
gh issue comment 123 -R owner/repo --body "..."

# Get PR details
gh pr view 42 -R owner/repo --json title,body,files,reviews,comments
```

## Troubleshooting

### `gh: command not found`
The container image needs to be rebuilt with `gh` installed. Run:
```bash
./container/build.sh
```
Verify after rebuild:
```bash
docker run --rm nanoclaw-agent:latest which gh
```

### `authentication required` or `401 Unauthorized`
- Verify `GITHUB_TOKEN` is in `.env`
- Verify nanoclaw was restarted after adding it
- Test the token directly: `GITHUB_TOKEN=ghp_... gh auth status`

### `Resource not accessible by token`
Token missing a required scope. Regenerate with the correct scopes (at minimum: `repo`).

## Removal

1. Remove `GITHUB_TOKEN` from `.env`
2. Remove `'GITHUB_TOKEN'` from `readSecrets()` in `src/container-runner.ts`
3. Remove `github` from `.nanoclaw/state.yaml`
4. Restart: `launchctl kickstart -k gui/$(id -u)/com.nanoclaw` (macOS) or `systemctl --user restart nanoclaw` (Linux)
