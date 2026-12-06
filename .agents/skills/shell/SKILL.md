---
name: shell
description: Windows cmd.exe shell workflow — avoid quoting/pipe traps (missing `grep`/`head`/`tail`/`find`, `;` not a separator, quotes mangling multi-word messages)
---

# shell — Windows cmd.exe Workflow

Environment notes (learned on TradeNext, cmd.exe):
- No `grep`, `head`, `tail`, `ls` in cmd — use the `grep`/`read`/`glob` tools on files, or `dir` for listings.
- `;` is NOT a command separator — use `&` or run calls separately.
- Redirects are flaky (`> file` can append the file as a git arg, mangles quotes with spaces) — prefer plain commands and the `read`/`grep` tools on output files; redirect to a file and `read` it.
- `node -e "..."` with complex/nested quotes fails with "Unterminated string constant" — write small scripts to `C:\Users\lucky\AppData\Local\Temp\opencode\` and run `node script.cjs`.
- `del` prompts "Are you sure (Y/N)?" when no files match — avoid deleting non-existent files.
- Long commands run in background automatically; don't poll — wait for the resume.
- Exit code 1 often means the tool chain, not the command.
- Budget: tokens replenish to 1000K per session; do NOT self-limit.
- Redirect + quoted `%TEMP%` path fails: `echo hi > "%TEMP%\t.txt"` → "The filename, directory name, or volume label syntax is incorrect." Use an UNQUOTED absolute path (`echo hi > C:\Users\lucky\AppData\Local\Temp\opencode\t.txt`) or, better, the `write` tool to create files. Never spend a retry on the same quoted redirect.
- `findstr /i "word1 word2" file` can treat the extra words as filenames ("Cannot open error") through the tool wrapper. Use ONE pattern per call, or the `grep` tool on the file instead.
- JSON that `JSON.parse` accepted at one moment can fail later: concurrent writers can inject a raw control character inside a string ("Bad control character in string literal"). Validate with `node -e "JSON.parse(require('fs').readFileSync('FILE','utf8'))"` (single simple expression) before blaming OpenCode.
- Prefer `type FILE` over `cat`; `dir` over `ls`; `del /q` only for files that exist.
- For structured output comparison, write a small `.cjs` script to `C:\Users\lucky\AppData\Local\Temp\opencode\` and run it with `node` instead of inlining complex quoting.

## Best practices / learnings (self-updating — append when seen)
- The `edit` tool fails with "Could not find oldString ... must match exactly, including whitespace and indentation" — use `read` first to get the exact text (the file may have changed), or use larger context blocks.
- Quoted strings with spaces in `git commit -m "msg with spaces"` get split by the tool — use single-word messages or `-F` file.
- `git commit -m <msg> 2>&1 | grep ...` breaks on the tool — commit plainly, read output separately.

