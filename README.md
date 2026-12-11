# cctab

**Know exactly what Claude Code costs you — live in your statusline.**

![cctab demo](docs/demo.gif)
<!-- Recorded with vhs: docs/*.tape (invented demo data only) -->

```sh
npm install -g cctab && cctab statusline install
```

On Windows PowerShell 5.1 (the default before PowerShell 7), `&&` is a syntax error. Use `;` instead:

```powershell
npm install -g cctab; cctab statusline install
```

That's it. Your Claude Code statusline now shows the model, context used, this session's cost,
and today's cost across every session:

```
Opus 5.5 · ctx 42% · $1.84 session · $23.47 today · 5h 31% · main
```

Requires Node.js 22.13 or newer (`sessions search` needs a Node.js build whose SQLite has full-text search; recent 22.x and 24.x do). It shows you the change to `settings.json` and asks before writing.
Just want a report? `npx cctab usage` works without installing.

## Contents

- [Live cost in your statusline](#live-cost-in-your-statusline)
- [Usage reports](#usage-reports)
- [Find, reopen, and export any session](#find-reopen-and-export-any-session)
- [What every session costs before you type](#what-every-session-costs-before-you-type)
- [A dashboard in your browser](#a-dashboard-in-your-browser)
- [Let Claude work on a task while you do something else](#let-claude-work-on-a-task-while-you-do-something-else)
- [All commands](#all-commands)
- [Config](#config) · [How accurate is it?](#how-accurate-is-it) · [Privacy](#privacy) · [Contributing](#contributing)

The examples below use invented demo data.

## Live cost in your statusline

```sh
cctab statusline install      # shows the change to settings.json and asks first
cctab statusline preview      # every theme with sample data
cctab statusline uninstall    # restores your previous statusline
```

```
minimal     Opus 5.5 · ctx 42% · $1.84 session · $23.47 today · 5h 31% · 7d 12% · main
powerline   Opus 5.5 | ctx 42% | session $1.84 | today $23.47 | 5h 31% | 7d 12% | main
emoji       🤖 Opus 5.5  🧠 42%  💸 $1.84 session  📅 $23.47 today  ⏳ 31%  📆 12%  🌿 main
```

Pick a theme and segments in the [config](#config). Set `dailyBudget` to turn today's cost
yellow at 80% and red above it.

## Usage reports

```sh
cctab usage                                         # today, 7 days, 30 days, all time
cctab usage --by day                                # also --by project, --by model, --by session
cctab usage --since 2026-11-01 --project api --json # filter and export
```

```
$ cctab usage
Period         Cost  Input  Output  Cache write  Cache read  Tokens
───────────────────────────────────────────────────────────────────
Today         $0.31     32    3.5K        43.9K         94K    141K
Last 7 days   $1.22    208   23.8K         232K        658K    914K
Last 30 days  $2.35    392   44.3K         457K       1.22M   1.72M
All time      $2.35    392   44.3K         457K       1.22M   1.72M

$ cctab usage --by model
Model               Cost  Input  Output  Cache write  Cache read  Tokens
────────────────────────────────────────────────────────────────────────
claude-opus-5-5    $1.29    140   15.5K         179K        422K    616K
claude-sonnet-5-5  $1.06    252   28.8K         278K        798K   1.11M
```

`cctab prices` checks [pricing.json](pricing.json) against Claude Code's own cost figures for
every model you used.

## Find, reopen, and export any session

```sh
cctab sessions                              # recent sessions with title, project, prompts, cost
cctab sessions show last                    # one session: when, where, cost per model
cctab sessions search webhook               # find sessions by what you or Claude said
cctab sessions resume 5d08a1b9              # reopen it in Claude Code, in the folder it ran in
cctab sessions export 5d08a1b9 -o notes.md  # save the conversation as Markdown or JSON
```

```
$ cctab sessions
Session                            Project   Last active       Prompts   Cost  ID
───────────────────────────────────────────────────────────────────────────────────────
Document the payments endpoints    shop-api  2026-12-10 13:02        1  $0.31  a2f97e03
Review the search page PR          shop-web  2026-12-09 14:03        1  $0.21  18b4dc57
Add retries to the webhook sender  shop-api  2026-12-06 12:03        1  $0.36  5d08a1b9

$ cctab sessions search webhook
Add retries to the webhook sender · shop-api · 2026-12-06 12:03 · 5d08a1b9
  Claude Webhooks now retry three times with exponential backoff.
  You    Webhooks to slow partners time out. Add retries with backoff.
```

Wherever a command takes a `<session>`, you can give `last`, the full id, its first few
characters (`5d08`), or part of the title (`"webhook"`). If several sessions match, cctab lists
them. `search` builds a local search index on first use (see [Privacy](#privacy)).

![cctab sessions demo](docs/sessions.gif)

## What every session costs before you type

Claude Code loads skill and agent descriptions, MCP tool names and server instructions, hook
output, and your CLAUDE.md files into every session before your first prompt. `cctab doctor`
measures each of them, groups them by plugin, MCP server, or claude.ai connector, and puts them
next to how often you used each one in the last 30 days (`--days`).

```sh
cctab doctor           # the report and suggestions
cctab doctor --fix     # switch off unused plugins and skills (shows each change, asks first)
cctab doctor --undo    # put back exactly what --fix changed
```

```
$ cctab doctor
Every session starts with 38.4k tokens before your first prompt:
    4.6k  plugins, MCP servers, skills, agents, hooks, CLAUDE.md (below, ≈)
   33.8k  Claude Code itself (system prompt and built-in tool definitions)

Source                  Kind         ≈Tokens  Loads                   Used (30 d)
─────────────────────────────────────────────────────────────────────────────────
design-kit              plugin           966  7 skills · 1 agent                0
browser                 MCP server       771  7 tools · instructions            0
code-review             plugin           346  3 skills · 1 agent                7

Suggestions (up to ≈2.3k tokens less in every session)
  1. Disable plugin design-kit: ≈966 tokens, unused in 30 days.
  2. Disable MCP server browser: ≈771 tokens, unused in 30 days.
```

`--fix` changes only two documented settings in `~/.claude/settings.json`: `enabledPlugins` and
`skillOverrides`. It keeps a backup, and `--undo` restores what it changed. MCP servers and
claude.ai connectors are switched off in Claude Code with `/mcp`; doctor tells you which.

![cctab doctor demo](docs/doctor.gif)

## A dashboard in your browser

```sh
cctab ui                          # opens costs, sessions, and doctor in your browser
cctab ui --port 4848 --no-open    # fixed port, print the link only
```

![cctab ui](docs/ui.png)

It shows the same numbers as the commands. It runs only on this computer (127.0.0.1) and only
shows data: its buttons copy commands such as `cctab sessions resume` for you to run. The link
it prints holds a random key that changes every run. Stop it with Ctrl+C.

## Let Claude work on a task while you do something else

```sh
cctab run "fix the flaky login test" --budget 2              # one unattended run, capped at $2
cctab run "speed up the search query" -n 3 --budget 6        # three runs side by side
cctab run "update the changelog" --model haiku --max-turns 5
cctab run --list                                             # runs cctab started
cctab run --clean                                            # remove finished worktrees safely
```

```
$ cctab run "Fix the bug in calc.py so add returns the sum." --budget 0.25
cctab run 72b26b: 1 unattended Claude Code run of
  Fix the bug in calc.py so add returns the sum.
  from main @ 36aff389, each in a new worktree next to the repo (~/code/demo.cctab/)
  They may edit files in their own worktree; anything else that needs approval is denied.
  Budget $0.25 in all ($0.25 per run; Claude Code may overshoot a little).
Start? [y/N] y
  #1  done          $0.01  11 s      cctab/72b26b-1

Done. Total $0.01 (Claude Code's own estimate)

  #1 done: 1 file changed, 1 insertion(+), 1 deletion(-)
     cd "~/code/demo.cctab/72b26b-1"  ·  claude --resume 3e9c41d2-7b05-4f8a-9c16-2d84e07a5b13
```

![cctab run demo](docs/run.gif)

Each run works in a new git worktree on a new branch (`cctab/<run>-<n>`), so your own checkout
is never touched. Runs may edit files in their worktree; anything else that would need your
approval is denied rather than left waiting. `--budget` is split across the runs and passed to
Claude Code as its spending cap. Ctrl+C lets each run finish its current step; press it again to
stop them at once.

`--clean` removes a worktree and its branch only when nothing is running in it, nothing is
uncommitted (gitignored files included), and nothing on the branch is missing from your branch.
It lists what it keeps and why, and never touches a worktree cctab didn't create.

## All commands

| Command                                     | What it does                                                        |
| ------------------------------------------- | ------------------------------------------------------------------- |
| `cctab statusline install` / `uninstall`    | Add live cost to Claude Code's statusline, or remove it             |
| `cctab statusline preview`                  | Every theme (minimal, powerline, emoji, mono) with sample data      |
| `cctab usage`                               | Cost for today, 7 days, 30 days, and all time                       |
| `cctab usage --by day`                      | Breakdown by day, project, model, or session; `--json` to export    |
| `cctab prices`                              | Check pricing.json against Claude Code's own cost figures           |
| `cctab sessions`                            | Your recent sessions with title, project, prompts, and cost         |
| `cctab sessions show` / `resume` / `export` | Details of one session, reopen it, or save it as Markdown or JSON   |
| `cctab sessions search <words>`             | Find sessions by what you or Claude said                            |
| `cctab doctor`                              | What fills your context before you type, and what you never use     |
| `cctab doctor --fix` / `--undo`             | Switch off unused plugins and skills, or put them back              |
| `cctab ui`                                  | Costs, sessions, and doctor in your browser (local, read-only)      |
| `cctab run "task"`                          | Unattended Claude Code runs, each in its own worktree, live cost    |
| `cctab run --list` / `--clean`              | Runs cctab started; remove finished worktrees that hold nothing new |
| `cctab config`                              | Show the config file and its values                                 |

Every command has `--help` with examples.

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
  keeps a list of its runs (task, folders, branches, cost) in cctab's config folder (`runs/`).
- `cctab doctor` reads only names and sizes from a transcript's start, plus names of the tools,
  skills, and agents you used. It reads your settings, and writes `settings.json` only with `--fix`
  after you confirm.

## Contributing

Contributions are welcome, and price updates to [pricing.json](pricing.json) are the easiest
place to start. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, the project layout, and the
rules that keep cctab private and accurate. How Claude Code's logs work is documented in
[docs/log-format.md](docs/log-format.md).

If cctab saves you money or time, a ⭐ on GitHub helps other Claude Code users find it.

### Contributors

- [@Ahmed-Elshaarawy](https://github.com/Ahmed-Elshaarawy): creator and maintainer
- [Claude](https://claude.com/claude-code) (Anthropic): co-author of every commit, through Claude Code

## License

MIT. Built with [Claude Code](https://claude.com/claude-code).
