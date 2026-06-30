import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { basename, extname } from "node:path";
import type { Config, ReviewResult } from "./types.js";

/**
 * Split a command string like 'nvim -u NONE' or 'EDITOR=vim nvim' into [cmd, ...args].
 * Filters out env-var assignments (KEY=value prefixes).
 */
export function parseEditor(command: string): string[] {
  const parts =
    command
      .match(/(?:[^\s"'=]+(?:=[^\s"']+)?|"[^"]*"|'[^']*')+/g)
      ?.map((part) => part.replace(/^['"]|['"]$/g, "")) ?? [];
  // Filter out env-var assignments (contain = but aren't quoted)
  return parts.filter((p) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(p));
}

/** Produce a safe temp filename with extension from the display path. */
export function tempName(prefix: string, displayPath: string): string {
  const base = basename(displayPath) || "file";
  const ext = extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  return `${prefix}-${stem}${ext || ".txt"}`;
}

/** Escape a string for safe inclusion in a Lua string literal. */
function luaString(value: string): string {
  return `'${value
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")
    .replaceAll("\0", "")}'`;
}

/**
 * Build the Lua runtime file that nvim will source.
 * Delegates diff rendering to codediff.nvim. Falls back to vim.diff if not installed.
 * On VimLeavePre, writes a result JSON to the temp directory.
 */
export function buildLuaRuntime(opts: {
  originalFile: string;
  proposedFile: string;
  commentsFile: string;
  resultFile: string;
  token: string;
  displayPath: string;
}): string {
  return `-- pi-nvim-approve runtime — sourced by nvim on startup

local original_file = ${luaString(opts.originalFile)}
local proposed_file = ${luaString(opts.proposedFile)}
local comments_file = ${luaString(opts.commentsFile)}
local result_file = ${luaString(opts.resultFile)}
local token = ${luaString(opts.token)}
local display_path = ${luaString(opts.displayPath)}

-- Suppress startup noise
vim.opt.shortmess:append("I")

-- Try codediff.nvim first, fall back to built-in vim.diff
local ok, codediff = pcall(require, "codediff")
if ok then
  codediff.open(original_file, proposed_file, {
    layout = "auto",
    original_readonly = true,
    modified_readonly = false,
  })
else
  -- Fallback: plain diff mode
  vim.cmd("edit " .. vim.fn.fnameescape(original_file))
  vim.cmd("diffthis")
  vim.cmd("setlocal readonly nomodifiable")
  vim.cmd("vsplit " .. vim.fn.fnameescape(proposed_file))
  vim.cmd("diffthis")
  vim.cmd("setlocal noreadonly modifiable")
end

-- Comments split below
vim.cmd("below split " .. vim.fn.fnameescape(comments_file))
vim.cmd("set ft=markdown")

-- Write result JSON on quit
local function write_result(action, comment_text)
  comment_text = comment_text or ""
  local f = io.open(result_file, "w")
  if f then
    f:write(vim.fn.json_encode({
      token = token,
      action = action,
      commentText = comment_text,
    }))
    f:close()
  end
end

-- Approve: save proposed buffer, mark approved, quit
local function approve()
  local proposed_buf = vim.fn.bufnr(proposed_file)
  if proposed_buf > 0 then
    vim.api.nvim_set_option_value("readonly", false, { buf = proposed_buf })
    vim.api.nvim_set_option_value("modifiable", true, { buf = proposed_buf })
    vim.api.nvim_buf_call(proposed_buf, function()
      vim.cmd("silent noautocmd write!")
    end)
  end
  write_result("approve", "")
  vim.cmd("qa!")
end

-- Cancel: no marker, quit with error
local function cancel()
  vim.cmd("cquit!")
end

-- Read comments from the comments buffer
local function read_comments()
  local buf = vim.fn.bufnr(comments_file)
  if buf <= 0 then return "" end
  local lines = vim.api.nvim_buf_get_lines(buf, 0, -1, false)
  return table.concat(lines, "\\n"):match("^%s*(.-)%s*$") or ""
end

-- Approve with rethink: save proposed, include comments for agent feedback
local function approve_with_comments()
  local proposed_buf = vim.fn.bufnr(proposed_file)
  if proposed_buf > 0 then
    vim.api.nvim_set_option_value("readonly", false, { buf = proposed_buf })
    vim.api.nvim_set_option_value("modifiable", true, { buf = proposed_buf })
    vim.api.nvim_buf_call(proposed_buf, function()
      vim.cmd("silent noautocmd write!")
    end)
  end
  write_result("comment", read_comments())
  vim.cmd("qa!")
end

-- Check if proposed buffer was modified by user
local function proposed_was_modified()
  local buf = vim.fn.bufnr(proposed_file)
  if buf <= 0 then return false end
  return vim.api.nvim_get_option_value("modified", { buf = buf })
end

-- Keymaps (set in all buffers)
local function setup_keymaps()
  local opts = { noremap = true, silent = true }
  vim.keymap.set("n", "<Space>a", approve, opts)
  vim.keymap.set("n", "ga", approve, opts)
  vim.keymap.set("n", "<Space>q", cancel, opts)
  vim.keymap.set("n", "gq", cancel, opts)
  -- Auto-approve on :w / :x in proposed buffer
  vim.api.nvim_create_autocmd("BufWritePost", {
    pattern = vim.fn.fnameescape(proposed_file),
    callback = function()
      write_result("approve", "")
      vim.cmd("qa!")
    end,
  })
end

-- On leaving, if user didn't explicitly approve or cancel with keymaps,
-- interpret based on state
vim.api.nvim_create_autocmd("VimLeavePre", {
  callback = function()
    -- If result file already exists, user used keymap — nothing to do
    if vim.fn.filereadable(result_file) == 1 then return end
    -- Did user modify the proposed buffer? Save it first so changes aren't lost.
    if proposed_was_modified() then
      local proposed_buf = vim.fn.bufnr(proposed_file)
      if proposed_buf > 0 then
        vim.api.nvim_set_option_value("readonly", false, { buf = proposed_buf })
        vim.api.nvim_set_option_value("modifiable", true, { buf = proposed_buf })
        vim.api.nvim_buf_call(proposed_buf, function()
          vim.cmd("silent noautocmd write!")
        end)
      end
      write_result("approve", "")
    else
      local comments = read_comments()
      if #comments > 0 then
        write_result("comment", comments)
      else
        -- Neither modified proposed nor wrote comments = reject (cquit so
        -- we exit non-zero, letting the extension distinguish from approve)
        -- Result file is still written so extension gets the intent
        write_result("reject", "")
      end
    end
  end,
})

-- Statusline hints
vim.opt.laststatus = 2
vim.cmd([[
  function! s:ApproveStatus()
    return "%#DiffAdd#" .. " ga/Sp+a approve " .. "%#Normal#" .. " gq/Sp+q cancel"
  endfunction
  augroup PiNvimApproveStatus
    autocmd!
    autocmd WinEnter,BufEnter * let &l:statusline = '%f %= ' . s:ApproveStatus()
  augroup END
]])

setup_keymaps()
`;
}

/**
 * Parse the result JSON written by nvim's Lua runtime.
 * Returns null if the file is missing, malformed, or token mismatch.
 */
export function parseResult(
  resultFile: string,
  token: string,
): ReviewResult | null {
  if (!existsSync(resultFile)) return null;
  try {
    const raw = readFileSync(resultFile, "utf8");
    if (!raw.trim()) {
      console.error("[nvim-approve] Empty result file");
      return null;
    }
    const parsed = JSON.parse(raw) as ReviewResult;
    if (parsed.token !== token) {
      console.error("[nvim-approve] Token mismatch in result file");
      return null;
    }
    if (!["approve", "reject", "comment"].includes(parsed.action)) {
      console.error(`[nvim-approve] Unknown action: ${parsed.action}`);
      return null;
    }
    return parsed;
  } catch (err) {
    console.error("[nvim-approve] Failed to parse result file:", err);
    return null;
  }
}

/**
 * Spawn nvim with terminal takeover (stdio: inherit).
 * Returns the ReviewResult, or null if canceled/errored.
 */
export function reviewInNvim(
  config: Config,
  cwd: string,
  originalContent: string,
  proposedContent: string,
  displayPath: string,
): { result: ReviewResult | null; proposedModified: boolean; acceptedContent: string } {
  const dir = mkdtempSync(join(tmpdir(), "pi-approve-"));
  const token = randomUUID();

  const originalFile = join(dir, tempName("original", displayPath));
  const proposedFile = join(dir, tempName("proposed", displayPath));
  const commentsFile = join(dir, "comments.md");
  const resultFile = join(dir, "result.json");

  // Snapshot proposed content before nvim touches it
  writeFileSync(originalFile, originalContent, "utf8");
  writeFileSync(proposedFile, proposedContent, "utf8");
  writeFileSync(commentsFile, "", "utf8");

  const luaRuntime = buildLuaRuntime({
    originalFile,
    proposedFile,
    commentsFile,
    resultFile,
    token,
    displayPath,
  });

  // Write the Lua runtime as a vimscript wrapper that sources it
  const runtimePath = join(dir, "init.lua");
  writeFileSync(runtimePath, luaRuntime, "utf8");

  try {
    const [cmd, ...args] = parseEditor(config.editor);
    if (!cmd) {
      console.error(`[nvim-approve] Invalid editor command: "${config.editor}"`);
      throw new Error(
        `Invalid editor command "${config.editor}". ` +
        `Set a valid editor in /nvim-approve settings.`
      );
    }
    const spawnArgs: string[] = [...args, "-u", runtimePath, originalFile];

    // Handle tmux if running inside tmux
    if (process.env.TMUX && process.env.TMUX_PANE && cmd !== "tmux") {
      try {
        spawnSync("tmux", ["resize-pane", "-Z", "-t", process.env.TMUX_PANE], {
          stdio: "ignore",
        });
      } catch { /* ignore */ }
    }

    const result = spawnSync(cmd, spawnArgs, {
      stdio: "inherit",
      cwd,
      env: { ...process.env, PI_NVIM_APPROVE_TOKEN: token },
    });

    // Restore tmux zoom if needed
    if (process.env.TMUX && process.env.TMUX_PANE && cmd !== "tmux") {
      try {
        spawnSync("tmux", ["resize-pane", "-Z", "-t", process.env.TMUX_PANE], {
          stdio: "ignore",
        });
      } catch { /* ignore */ }
    }

    // Non-zero exit without result file = explicit cancel (cq!)
    // OR spawn failure (ENOENT, crash, etc.)
    if (result.status !== 0 && !existsSync(resultFile)) {
      if (result.error) {
        const msg = `[nvim-approve] Editor spawn failed (${cmd}): ${result.error.message}`;
        console.error(msg);
        throw new Error(
          `Failed to launch editor (${cmd}): ${result.error.message}. ` +
          `Install nvim or set editor in /nvim-approve settings.`
        );
      }
      console.error(`[nvim-approve] Editor exited ${result.status} with no result file`);
      return { result: null, proposedModified: false, acceptedContent: proposedContent };
    }

    const parsed = parseResult(resultFile, token);

  // Check if proposed file was actually modified by user, and capture accepted content
    let proposedModified = false;
    let acceptedContent = proposedContent;
    if (parsed?.action === "approve" || parsed?.action === "comment") {
      try {
        const onDisk = readFileSync(proposedFile, "utf8");
        proposedModified = onDisk !== proposedContent;
        acceptedContent = onDisk;
      } catch { /* ignore */ }
    }

    return { result: parsed, proposedModified, acceptedContent };
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      console.error(`[nvim-approve] Failed to clean up temp dir: ${dir}`);
    }
  }
}
