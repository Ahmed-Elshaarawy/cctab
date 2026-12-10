# `cctab run` GIF for the README:  pnpm build && vhs docs/run.tape
# Only invented data and no real Claude Code: CCTAB_CLAUDE_BIN points at scripts/demo-run-claude.mjs,
# a pretend claude that spends nothing. The repo is a throwaway one in .demo/ (git-ignored).
# Recorded from a temporary drive (subst Z: .demo\root) so no real folder names show:
#   mkdir -p .demo/root && subst Z: "$(cygpath -w "$PWD/.demo/root")" && vhs docs/run.tape; subst Z: /d

Output docs/run.gif

Set Shell "bash"
Set FontSize 15
Set Width 1200
Set Height 640
Set Theme "Catppuccin Mocha"
Set TypingSpeed 40ms

Hide
Sleep 3s
# Everything cctab needs is inside the function: if a line were lost, cctab wouldn't exist,
# rather than touch real data. GIT_CEILING_DIRECTORIES keeps git inside .demo/.
Type `R=$PWD; cctab() { GIT_CEILING_DIRECTORIES=/z/code CCTAB_CONFIG_DIR=$R/.demo/config CCTAB_CACHE_DIR=$R/.demo/cache CCTAB_CLAUDE_BIN=$R/scripts/demo-run-claude.mjs node $R/dist/cli.js "$@"; }`
Enter
Sleep 500ms
Type `mkdir -p /z/code/shop-api/src && cd /z/code/shop-api && git init -q -b main && echo 'export const search = () => {};' > src/search.js && git add . && git -c user.name=demo -c user.email=demo@example.com commit -qm init && clear`
Enter
Sleep 2s
Show

Type `cctab run "speed up the product search query" -n 3 --budget 3`
Sleep 400ms
Enter
Sleep 1500ms
Type "y"
Sleep 300ms
Enter
Sleep 16s
