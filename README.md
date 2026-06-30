# pi-nvim-approve

Pi extension that intercepts `write`/`edit` tool calls, opens nvim in the same
terminal for diff review, and supports **approve / reject / comment-and-rethink**.

Uses [codediff.nvim](https://github.com/esmuellert/codediff.nvim) for
VSCode-style inline diff on narrow terminals and side-by-side on wide ones —
auto-switching on resize.

## Requirements

- [pi](https://pi.dev) coding agent
- [neovim](https://neovim.io) (nvim) on `$PATH`
- [codediff.nvim](https://github.com/esmuellert/codediff.nvim) (recommended)

  ```lua
  -- lazy.nvim
  { "esmuellert/codediff.nvim", cmd = "CodeDiff" }
  ```

  If codediff.nvim is not installed, falls back to plain `nvim -d`.

## Install

```bash
pi install npm:pi-nvim-approve
```

Or from git:

```bash
pi install git:github.com:<user>/pi-nvim-approve
```

## Usage

When `autoApprove` is **off** (default), every `write` or `edit` from the
agent pauses and opens nvim with a diff of the proposed changes. You can:

- **Approve** — edit the proposed file in the right pane, then `Space+a` or `ga`
- **Reject** — `Space+q` or `gq` (agent aborts the turn)
- **Rethink** — write feedback in the comments split, then `Space+a`
  (agent receives your comments and retries)

When `autoApprove` is **on**, edits go straight to disk without review.

## Commands

| Command | What it does |
|---------|-------------|
| `/nvim-approve` | Open settings TUI (toggle auto-approve, change editor) |
| `/nvim-approve on` | Enable auto-approve (skip review) |
| `/nvim-approve off` | Disable auto-approve (review every edit) |

## Keymaps (inside nvim review)

| Key | Action |
|-----|--------|
| `Space+a` / `ga` | Approve (save proposed, quit nvim) |
| `Space+q` / `gq` | Cancel / reject (quit nvim, abort agent turn) |
| `:w` / `:x` in proposed pane | Auto-approve (save + quit) |
| `]c` / `[c` | Next / previous change (codediff.nvim) |
| `t` | Toggle inline ↔ side-by-side layout (codediff.nvim) |
| `Ctrl-w j` / `Ctrl-w k` | Move between diff and comments split |

## Diff layouts

- **Terminal < 140 cols** — inline diff (single buffer, deleted lines as ghost text)
- **Terminal ≥ 140 cols** — side-by-side (two panes, original readonly, proposed editable)
- **Comments split** — always shown below the diff for rethink feedback

Layout switches automatically on `VimResized` (codediff.nvim).

## Configuration

Settings stored in `~/.pi/agent/nvim-approve.json`:

```json
{
  "autoApprove": false,
  "editor": "nvim"
}
```

- `autoApprove` — skip review when `true`
- `editor` — command string for the editor (defaults to `$VISUAL` or `$EDITOR` or `"nvim"`)

## How it works

1. Agent calls `write` / `edit` → extension intercepts via `pi.on("tool_call")`
2. Computes proposed content in-memory (applies edits to original)
3. Writes temp files: `original-<name>`, `proposed-<name>`, `comments.md`
4. Suspends Pi TUI (`tui.stop()`), spawns nvim with `stdio: "inherit"`
5. Nvim takes over the terminal. Codediff.nvim renders the diff.
6. On exit, reads result JSON and interprets: approve / reject / comment
7. Restores Pi TUI (`tui.start()`), cleans temp dir
8. Replaces tool input with accepted content, blocks with error, or aborts

## Development

```bash
npm install
npm test                   # unit tests (vitest)
PI_NVIM_APPROVE_MOCK=1 npm run test:e2e  # e2e tests with mock nvim
npm run typecheck          # tsc --noEmit
```

## License

MIT
