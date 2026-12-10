# Claude Code log format: findings

Investigated in December 2026 against a real, heavily used `~/.claude` folder (Claude Code `2.1.x`):
hundreds of session files and several GB of JSONL. Every finding below comes from structure-only
profiling (keys, types, counts). No prompt or code content was read into this repo. Numbers are
rounded. Where something is uncertain, it is marked **UNCERTAIN**.

---

## 1. Where logs live

```
<claude-dir>/                       # default ~/.claude, override with CLAUDE_CONFIG_DIR
  projects/
    <encoded-project-dir>/          # e.g. -home-dev-my-app (from /home/dev/my-app), C--src-app (from C:\src\app)
      <session-uuid>.jsonl          # main transcript of one session
      <session-uuid>/
        subagents/
          agent-<id>.jsonl          # one file per subagent run (Task/Agent tool)
          agent-<id>.meta.json      # small metadata sidecar (not needed for cost)
        tool-results/               # large tool outputs spilled to disk (ignore)
      memory/                       # auto-memory markdown (ignore)
  settings.json                     # contains "statusLine" when configured
  stats-cache.json                  # Claude Code's own daily activity cache (counts only, no cost)
```

- **Encoded project dir**: every non-alphanumeric character becomes `-`. The encoding is **lossy**:
  `-` and `\` can't be told apart, and long paths get **truncated** (one dir name was cut mid-word).
  So **never decode the dir name**. The real project path comes from the `cwd` field on records.
  Use the dir name only as a grouping key and fallback label.
- **Session id** = file name (`<uuid>.jsonl`). In every main file checked, every record's `sessionId`
  matched the file name, and each file held exactly one session.
- **Subagent files** carry the _parent's_ `sessionId` and `isSidechain: true` (true for every file checked).
  They are counted under the parent session.
- No cross-file duplication was found (the same API response never appears in two files).

## 2. Record types

Each line is one JSON object with a `type` field. Observed types, most frequent first:

| type                                                                          | relevant?      | notes                                                                 |
| ----------------------------------------------------------------------------- | -------------- | --------------------------------------------------------------------- |
| `attachment`                                                                  | no             | context attachments (hooks, files, reminders); the most common record |
| `assistant`                                                                   | **yes**        | API responses, carries `message.usage`                                |
| `user`                                                                        | **sessions**   | prompts, tool results, injected text: see §9                          |
| `api-request`                                                                 | no             | request shape digests                                                 |
| `last-prompt`, `mode`, `session-owner`, `atis-latch`, `permission-mode`       | no             | session state                                                         |
| `ai-title`                                                                    | **sessions**   | `aiTitle`: session title                                              |
| `api-request-blob`, `api-request-shape`, `api-request-route`                  | no             |                                                                       |
| `pr-link`                                                                     | maybe          | `prNumber`, `prUrl`, `prRepository`                                   |
| `system`                                                                      | no             | hooks, compaction markers (`compactMetadata`)                         |
| `queue-operation`, `file-history-*`, `tools-used`, `frame-link`, `artifact-*` | no             |                                                                       |
| `cost-state`                                                                  | **validation** | Claude Code's own running session cost, see §5                        |

The type list is large and keeps growing with Claude Code releases (20+ types). **The parser must
ignore unknown types** and treat only `assistant` (plus optionally `cost-state` and `ai-title`) as meaningful.
No malformed lines or empty lines were found, but the parser must still tolerate them.

## 3. The `assistant` record: where usage lives

```jsonc
{
	"type": "assistant",
	"uuid": "…",
	"parentUuid": "…",
	"sessionId": "<uuid>", // also a duplicate snake_case "session_id" on newer versions
	"timestamp": "2026-11-25T11:22:42.345Z", // ISO-8601 UTC
	"cwd": "/home/dev/my-app", // real project path
	"gitBranch": "main",
	"version": "2.1.332", // Claude Code version
	"isSidechain": false, // true inside subagent files
	"agentId": "…", // present on subagent records
	"requestId": "req_…", // missing on a handful of records (synthetic errors)
	"isApiErrorMessage": true, // only on synthetic error records
	"message": {
		"id": "msg_…",
		"model": "claude-opus-5-5", // or "<synthetic>" for locally generated error messages
		"content": [
			/* exactly ONE block per line: thinking | text | tool_use */
		],
		"stop_reason": "tool_use",
		"usage": {
			"input_tokens": 2,
			"output_tokens": 564,
			"cache_creation_input_tokens": 39409, // = 5m + 1h below
			"cache_read_input_tokens": 33550,
			"cache_creation": {
				"ephemeral_5m_input_tokens": 0,
				"ephemeral_1h_input_tokens": 39409 // Claude Code now mostly writes 1h cache
			},
			"output_tokens_details": { "thinking_tokens": 67 }, // already included in output_tokens
			"server_tool_use": { "web_search_requests": 0, "web_fetch_requests": 0 },
			"service_tier": "standard",
			"speed": "standard", // "fast" = fast mode, priced at a premium
			"iterations": [
				{
					/* same numbers */
				}
			], // always length 1 (or 0) in observed data
			"inference_geo": "global",
			"fallback_credit": null
		}
	}
}
```

Field mapping for v0.1:

| need          | field                                                                                                                                                                                    |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| input tokens  | `message.usage.input_tokens`                                                                                                                                                             |
| output tokens | `message.usage.output_tokens` (includes thinking)                                                                                                                                        |
| cache write   | `message.usage.cache_creation.ephemeral_5m_input_tokens` / `ephemeral_1h_input_tokens`; fallback to `cache_creation_input_tokens` priced as 5m when the breakdown is absent (older logs) |
| cache read    | `message.usage.cache_read_input_tokens`                                                                                                                                                  |
| web search    | `message.usage.server_tool_use.web_search_requests`                                                                                                                                      |
| fast mode     | `message.usage.speed === "fast"`                                                                                                                                                         |
| model         | `message.model` (skip `<synthetic>`: all-zero usage)                                                                                                                                     |
| timestamp     | `timestamp` (UTC ISO)                                                                                                                                                                    |
| session       | `sessionId` (fallback: file name)                                                                                                                                                        |
| project       | `cwd` (fallback: encoded dir name)                                                                                                                                                       |
| branch        | `gitBranch`                                                                                                                                                                              |

## 4. Deduplication: required, and big

Claude Code writes **one line per content block**, and every line repeats the **same `usage`
object** for that API response.

- Only about **45% of assistant lines are unique** `(message.id, requestId)` pairs.
- The rest are duplicates. Every duplicate had identical token counts (none differed).
- A naive sum **overstates cost by about 2.2×**.

**Rule:** dedup key = `message.id + ":" + requestId` (fall back to `message.id`, then to `uuid`).
Count the first occurrence only. The SQLite index enforces this with a `UNIQUE` constraint, which
also makes re-indexing idempotent.

## 5. Ground truth: `cost-state` records

Claude Code periodically writes its own running session total:

```jsonc
{ "type": "cost-state", "sessionId": "…", "totalCostUSD": 1.2345,
  "totalDuration": …, "totalAPIDuration": …, "totalLinesAdded": …, "totalLinesRemoved": …,
  "startTime": 1795000000000, "hasUnknownModelCost": false,
  "modelUsage": { "claude-opus-5-5": { "inputTokens", "outputTokens", "thinkingTokens",
     "cacheReadInputTokens", "cacheCreationInputTokens",
     "cacheCreationEphemeral5mInputTokens", "cacheCreationEphemeral1hInputTokens",
     "webSearchRequests", "costUSD" } } }
```

It usually appears several times per session; within one Claude Code process the last one is the
cumulative total. Totals **restart at 0 for each new process** (e.g. after `/resume`), with a new
`startTime`, so a session's total is the sum over its `startTime`s (observed on real data).
`modelUsage` gives tokens and `costUSD` per model; `cacheCreationInputTokens` = 5m + 1h writes.
It has **no per-message timestamps**.

How cctab uses it (`core/reconcile.ts`): per session and model, reported cost minus transcript cost
(never negative) is stored as "background" rows, spread over the session's UTC days by its
transcript cost. `cctab prices` (`core/price-check.ts`) prices `modelUsage` tokens with
pricing.json and compares with `costUSD`.

### Validation result

With the pricing in `pricing.json` and dedup applied, across every session that had a `cost-state` record:

- **Subagent files must be included.** In some sessions they are about 85% of the cost; without
  them the total is far off, with them it lands within a few percent.
- Our total is consistently **1–5% under** Claude Code's figure (median about 2.5%).
- **Cause:** Claude Code makes background API calls that **are never written to transcripts**.
  The clearest case is `claude-haiku-5-5`: cost-state reports millions of Haiku input tokens
  while transcripts contain almost none (titles, classifiers, summaries). For Opus about 3% of
  cache reads are missing (side queries such as compaction and prompt suggestions).
- When transcripts do contain a call, our per-call math matches exactly (spot-checked: a Haiku cost
  including web searches reconciled to the 7th decimal; Opus with 1h cache writes reconciled exactly).

**Consequence:** transcript-derived cost is a slight **lower bound**. Document it in the README.
In the statusline, prefer the `cost.total_cost_usd` that Claude Code passes on stdin for the
_current session_ (it includes background calls).

## 6. Pricing rules (verified against cost-state)

USD per 1M tokens. 5m cache write = 1.25 × input, 1h cache write = 2 × input. Cache read is
**model-specific** (not always 0.1×).

| model                          | input | output | write 5m | write 1h | read |
| ------------------------------ | ----: | -----: | -------: | -------: | ---: |
| claude-fable-5-2               |     8 |     40 |       10 |       16 | 0.20 |
| claude-opus-5-5                |     4 |     20 |        5 |        8 | 0.20 |
| claude-sonnet-5-5              |     2 |     10 |      2.5 |        4 | 0.10 |
| claude-haiku-5-5 (≤100K input) |  0.10 |   0.50 |    0.125 |     0.20 | 0.01 |
| claude-haiku-5-5 (>100K input) |  0.50 |   2.50 |    0.625 |     1.00 | 0.05 |

- Web search: $10 per 1,000 requests (verified).
- Fast mode (`usage.speed: "fast"`): Opus 5.5 is 2× ($8/$40), Fable 5.2 is 2× ($16/$80).
  **UNCERTAIN:** whether the cache multipliers scale the same way. No fast-mode records were in the data.
- Tiered pricing (Haiku 5.5 above 100K) is decided **per request** by total input
  (input + cache read + cache write). **UNCERTAIN:** the exact threshold semantics. No Haiku request
  in the data exceeded 100K, so the rule comes from docs, not observation.
- Older models (Opus 4.x, Sonnet 4.x, Haiku 4.5, …) come from the public price list. Their rows are not
  validated against local data.

## 7. Statusline integration (from the official docs)

Configured in `settings.json` (user `~/.claude/settings.json`, or project settings):

```json
{
	"statusLine": {
		"type": "command",
		"command": "<shell command>",
		"padding": 0,
		"refreshInterval": 5
	}
}
```

- `padding` (optional, default 0), `refreshInterval` (optional, seconds, min 1).
- Runs on session start/resume, after each assistant message, after `/compact`, on permission or vim mode
  changes, and on the `refreshInterval` timer. **Debounced at 300 ms**. A new trigger **cancels an in-flight run**.
- Output: stdout. Multiple lines are allowed, as are ANSI colors and OSC 8 links. Width comes from the `COLUMNS` env var
  (keep lines ≥4 columns narrower).
- **Windows:** the command runs through Git Bash if installed, else PowerShell. Paths need forward slashes.

stdin JSON (fields relevant to us; many are optional or nullable):

```jsonc
{
  "session_id": "…", "session_name": "…", "transcript_path": "/…/<uuid>.jsonl",
  "cwd": "…", "workspace": { "current_dir": "…", "project_dir": "…", "git_worktree": "…",
                             "repo": { "host", "owner", "name" } },
  "model": { "id": "claude-opus-5-5", "display_name": "Opus" },
  "version": "2.1.90",
  "cost": { "total_cost_usd": 0.01234, "total_duration_ms": …, "total_api_duration_ms": …,
            "total_lines_added": …, "total_lines_removed": … },
  "context_window": { "total_input_tokens", "total_output_tokens", "context_window_size",
                      "used_percentage" /* nullable */, "remaining_percentage",
                      "current_usage" /* nullable */ },
  "exceeds_200k_tokens": false, "fast_mode": false,
  "effort": { "level": "high" }, "thinking": { "enabled": true },
  "rate_limits": { "five_hour": { "used_percentage", "resets_at" },
                   "seven_day": { … }, "spend_limit": { … } },   // subscribers only, may be absent
  "prompt_cache": { "warm", "hit_ratio", … },
  "worktree": { "branch", … }, "pr": { "number", "url", "review_state" }
}
```

Implications:

- **Session cost and context %** are provided directly on stdin, so there's nothing to compute.
  Our value-add is **today's total across all sessions/projects**, plus burn rate and rate limits.
- **Git branch is not on stdin** (except `worktree.branch`). Read `.git/HEAD` directly
  instead of spawning `git`, because a process spawn costs tens of ms on Windows.
- `transcript_path` tells us exactly which file to incrementally tail for a fresh "today" number.

## 8. Uncertainties and open questions

1. Background API calls are absent from transcripts, so usage reports are a 1–5% lower bound (see §5).
2. `cost-state` across `/resume`: it **resets** (new `startTime`, total from 0), seen on real data. The docs say stdin
   `cost.total_cost_usd` "resets to $0 when `/clear` starts a new session".
3. Fast-mode and tiered-pricing details are doc-derived and unobserved (see §6).
4. Some records carry both `sessionId` and `session_id`. Read `sessionId` first.
5. The record schema changes often (many fields only exist on recent versions). Parse with loose
   schemas and pick only the fields in §3.

## 9. `user` records: what the user typed vs. everything else

Most `user` records are not typed by the user. Measured on 44k real records (structure only):
~93% are tool results, the rest is a mix of prompts and text Claude Code injects. `core/transcript.ts`
is the one place that tells them apart, in this order:

| signal                                                                                                                                                                                                                                                   | meaning                                | shown as           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------ |
| `isMeta: true`                                                                                                                                                                                                                                           | injected instruction (skills, caveats) | skipped            |
| `isCompactSummary: true` (also `isVisibleInTranscriptOnly`)                                                                                                                                                                                              | summary written at compaction          | "compacted" marker |
| `isVisibleInTranscriptOnly: true` (without the above)                                                                                                                                                                                                    | UI-only note                           | skipped            |
| any `tool_result` content block (also `toolUseResult` field)                                                                                                                                                                                             | tool output                            | skipped            |
| text starting with `<system-reminder>`, `<task-notification>`, `<local-command-caveat>`, `<local-command-stdout>`/`-stderr`, `<bash-stdout>`/`-stderr`, `<user-memory-input>`, IDE context (`<ide_opened_file>`, `<ide_selection>`, `<ide_diagnostics>`) | injected                               | that block skipped |
| `[Request interrupted by user…]`                                                                                                                                                                                                                         | the user pressed Esc                   | "interrupted"      |
| `<bash-input>cmd</bash-input>`                                                                                                                                                                                                                           | `!` shell command                      | command `! cmd`    |
| text starting with `<command-name>` or `<command-message>` (+ `<command-args>`)                                                                                                                                                                          | slash command                          | command `/x args`  |
| anything else (string, or `text` blocks; `image` blocks counted)                                                                                                                                                                                         | **a prompt**                           | prompt             |

`message.content` is either a string or an array of blocks. Each text block is judged on its own:
injected blocks are dropped and the rest form the prompt (IDE extensions put context blocks next to
what the user typed). A prompt that merely starts with an unknown tag (`<div> is broken`) or mentions
`<command-name>` mid-text is still a prompt.
Subagent files hold the subagent's own "prompts" (written by the parent agent), marked
`isSidechain: true`; session prompt counts use the main file only.

Assistant content blocks are `text`, `thinking` (often an empty string: the text is not stored),
and `tool_use` (`name`, `input`). Lines are repeated per block (see §4); the reader dedups by
`uuid`. Transcripts can be deleted by Claude Code (`cleanupPeriodDays`), while the usage index
keeps their numbers, so session commands must handle a missing file.

## 10. Startup context: `attachment` records before the first response

Before the first assistant response, a main transcript holds `attachment` records describing what
Claude Code put into context. `core/startup.ts` reads them (names and sizes only). Observed shapes:

| `attachment.type`         | fields used                                                                                    | source of each item                                                                                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `skill_listing`           | `content` ("- name: description" or bare "- name", optional " (alias)"), `names`, `skillCount` | `plugin:skill` → plugin; else your own (folder in `skills/` or `commands/`) or bundled                                                                             |
| `deferred_tools_delta`    | `addedNames`, `addedLines`, `surfacedDefinitions`                                              | `mcp__<server>__…`; `mcp__plugin_<plugin>_<server>__…`; `mcp__claude_ai_<Name>__…` (connector); else built-in                                                      |
| `mcp_instructions_delta`  | `addedNames`, `addedBlocks`                                                                    | server name; `claude.ai X` is a connector                                                                                                                          |
| `agent_listing_delta`     | `addedTypes`, `addedLines`, `builtInTypes`                                                     | `plugin:agent` → plugin; built-in list; else yours                                                                                                                 |
| `hook_additional_context` | `content` (string array), `hookName`                                                           | not linked to its hook (ids differ): see below                                                                                                                     |
| `hook_success`            | `hookEvent`, `command`                                                                         | plugin hooks are logged unexpanded (`${CLAUDE_PLUGIN_ROOT}/…`): match against the plugin's `hooks/hooks.json` (install path from `plugins/installed_plugins.json`) |
| `instructions`            | `files[]` (`path`, `type`: User/Project/AutoMem…, `content`)                                   | CLAUDE.md and memory files                                                                                                                                         |

MCP tools are deferred by default: only their names load at startup, while server instructions load
in full. The first response's `input + cache_read + cache_creation` tokens is the exact startup
total; what the attachments don't explain is Claude Code itself (system prompt, built-in tools).
Item sizes are measured in characters (≈ 4 per token).
