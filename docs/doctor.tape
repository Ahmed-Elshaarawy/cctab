# Doctor GIF for the README:  pnpm build && vhs docs/doctor.tape
# Only invented data: scripts/demo-claude.mjs builds a fake Claude folder in .demo/ (git-ignored);
# --fix writes only to .demo/claude/settings.json.

Output docs/doctor.gif

Set Shell "bash"
Set FontSize 15
Set Width 1200
Set Height 760
Set Theme "Catppuccin Mocha"
Set TypingSpeed 40ms

Env CLAUDE_CONFIG_DIR ".demo/claude"
Env CCTAB_CACHE_DIR ".demo/cache"
Env CCTAB_CONFIG_DIR ".demo/config"

Hide
# The shell needs a moment to start: typing earlier loses the first line.
Sleep 3s
# The demo folder is part of the function itself: if this line were lost, cctab wouldn't exist
# and nothing could read your real ~/.claude.
Type `cctab() { CLAUDE_CONFIG_DIR=.demo/claude CCTAB_CACHE_DIR=.demo/cache CCTAB_CONFIG_DIR=.demo/config node dist/cli.js "$@"; }`
Enter
Sleep 500ms
Type `rm -rf .demo && node scripts/demo-claude.mjs >/dev/null && cctab index >/dev/null 2>&1; clear`
Enter
Sleep 3s
Show

Type "cctab doctor"
Sleep 300ms
Enter
Sleep 7s

Type "clear"
Enter
Type "cctab doctor --fix"
Sleep 300ms
Enter
Sleep 3s
Type "y"
Sleep 300ms
Enter
Sleep 1500ms
Type "y"
Sleep 300ms
Enter
Sleep 4s
