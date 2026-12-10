# cctab

**Know exactly what Claude Code costs you — live in your statusline.**

![cctab demo](docs/demo.gif)
<!-- Recorded with vhs: docs/demo.tape, docs/sessions.tape, docs/doctor.tape (synthetic data only) -->

```sh
npm install -g cctab && cctab statusline install
```

That's it. Your Claude Code statusline now shows the model, context used, this session's cost,
and today's cost across every session:

```
Opus 5.5 · ctx 42% · $1.84 session · $23.47 today · 5h 31% · main
```

Requires Node.js 22.13 or newer. It shows you the change to `settings.json` and asks before writing.
Just want a report? `npx cctab usage` works without installing.

## And when you want more…

| Command                                               | What it does                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------- |
| `cctab usage`                                         | Cost for today, 7 days, 30 days, and all time                       |
| `cctab usage --by day`                                | Daily breakdown (also `--by project`, `--by model`, `--by session`) |
| `cctab usage --since 2026-11-01 --project api --json` | Filter and export                                                   |
| `cctab statusline preview`                            | Every theme (minimal, powerline, emoji, mono) with sample data      |
| `cctab statusline uninstall`                          | Remove it and restore your previous statusline                      |
| `cctab prices`                                        | Check pricing.json against Claude Code's own cost figures           |
| `cctab config`                                        | Show the config file and its values                                 |
| `cctab sessions`                                      | Your recent sessions with title, project, prompts, and cost         |
| `cctab sessions show last`                            | One session: when, where, cost per model, first prompt              |
| `cctab sessions search flaky login`                   | Find sessions by what you or Claude said                            |
| `cctab sessions resume <id>`                          | Reopen a session in Claude Code, in the folder it ran in            |
| `cctab sessions export <id> -o session.md`            | Save a conversation as Markdown or JSON                             |
| `cctab doctor`                                        | What fills your context before you type, and what you never use     |
| `cctab doctor --fix`                                  | Switch off unused plugins and skills (asks first; `--undo` reverts) |
| `cctab ui`                                            | Costs, sessions, and doctor in your browser (local, read-only)      |
| `cctab run "task" -n 3 --budget 6`                    | Unattended Claude Code runs, each in its own worktree, live cost    |

Every command has `--help` with examples.

Wherever a command takes a `<session>`, you can give `last`, the full id, its first few
characters (`1a2b`), or part of the title (`"login bug"`). If several sessions match, cctab lists them.

### Find, reopen, and export any session

`cctab sessions` lists your conversations with their title, project, prompt count, and cost.
`show` gives one session's details, `resume` reopens it in Claude Code in the folder it ran in,
and `export` saves it as Markdown or JSON. `search` finds sessions by what you or Claude said;
it builds a local search index on first use (see [Privacy](#privacy)).

![cctab sessions demo](docs/sessions.gif)

### A dashboard in your browser

`cctab ui` opens a local dashboard: cost per day, model, and project; your sessions with search
and the full conversation; and the doctor report. It shows the same numbers as the commands.

![cctab ui](docs/ui.png)

It runs only on this computer (127.0.0.1) and only shows data: its buttons copy commands such as
`cctab sessions resume` or `cctab doctor --fix` for you to run. The link it prints holds a random
key that changes every run, so other websites can't read your data through it. Stop it with Ctrl+C.

### Let Claude work on a task while you do something else

`cctab run "fix the flaky login test" --budget 2` starts Claude Code without you watching, in a
new git worktree next to your repo (`<repo>.cctab/`) on a new branch, so your own checkout is
never touched. `-n 3` starts three runs of the same task side by side to compare approaches.
A live table shows each run's status, what it is doing, and its cost; at the end you get what each
run changed and the command to continue it in Claude Code.

Runs may edit files in their own worktree. Anything else that would need your approval is denied
rather than left waiting. `--budget` is split across the runs and passed to Claude Code as its
spending cap. Ctrl+C lets each run finish its current step; press it again to stop them at once.

`cctab run --clean` removes finished worktrees and their branches, but only when nothing is
running in them, nothing is uncommitted, and nothing on the branch is missing from your branch.
It lists what it keeps and why, and never touches a worktree cctab didn't create.

### What does every session cost before you type?

Claude Code loads skill and agent descriptions, MCP tool names and server instructions, hook
output, and your CLAUDE.md files into every session before your first prompt. `cctab doctor`
measures each of them in your latest session, groups them by plugin, MCP server, or claude.ai
connector, and puts them next to how often you used each one in the last 30 days (`--days`).

`--fix` changes only two documented settings in `~/.claude/settings.json`: `enabledPlugins`
(switch off a plugin) and `skillOverrides` (hide your own unused skills). It shows each change,
asks, keeps a backup, and `cctab doctor --undo` restores exactly what it changed. MCP servers
and claude.ai connectors are switched off in Claude Code with `/mcp`; doctor tells you which.

![cctab doctor demo](docs/doctor.gif)

## Config

`~/.config/cctab/config.json` (or `$XDG_CONFIG_HOME/cctab/config.json`), created with defaults on first run:

```json
{
	"planMonthlyUSD": null,
	"statusline": {
		"theme": "minimal",
		"segments": {
			"model": true,
			"sessionCost": true,
			"todayCost": true,
			"context": true,
			"branch": true,
			"rateLimit": true,
			"weekLimit": true
		},
		"dailyBudget": null
	}
}
```

Set `dailyBudget` (USD) to turn today's cost yellow at 80% and red above it.
Set `planMonthlyUSD` to what your Claude plan costs to compare it with this month's API-equivalent value.
The `rateLimit` (5-hour) and `weekLimit` (7-day) segments appear whenever Claude Code sends them.
`--claude-dir` or `CLAUDE_CONFIG_DIR` points cctab at a non-default Claude Code folder.

## How accurate is it?

- **Session cost** comes straight from Claude Code, so it matches `/cost`.
- **Today's cost** is live: the statusline adds what the current session spent since the index
  last caught up.
- **Reports** are computed from your local transcripts at API list prices
  ([pricing.json](pricing.json)): responses de-duplicated, subagents included, cache writes and
  reads priced separately. Claude Code also makes background calls (titles, summaries) that never
  reach a transcript; cctab adds them from Claude Code's own per-session totals, so reports match
  `/cost` for every session where Claude Code saved one. `--transcripts-only` leaves them out.
- **Prices are checked on your own data:** `cctab prices` compares pricing.json with what Claude
  Code computed for every model you used, including older models and fast mode.
- Unknown models show their tokens with cost "unknown". cctab never guesses a price.
- On a subscription plan you pay a flat fee, so these are API-equivalent values. Set
  `planMonthlyUSD` and `cctab usage` shows this month's value against your plan's price.

## Privacy

cctab runs entirely on your machine. **No telemetry, no network calls, no uploads.**
It reads `~/.claude/projects` and keeps a small index in your OS cache folder. That index holds
token counts, costs, and session metadata (times, folders, titles), never what you typed.

Your conversation text is only read when you ask for it:

- `cctab sessions show` and `export` read the transcript on demand and print or write it where you say.
- `cctab sessions search` builds a separate search index (`search.sqlite` in the same cache folder)
  of your prompts and Claude's replies, never thinking, tool calls, or tool output. It is created
  by your first search, forgets transcripts Claude Code deletes, and `cctab sessions search --clear`
  removes it.
- `cctab ui` serves the same data on 127.0.0.1 only, behind a per-run key, and changes nothing.
- `cctab run` starts Claude Code itself (`claude -p`) and reads its progress and cost from it. It
  keeps a list of its runs (task, folders, branches, cost) in cctab's config folder (`runs.json`).
- `cctab doctor` reads only names and sizes from a transcript's start, plus names of the tools,
  skills, and agents you used. It reads your settings, and writes `settings.json` only with `--fix`
  after you confirm.

## Contributing

Prices change. To update one, edit [pricing.json](pricing.json) (USD per million tokens,
with `cacheWrite5m`, `cacheWrite1h`, and `cacheRead` rates and optional long-context `tiers`)
and run `pnpm check`. Cached costs are recomputed automatically when the file changes.

```sh
pnpm install
pnpm check      # lint + typecheck + tests
pnpm build
node dist/cli.js usage --claude-dir tests/fixtures/claude
pnpm bench      # statusline speed
```

How Claude Code's logs work is documented in [docs/log-format.md](docs/log-format.md).
Test fixtures are synthetic; please never commit real transcripts.

## License

MIT. Built with [Claude Code](https://claude.com/claude-code).
