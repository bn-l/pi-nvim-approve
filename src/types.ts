/** Supported actions after nvim review. */
export type ReviewAction = "approve" | "reject" | "comment";

/** Edit descriptor from Pi's edit tool. */
export interface Edit {
  oldText: string;
  newText: string;
}

/** Extension configuration stored on disk. */
export interface Config {
  autoApprove: boolean;
  editor: string;
}

/** Result written by the nvim Lua runtime on VimLeavePre. */
export interface ReviewResult {
  token: string;
  action: ReviewAction;
  commentText: string;
}
