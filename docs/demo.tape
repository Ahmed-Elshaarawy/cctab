# Demo GIF for the README. Install vhs (https://github.com/charmbracelet/vhs), then from the repo root:
#   pnpm build && vhs docs/demo.tape
# Only synthetic fixtures are shown: CLAUDE_CONFIG_DIR points at tests/fixtures/claude, and the
# cache and config live in .demo/ (git-ignored), so your real usage can never appear.

Output docs/demo.gif

Set Shell "bash"
Set FontSize 18
Set Width 1200
Set Height 640
Set Theme "Catppuccin Mocha"
Set TypingSpeed 40ms

Env CLAUDE_CONFIG_DIR "tests/fixtures/claude"
Env CCTAB_CACHE_DIR ".demo/cache"
Env CCTAB_CONFIG_DIR ".demo/config"

Hide
# The shell needs a moment to start: typing earlier loses the first line.
Sleep 2s
Type `export CLAUDE_CONFIG_DIR=tests/fixtures/claude CCTAB_CACHE_DIR=.demo/cache CCTAB_CONFIG_DIR=.demo/config`
Enter
Sleep 300ms
Type `rm -rf .demo; cctab() { node dist/cli.js "$@"; }`
Enter
Sleep 300ms
Type "clear"
Enter
Sleep 500ms
Show

Type "cctab statusline preview"
Sleep 300ms
Enter
Sleep 4s

Type "clear"
Enter
Type "cctab usage"
Sleep 300ms
Enter
Sleep 3s

Type "cctab usage --by model"
Sleep 300ms
Enter
Sleep 4s
