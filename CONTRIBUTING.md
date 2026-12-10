# Contributing to cctab

Thanks for helping. Bug reports, price updates, fixes, and new ideas are all welcome.

## Quick ways to help

- **Prices changed?** Edit [pricing.json](pricing.json) (USD per million tokens) and open a PR.
  This is the most useful small contribution: cctab is only as accurate as its prices.
- **Found a wrong number?** Open an issue with what cctab showed and what you expected
  (for example from `/cost` in Claude Code). `cctab prices` often explains the difference.
- **Claude Code changed its log format?** Open an issue with the cctab version, your Claude Code
  version (`claude --version`), and the error. Never paste a real transcript: describe the
  record's shape or write a made-up line with the same fields.
- **Have an idea?** Open an issue first, so we can agree on the shape before you write code.

## Set up

You need Node.js 22.13 or newer and [pnpm](https://pnpm.io).

```sh
git clone https://github.com/Ahmed-Elshaarawy/cctab.git
cd cctab
pnpm install
pnpm check                      # lint + typecheck + tests: run before every commit
pnpm build                      # builds dist/
node dist/cli.js usage --claude-dir tests/fixtures/claude   # try it on test data
```

| Command         | What it does                                             |
| --------------- | -------------------------------------------------------- |
| `pnpm check`    | Lint, typecheck, and all tests                           |
| `pnpm test`     | Tests only (`pnpm test:watch` to rerun on save)          |
| `pnpm format`   | Fix formatting (Biome: tabs, double quotes)              |
| `pnpm build`    | Build `dist/cli.js`, `dist/statusline.js`, and `dist/ui` |
| `pnpm bench`    | Statusline speed benchmark                               |
| `pnpm fixtures` | Regenerate the test fixtures                             |

To try your build against an invented Claude Code folder (safe for screenshots):

```sh
node scripts/demo-claude.mjs
CLAUDE_CONFIG_DIR=.demo/claude CCTAB_CACHE_DIR=.demo/cache CCTAB_CONFIG_DIR=.demo/config \
  node dist/cli.js sessions
```

## How the code is organized

```
src/
  core/        everything that knows Claude Code's log format (parser, index, pricing, doctor, runs)
  commands/    one file per CLI command
  statusline/  the statusline entry: tiny and fast, no commander or zod
  ui/          `cctab ui`: a node:http server and a plain TypeScript page
  utils/       formatting, colors, paths, dates
tests/         vitest; fixtures are synthetic
docs/          log-format.md (read it before touching core/), GIF recordings
```

[docs/log-format.md](docs/log-format.md) describes Claude Code's transcripts and what cctab
reads from them. If you change how a record is read, update that file in the same PR.

## Rules that keep cctab trustworthy

These aren't style preferences. A PR that breaks one can't be merged.

1. **Privacy.** No telemetry and no network calls. Never log or store what the user typed,
   except in the opt-in search index. Never index thinking, tool calls, or tool output.
2. **Synthetic test data only.** Never commit real transcripts, prompts, code, paths, or names.
   Fixtures come from `tests/fixtures/generate.mjs`; screenshots and GIFs from
   `scripts/demo-claude.mjs`.
3. **Never guess a price.** An unknown model shows its tokens with cost "unknown".
4. **The statusline never throws.** On any error it prints a minimal line and exits 0. Its own
   code stays under 30 ms (`pnpm bench`).
5. **Ask before writing user files.** Anything that changes `~/.claude/settings.json` shows the
   change, asks, keeps a backup, and can be undone. Never write `~/.claude.json`.
6. **`cctab run` never breaks a worktree in the middle of work.** Cleanup only removes worktrees
   cctab created, and only when nothing runs in them and nothing would be lost.
7. **Be tolerant of Claude Code's logs.** Schemas are loose: read the fields you need and ignore
   the rest. Stream files line by line; never load a whole transcript into memory.

## Making a change

1. Fork the repo and create a branch from `main`.
2. Make the change with a test. A bug fix comes with a test that fails without the fix.
3. Run `pnpm format` and `pnpm check`.
4. Commit with a [conventional commit](https://www.conventionalcommits.org) message:
   `fix(usage): …`, `feat(sessions): …`, `docs: …`, `test: …`.
5. Open a pull request that says what changed and why. CI runs on Linux, macOS, and Windows with
   Node 22 and the latest Node.

Tests must never touch your real Claude Code data or cctab's cache: `vitest.config.ts` points
cctab at throwaway folders, and `cctab run` tests use a fake `claude` (`tests/fixtures/fake-claude.mjs`).

## Reporting a security problem

If you find a way for cctab to leak data, write outside the files it documents, or let a
website reach `cctab ui`, please don't open a public issue. Use GitHub's
[private vulnerability reporting](https://github.com/Ahmed-Elshaarawy/cctab/security/advisories/new)
instead.

## License

By contributing, you agree that your contribution is licensed under the [MIT License](LICENSE).
