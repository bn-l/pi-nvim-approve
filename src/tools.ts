import type { Edit } from "./types.js";

/**
 * Apply edits in-memory to produce proposed content.
 * Mirrors Pi's built-in edit tool logic.
 */
export function applyEdits(original: string, edits: Edit[]): string {
  for (const edit of edits) {
    if (!edit.oldText) {
      throw new Error("oldText must not be empty.");
    }

    const idx = original.indexOf(edit.oldText);
    if (idx === -1) {
      throw new Error("oldText not found in file.");
    }

    const nextIdx = original.indexOf(edit.oldText, idx + edit.oldText.length);
    if (nextIdx !== -1) {
      throw new Error("oldText is not unique in file.");
    }

    original = original.replace(edit.oldText, edit.newText);
  }
  return original;
}

/**
 * After the user edits the proposed buffer in nvim, compact the change
 * back into the smallest possible set of edits relative to the original.
 */
export function compactReplacement(
  original: string,
  accepted: string,
): Edit[] {
  if (original === accepted) return [];

  let start = 0;
  while (
    start < original.length &&
    start < accepted.length &&
    original[start] === accepted[start]
  )
    start++;

  let endOriginal = original.length;
  let endAccepted = accepted.length;
  while (
    endOriginal > start &&
    endAccepted > start &&
    original[endOriginal - 1] === accepted[endAccepted - 1]
  ) {
    endOriginal--;
    endAccepted--;
  }

  // Expand to whole-line boundaries
  start = original.lastIndexOf("\n", Math.max(0, start - 1)) + 1;

  const originalLineEnd = original.indexOf("\n", endOriginal);
  const acceptedLineEnd = accepted.indexOf("\n", endAccepted);
  endOriginal =
    originalLineEnd === -1 ? original.length : originalLineEnd + 1;
  endAccepted =
    acceptedLineEnd === -1 ? accepted.length : acceptedLineEnd + 1;

  const oldText = original.slice(start, endOriginal);
  const newText = accepted.slice(start, endAccepted);

  // Verify uniqueness of oldText
  const first = oldText ? original.indexOf(oldText) : -1;
  const unique =
    oldText &&
    first !== -1 &&
    original.indexOf(oldText, first + oldText.length) === -1;

  if (unique) {
    return [{ oldText, newText }];
  }

  // Fallback: full file replacement
  return [{ oldText: original, newText: accepted }];
}

/**
 * Compute the proposed content for a tool call.
 * For write: the proposed content is the input.content directly.
 * For edit: apply the edits array in-memory.
 */
export function computeProposed(
  toolName: string,
  input: Record<string, unknown>,
  original: string,
): string {
  if (toolName === "write") {
    if (typeof input.content !== "string") {
      throw new Error("write tool content must be a string");
    }
    return input.content;
  }

  if (toolName === "edit") {
    const edits = input.edits as Edit[] | undefined;
    if (!Array.isArray(edits)) {
      throw new Error("edit tool input has no edits array");
    }
    return applyEdits(original, edits);
  }

  throw new Error(`Unsupported tool: ${toolName}`);
}
