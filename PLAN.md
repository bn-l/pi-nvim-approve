# PLAN: pi-nvim-approve

A Pi extension that intercepts `write`/`edit` tool calls, opens nvim in the
same terminal for review, and supports approve / reject / comment-and-rethink.

Diff rendering is delegated to **[codediff.nvim](https://github.com/esmuellert/codediff.nvim)**
(1,428 ★) — a Neovim plugin that ports VSCode's diff engine to C via LuaJIT FFI.
It provides **inline diff** on narrow terminals and **side-by-side** on wide
terminals, switching automatically on `VimResized`.

---

## 1. Architecture

```
┌─────────────────────────────────────────────────┐
│  Pi session                                      │
│                                                   │
│  Agent calls write(path, content) or              │
│             edit(path, edits)                     │
│       │                                           │
│       ▼                                           │
│  pi.on("tool_call", handler)   ← extension hooks  │
│       │                                           │
│       ├─ compute proposed content in-memory       │
│       ├─ write temp files:                        │
│       │    /tmp/pi-approve-<uuid>/                │
│       │    ├── original-<name>                    │
│       │    ├── proposed-<name>                    │
│       │    ├── comments.md    (empty, writable)   │
│       │    └── review.vim     (vimscript setup)   │
│       │                                           │
│       ├─ tui.stop()                               │
│       ├─ spawnSync("nvim",                        │
│       │     ["-u", "review.vim",                  │
│       │      original, proposed],                 │
│       │     { stdio: "inherit" })                 │
│       ├─ tui.start()                              │
│       │                                           │
│       ▼                                           │
│  Interpret result:                                │
│  ┌──────────────────────────────────────────┐     │
│  │ nvim exit 0 + proposed changed           │     │
│  │   → APPROVE: replace tool input with     │     │
│  │     edited proposed, let tool proceed    │     │
│  │                                           │     │
│  │ nvim exit 0 + proposed unchanged         │     │
│  │ + comments non-empty                      │     │
│  │   → RETHINK: return isError to agent     │     │
│  │     with comments as feedback text       │     │
│  │     (agent retries with feedback)        │     │
│  │                                           │     │
│  │ nvim exit 0 + proposed unchanged         │     │
│  │ + comments empty                          │     │
│  │   → REJECT: return isError, file not     │     │
│  │     modified                             │     │
│  │                                           │     │
│  │ nvim exit non-zero (:cq!)                 │     │
│  │   → REJECT: agent aborts turn            │     │
│  └──────────────────────────────────────────┘     │
│       │                                           │
│       └─ cleanup temp dir                         │
└─────────────────────────────────────────────────┘
```

### 1.1 Diff layouts

codediff.nvim auto-selects layout based on `&columns`.

**Inline diff** (terminal < 140 cols) — single-buffer view. Deleted lines
rendered as virtual-line ghosts with red background above where they were
removed. Added lines in green. Character-level changes within lines get
deeper green/red highlighting. Treesitter syntax colors preserved on ghosts.

```
┌─────────────────────────────────────────────────────────────┐
│  1  import { readFile } from "node:fs";                     │
│                                      ░░░░░░░░░░░░░░░░░░░░░ │ ← ghost: deleted
│  2  import { writeFile } from "node:fs/promises";           │ ← green bg: added
│  3                                                          │
│  4  export function load() {        ░░░░░░░░░░░░░░░░░░░░░░░ │
│  5    const raw = readFile(         ░░░░const raw = await░░░ │ ← char-level
│  6      CONFIG_PATH,                ░░░░░░CONFIG_PATH,░░░░░░ │   green/red
│  7      "utf8"                      ░░░░░░░"utf8"░░░░░░░░░░░ │
│  8    );                            ░░░░);░░░░░░░░░░░░░░░░░░ │
│  9    return JSON.parse(raw)        ░░░░return JSON.parse(░░ │
│ 10  }                               ░░░}░░░░░░░░░░░░░░░░░░░░ │
│                                                              │
│  ga approve    gq cancel                                     │
├──────────────────────────────────────────────────────────────┤
│ COMMENTS (markdown)                                          │
│                                                              │
│  Use async/await here                                        │
│                                                              │
│  ga approve    gq cancel                                     │
└──────────────────────────────────────────────────────────────┘
```

**Side-by-side diff** (terminal ≥ 140 cols) — two-pane view. Original left
(readonly), proposed right (editable). Char-level highlights within each pane.

```
┌──────────────────────────────┬──────────────────────────────┐
│ ORIGINAL (readonly)          │ PROPOSED (editable)          │
│                              │                              │
│  1  import { readFile } from │  1  import { readFile } from  │
│  2                           │  2  import { writeFile } from │ ← green bg
│  3  export function load() { │  3                            │
│  4    const raw = readFile(  │  4  export async function loa │ ← char green
│  5      CONFIG_PATH,         │  5    const raw = await readF │
│  6      "utf8"               │  6      CONFIG_PATH,          │
│  7    );                     │  7      "utf8"                │
│  8    return JSON.parse(raw) │  8    );                      │
│  9  }                        │  9    return JSON.parse(raw)  │
│                              │ 10  }                         │
│                              │                               │
│  ga approve  gq cancel       │  ga approve  gq cancel        │
│                              │                               │
├──────────────────────────────┴───────────────────────────────┤
│ COMMENTS (markdown)                                          │
│  ga approve    gq cancel                                     │
└──────────────────────────────────────────────────────────────┘
```

### 1.2 How codediff.nvim is invoked

We do NOT call `nvim -d` directly. Instead, the vimscript/runtime file
we source invokes codediff.nvim's Lua API:

```lua
-- Open original vs proposed as a codediff tab
require("codediff").open(vim.fn.expand("%:p"), proposed_path, {
  layout = "auto",          -- inline when <140 cols, side-by-side otherwise
  original_readonly = true,
  modified_readonly = false,
})

-- Add comments split below
vim.cmd("below split " .. comments_path)
vim.cmd("set ft=markdown")
```

The layout auto-switches on `VimResized` — codediff.nvim handles this
internally. No plugin code needed.

### 1.3 Keymaps

| Key | Scope | Action |
|-----|-------|--------|
| `Space+a` / `ga` | All panes | Approve: write proposed buffer to disk, write marker file, quit |
| `Space+q` / `gq` | All panes | Cancel: quit without marker file (`:cq!` → exit code 1) |
| `:w` in proposed | Proposed pane | Auto-saves proposed, writes marker, quits (same as approve) |
| `Ctrl-w j` / `Ctrl-w k` | All | Move between diff area and comments split |
| codediff defaults | Diff panes | `]c` / `[c` next/prev change, `t` toggle layout, `dp`/`do` diff put/obtain |

### 1.4 Vimscript / Lua runtime (review.vim → review.lua)

Replaces phcurado's monolithic vimscript string with a Lua file passed via
`-u`. Responsibilities:

1. Load codediff.nvim (must be installed in user's nvim config)
2. Open `original` vs `proposed` via `require("codediff").open()`
3. Create comments split below (`below split comments.md`)
4. Set up `Space+a` / `Space+q` keymaps via `vim.keymap.set`
5. On `VimLeavePre`, write result JSON to a temp file so the extension
   can distinguish approve / reject / comment without fragile filesystem checks

Result JSON written to `<tmpdir>/result.json`:

```json
{
  "token": "<session token>",
  "action": "approve" | "reject" | "comment",
  "commentText": "feedback if any"
}
```

---

## 2. File structure

```
pi-nvim-approve/
├── PLAN.md              ← this file
├── README.md
├── LICENSE              (MIT)
├── package.json
├── tsconfig.json
├── vitest.config.ts
│
├── src/
│   ├── index.ts         ← extension entry point
│   ├── types.ts         ← shared types
│   ├── config.ts        ← load/save config (~/.pi/agent/nvim-approve.json)
│   ├── nvim.ts          ← spawnSync wrapper, lua runtime generation,
│   │                       result parsing, tmux handling
│   ├── tools.ts         ← write/edit interception, proposed-content
│   │                       computation, applyEdits()
│   ├── settings.ts      ← /nvim-approve command TUI (settings page)
│   └── e2e.test.ts      ← end-to-end tests
```

---

## 3. Dependencies

### npm (package.json)

```json
{
  "peerDependencies": {
    "@earendil-works/pi-coding-agent": ">=0.74.0"
  },
  "devDependencies": {
    "@earendil-works/pi-coding-agent": "^0.80.0",
    "@types/node": "^22.0.0",
    "typescript": "^5.6.0",
    "vitest": "^3.0.0"
  }
}
```

No npm runtime dependencies beyond the Pi SDK (peer). Diff rendering is
handled by nvim, not Node.

### Neovim (user must install)

- **[codediff.nvim](https://github.com/esmuellert/codediff.nvim)** — 1,428 ★.
  VSCode's diff engine ported to C, LuaJIT FFI bindings. Provides inline +
  side-by-side layouts with two-tier (line + char) highlighting. Auto-switches
  on `VimResized`. Ships pre-built binaries (no compiler needed).

  ```lua
  -- lazy.nvim
  { "esmuellert/codediff.nvim", cmd = "CodeDiff" }
  ```

The extension detects missing codediff.nvim at startup and notifies the user
with install instructions. Falls back to plain `nvim -d` if absent (functional
but no inline mode or char-level highlights).

---

## 4. Configuration

Stored in `~/.pi/agent/nvim-approve.json`:

```json
{
  "autoApprove": false,
  "editor": "nvim"
}
```

- `autoApprove`: when `true`, skips review entirely (write/edit proceed normally).
  Toggleable via `/nvim-approve` settings command.
- `editor`: command string for the editor. Defaults to `$VISUAL` or `$EDITOR` or `"nvim"`.

---

## 5. Slash commands

| Command | What it does |
|---------|-------------|
| `/nvim-approve` | Opens settings TUI (auto-approve toggle, editor path) |
| `/nvim-approve on` | Set autoApprove = true |
| `/nvim-approve off` | Set autoApprove = false |

---

## 6. Testing strategy

### 6.1 Unit tests (vitest)

Test pure functions in isolation — no Pi SDK, no nvim, no filesystem (or
mock the filesystem via tmpdir).

| Module | What to test |
|--------|-------------|
| `tools.ts` | `applyEdits()` — correct replacement, unique-match enforcement, overlap detection, edge cases (empty edits, BOM, CRLF, fuzzy quotes). `computeProposed()` — produces correct proposed content for write vs edit tools. `compactReplacement()` — correct diff compaction after user edits. |
| `config.ts` | `loadConfig()` — returns defaults when file missing, parses valid JSON, handles legacy field names. |
| `nvim.ts` | `parseEditor()` — splits command strings correctly (quoted args). `tempName()` — produces valid temp filenames with extensions. `buildLuaRuntime()` — generates syntactically valid Lua that calls `require("codediff").open()`, sets up keymaps, writes result JSON on quit. `parseResult()` — JSON parsing of result file, token validation, action discrimination. |

### 6.2 E2E tests (vitest, spawn Pi in --print mode)

These are the critical tests — they exercise the full extension loop: tool
interception → nvim mock → result interpretation → agent outcome.

**Strategy:** Replace `nvim` with a mock shell script during tests. The mock
script reads environment variables to determine what behavior to simulate
(approve, reject, comment) and writes the expected result file.

#### Test harness

```
e2e.test.ts
  │
  ├─ beforeAll: create mock nvim script in temp dir
  │     mock-nvim reads PI_NVIM_APPROVE_MOCK_MODE env var:
  │       "approve"         → write result.json with action: "approve"
  │       "approve-edited"  → modify proposed file (append "// edited"),
  │                           write result.json with action: "approve"
  │       "reject"          → exit 1, no result.json
  │       "comment"         → write "Use async/await" to comments.md,
  │                           write result.json with action: "comment"
  │
  ├─ beforeAll: prepend mock dir to PATH
  │
  └─ each test: spawn pi with extension loaded, send prompt, assert outcome
```

#### E2E test cases

| Test | Mock mode | Expected outcome |
|------|-----------|-----------------|
| **Approve unchanged** | `approve` | Tool result shows file written with original proposed content, no error |
| **Approve edited** | `approve-edited` | Tool result shows file written with `"// edited"` appended |
| **Reject (cq!)** | `reject` | Agent aborts (exit code 1 from nvim → ctx.abort()) |
| **Comment / rethink** | `comment` | Tool result isError=true, content includes "Use async/await", agent retries |
| **Auto-approve on** | set autoApprove=true | Tool proceeds without spawning nvim |
| **Non-interactive mode** | set PI_NVIM_APPROVE_MOCK_MODE + no TTY | Falls back to auto-approve (or editor prompt if available) |
| **New file (write, no original)** | `approve` | Diff shows empty original, proposed shows new content, approve writes file |

#### Running e2e tests

```bash
# Requires pi installed globally. Tests spawn pi --mode print with the
# extension loaded. Mock nvim avoids TTY requirement.
PI_NVIM_APPROVE_MOCK=1 npx vitest run src/e2e.test.ts
```

The e2e tests are **not** run by default (`vitest run` only runs unit tests).
They require a real Pi SDK and are opt-in via `PI_NVIM_APPROVE_MOCK=1`.

### 6.3 Manual smoke tests

Since terminal takeover with real nvim and codediff.nvim can't be automated in CI:

| Scenario | Steps |
|----------|-------|
| Write new file | `/nvim-approve off` → prompt agent to create a file → nvim opens with codediff inline/side-by-side → modify proposed → Space+a → file created with edits |
| Edit existing file | Prompt agent to refactor a function → nvim opens → Space+q → agent aborts |
| Comment / rethink | Prompt agent to edit → nvim opens → write "needs error handling" in comments split → Space+a → agent sees feedback and retries |
| Inline vs side-by-side | Resize terminal below 140 cols mid-review → layout switches to inline automatically |
| Multi-file edits | Agent edits 3 files → nvim opens sequentially for each |
| codediff.nvim missing | Remove codediff.nvim from nvim config → extension notifies and falls back to plain `nvim -d` |

---

## 7. Build & publish

```bash
npm run typecheck          # tsc --noEmit
npm test                   # vitest run (unit tests only)
PI_NVIM_APPROVE_MOCK=1 npm run test:e2e  # vitest run src/e2e.test.ts (opt-in)

# Publish
npm publish --access public   # to npm as pi-nvim-approve
```

`package.json` `pi.extensions` field points to `./src/index.ts`, so a local
install (`pi install /path/to/pi-nvim-approve`) or git install
(`pi install git:github.com:<user>/pi-nvim-approve`) both work.

---

## 8. Edge cases & error handling

| Edge case | Handling |
|-----------|----------|
| nvim not installed | `spawnSync` throws ENOENT → caught, notify user, fall back to auto-approve |
| codediff.nvim not installed | Lua `require("codediff")` fails → VimLeave autocmd catches error, falls back to `vim.diff` (plain `nvim -d` with `diffthis`) |
| nvim crashes (signal) | `result.signal` is set → treat as reject, abort agent |
| File deleted between tool call and review | `readText()` returns "" → treat as new file (empty original) |
| Very large files (>1MB) | Skip review, auto-approve with a notification: "file too large for diff review" |
| Concurrent tool calls (write + edit in same turn) | Natural serialization: each tool_call event fires sequentially. `pi.on("tool_call")` handler is async and blocks the next tool call until resolved. |
| Pi not in interactive mode (--print, --mode json, --mode rpc) | `ctx.hasUI` is false → skip review, auto-approve (or use ctx.ui.editor() for webview-based review if available) |
| User kills nvim with SIGKILL | `result.signal === "SIGKILL"` → clean up temp dir, reject |
| Temp dir cleanup fails | `finally` block catches errors silently (nothing we can do) |
| Config file corrupted | `loadConfig()` catches JSON parse errors, returns defaults |
| Terminal resize mid-review | codediff.nvim handles `VimResized` internally — auto-switches inline ↔ side-by-side |

---

## 9. References

- **codediff.nvim** — 1,428 ★. VSCode's diff engine in C + LuaJIT FFI. Inline + side-by-side
  layouts with two-tier highlighting. Auto-switches on terminal resize.
  `https://github.com/esmuellert/codediff.nvim`
- **unified.nvim** — Lighter-weight alternative showing inline unified diffs
  directly in-buffer with gutter signs. `https://github.com/axkirillov/unified.nvim`
- **phcurado/nvim-approve.ts** — full prior art (487 lines): tool_call interception,
  nvim diff with vimscript, marker-file-based approval, tmux support.
  `https://github.com/phcurado/dotfiles/blob/main/.pi/agent/extensions/nvim-approve.ts`
- **joelazar/pi-nvim** — cleanest `tui.stop() → spawnSync → tui.start()` pattern:
  `/nvim` command, agent-review export handoff.
  `https://github.com/joelazar/pi-nvim`
- **dmorn/pi-file-review** — file tracking + `$EDITOR` review + diff injection:
  `ctrl+x` picker, `spawnSync` with `stdio: "inherit"`.
  `https://github.com/dmorn/pi-file-review`
- **kreeger/pi-edit-split** — only Pi extension with a full vitest test suite
  (unit tests for patch parsing, line pairing, preview rendering).
  `https://github.com/kreeger/pi-edit-split`
- **Serhioromano/pi-vscode-sr** — file-based review bridge pattern (Pi extension
  + VS Code companion), tool override with `pi.registerTool()`.
  `https://github.com/Serhioromano/pi-vscode`
