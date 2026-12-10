# cctab

Open-source CLI for Claude Code users: "Know exactly what Claude Code costs you — live in your statusline."
Published to npm as `cctab` (the names `claudekit` and `ccmeter` were taken). Run with `npx cctab`.

## Positioning

The hero feature is the **statusline**. Everything else (usage reports, and later sessions, doctor, ui, run)
is secondary. v0.1 must feel instant: one install command, value in under 30 seconds.

Roadmap: v0.1 `usage` + `statusline` · v0.2 `sessions` · v0.3 `doctor` · v0.4 `ui` · v1.0 `run`.
v0.1–v1.0 are built; 1.0.0 is the first npm release. Keep `core/` reusable by later commands.

## Commands

```sh
pnpm install
pnpm check        # lint + typecheck + test (run before every commit)
pnpm build        # tsup → dist/cli.js, dist/statusline.js
pnpm test         # vitest (TZ=UTC, NO_COLOR=1 are pinned in vitest.config.ts)
pnpm format       # biome autofix
pnpm bench        # statusline speed benchmark
pnpm fixtures     # regenerate tests/fixtures/claude from tests/fixtures/generate.mjs
node dist/cli.js usage --claude-dir tests/fixtures/claude   # try against fixtures
```

## Architecture

```
src/
  core/        ALL knowledge of Claude Code's log format lives here (one-place fix when it changes)
  commands/    one file per CLI command (usage, statusline, config, prices, sessions-*, doctor*, ui, run*)
  statusline/  tiny fast entry: no commander, no zod; reads stdin + SQLite cache only
  ui/          `cctab ui`: server.ts (node:http) + client/ (plain TS page, built by tsup into dist/ui)
  utils/       formatting, colors, paths, dates
  cli.ts       commander wiring
pricing.json   model prices (USD / 1M tokens), contributor-editable
docs/log-format.md   source of truth for the log format, read it before touching core/
```

Key facts (details in `docs/log-format.md`):

- Logs: `<claudeDir>/projects/<encoded-dir>/<sessionId>.jsonl` plus `<sessionId>/subagents/agent-*.jsonl`.
  Subagent files belong to the parent session and **must** be counted.
- Only `type: "assistant"` records carry `message.usage`. Ignore unknown record types silently.
- **Dedup** by `message.id + requestId`: Claude Code writes one line per content block with
  repeated usage. A naive sum overstates cost by about 2.2×.
- Never decode the encoded project dir name (it's lossy and truncated). Use the record's `cwd`.
- Transcripts miss Claude Code's background calls (1–5% of cost). `core/reconcile.ts` adds them
  as `background = 1` event rows from cost-state totals (per session, process, model). Background
  rows have no tokens and aren't responses; rebuild them whenever transcript costs change.
- The statusline's "today" = indexed today + the current session's stdin cost not yet indexed.
- `cctab prices` checks pricing.json against cost-state; run it after editing prices.
- Sessions (v0.2): `core/transcript.ts` alone decides what the user typed vs. tool output and
  injected text (log-format §9). The usage index stores prompt _metadata_ only (`prompts` table, no text).
  Conversation text goes only into the opt-in `search*.sqlite` (`core/search.ts`, FTS5), built by
  `sessions search`, pruned when Claude Code deletes transcripts, removed by `--clear`.
  Never index thinking, tool calls, or tool output.
- Doctor (v0.3): `core/startup.ts` reads session-start `attachment` records (log-format §10) into
  items with a source; `core/usage-of.ts` counts tool/skill/agent use; `core/doctor.ts` groups and
  suggests. `--fix` may only write documented settings.json keys (`enabledPlugins`, `skillOverrides`),
  with confirm, backup, atomic write, and an undo journal. Never write `~/.claude.json`.
- UI (v0.4): the API is the commands' own `--json` output; GET only, read-only (buttons copy
  commands). Security: bind 127.0.0.1, Host header check, per-run token header on /api, strict CSP
  (no inline script or style attributes: set `el.style`). The client sets text only via text nodes,
  never innerHTML. Screenshots and GIFs use `scripts/demo-claude.mjs` data, never real logs.
- Run (v1.0): `commands/run.ts` spawns `claude -p --output-format stream-json` (no shell; task is
  one argv entry) with `--permission-mode acceptEdits --permission-prompts none`;
  `core/stream.ts` reads live cost per message id. **Rule: nothing may break a worktree in the
  middle of work.** `core/runs.ts`: new worktree + branch per run (`<repo>.cctab/<id>-<n>`,
  `cctab/<id>-<n>`), never reused, `git worktree lock`ed while live; `--clean` removes only
  cctab-recorded worktrees that aren't running, dirty, or ahead of the base, never `--force`,
  branches only via `git branch -d`. Refuses a home folder kept in git. Tests use
  `tests/fixtures/fake-claude.mjs` (`CCTAB_CLAUDE_BIN`) and `GIT_CEILING_DIRECTORIES`.

Statusline flow (`src/statusline/`): `run.ts` reads stdin → `data.ts` gathers (today's cost is one
SQL SUM on the read-only index; git branch read from `.git/HEAD`, never spawn git) → `themes.ts`
renders. It never indexes in-process: `refresh.ts` spawns a detached, lock-throttled
`cctab index [--file]` when the transcript changed or the last full scan is > 5 min old.
`settings.ts` edits only the `statusLine` key of settings.json (backup, diff, confirm, atomic write);
the previous statusLine and the installed command are kept in cctab's config for uninstall.
Use `CCTAB_CACHE_DIR` / `CCTAB_CONFIG_DIR` to isolate tests and manual runs; `CCTAB_TIMING=1`
prints statusline timing to stderr.

## Conventions

- TypeScript strict, ESM only, Node >= 22.13 (`node:sqlite` unflagged). Biome defaults (tabs, double quotes).
- zod schemas are **loose** (`z.looseObject`/passthrough): pick needed fields, never fail on extras.
- Never load a whole JSONL into memory. Stream lines and track byte offsets for incremental indexing.
- Unknown model ⇒ tokens shown, cost `null` ("unknown"). Never guess a price.
- The statusline must never throw: on any error print a minimal fallback line and exit 0.
  Speed target: our own code under 30 ms; the benchmark reports total wall time per OS
  (Node startup alone is about 150 ms on Windows).
- `node:sqlite` prints an ExperimentalWarning. Suppress it via `utils/sqlite.ts`; never import `node:sqlite` directly.
- No telemetry, no network calls, never log user prompt content.
- Small steps; each commit is a conventional commit with the `Co-Authored-By: Claude` trailer.
- Fixtures are synthetic. Never copy real prompts, code, or paths into `tests/fixtures`.
