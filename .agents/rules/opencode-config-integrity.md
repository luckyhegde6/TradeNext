# OpenCode Config Integrity

> **Lesson (2026-12-05)**: a single raw control character inside a JSON string in
> `.opencode/opencode.json` silently dropped the ENTIRE project config: agents
> (`doc-writer`, `gh-helper`, ...) became `Unknown agent`, and project MCP servers
> (`sequential-thinking`, `memory`, `filesystem`, `netlify`, ...) disappeared from the
> tool catalog, while the global config still worked. JSON is all-or-nothing.

## Symptoms

- `subagent` fails with `Unknown agent: <name>` although `.agents/agents/<name>.md` and
  an `agent.<name>` entry exist.
- `opencode mcp list` shows only global MCPs (project MCPs missing).
- MCP tool namespaces appear/disappear between turns.
- `opencode debug config` lists `.opencode` as a directory but not the project document.

## Root cause pattern

Concurrent writers (many subagents/streams) editing the same JSON, or a prompt string
pasted with a literal newline/CR (`\n` written as an actual line break inside `"..."`).
`JSON.parse` accepts duplicate keys (last wins) and rejects raw control chars, but only
if you re-check AFTER the last write.

## Rules

1. **One writer at a time** for `.opencode/opencode.json` (no shared-file parallel).
2. After EVERY edit, validate:
   `node -e "JSON.parse(require('fs').readFileSync('.opencode/opencode.json','utf8'))"`
   (single simple expression; complex quoting breaks in cmd).
3. Never paste raw multi-line text into a JSON string; use the `edit` tool with `\n`
   escapes, or generate the JSON from a script.
4. Check for duplicate top-level keys (a later duplicate silently overrides agents/MCPs).
5. Verify OpenCode actually loaded it:
   - `opencode debug config` → project document present
   - `opencode mcp list` → project MCPs listed
   - `opencode debug agents` → project agents listed
   - `opencode reload` after a fix
6. Keep a backup before repair and never hand-edit generated lock/config files blindly.

## Optimized workaround

`C:\Users\lucky\AppData\Local\Temp\opencode\fix-json-ctrl.js <file> [--apply]`

- Scans string literals, escapes raw control chars (`\n`, `\r`, `\t`, `\uXXXX`),
  dry-run by default, writes a `.bak-ctrl` backup on `--apply`, and re-parses the result.
- Then `opencode reload` and re-check `mcp list` / `debug agents`.

## Shell trap (same class of wasted retries)

- `echo hi > "%TEMP%\t.txt"` → "The filename, directory name, or volume label syntax is
  incorrect." Use an UNQUOTED absolute path
  (`echo hi > C:\Users\lucky\AppData\Local\Temp\opencode\t.txt`) or the `write` tool.
- `findstr /i "a b c" file` can treat words as filenames; use one pattern per call or the
  `grep` tool.
- For structured comparisons, write a small `.cjs` script to the temp dir and run
  `node script.cjs` instead of inlining complex quoting.

## Related

- `.agents/skills/shell/SKILL.md`
- `.agents/orchestration-loop.md` (shared-file serialization)
- `.agents/master-todo.md`
