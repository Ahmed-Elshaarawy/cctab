# Demo GIF for the README. Install vhs (https://github.com/charmbracelet/vhs), then:
#   vhs docs/demo.tape
# Uses the synthetic fixtures, so no real data is recorded.

Output docs/demo.gif

Set Shell "bash"
Set FontSize 18
Set Width 1200
Set Height 640
Set Theme "Catppuccin Mocha"
Set TypingSpeed 40ms

Hide
Type "export CCTAB_CACHE_DIR=$(mktemp -d) CCTAB_CONFIG_DIR=$(mktemp -d)"
Enter
Type "alias cctab='node dist/cli.js'"
Enter
Type "clear"
Enter
Show

Type "cctab statusline preview"
Sleep 300ms
Enter
Sleep 4s

Type "clear"
Enter
Type "cctab usage --claude-dir tests/fixtures/claude"
Sleep 300ms
Enter
Sleep 3s

Type "cctab usage --by model --claude-dir tests/fixtures/claude"
Sleep 300ms
Enter
Sleep 4s
