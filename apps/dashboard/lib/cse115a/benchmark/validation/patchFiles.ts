// What a row's patch does to each file, read from its `diff --git` blocks. Since #466 a row built from the main PR and
// its extra PRs can hold one file more than once: a later PR's diff of it is relative to the earlier one's result. So
// every file list here gives one entry per file with its final state, and applySteps cuts the patch where a file
// repeats, because one `git apply` of such a patch can leave a file an earlier block wrote and a later one deletes or
// renames away (git removes files before it writes them). A patch in which no file repeats reads as one block per file
// and applies in one step, exactly as before. Pure.

/** One `diff --git` block (or the text before the first one, with no paths). */
export type PatchBlock = {
  text: string;
  /** The path before the block (`--- a/`, `rename from`, or the header's a/ side); null for a new file. */
  oldPath: string | null;
  /** The path after the block (`+++ b/`, `rename to`, or the header's b/ side); null for a deleted file. */
  newPath: string | null;
  added: boolean;
  deleted: boolean;
  /** The block has a `+++` line naming a file: it writes that file's content. */
  written: boolean;
};

const stripPrefix = (target: string, prefix: "a/" | "b/") => (target.startsWith(prefix) ? target.slice(2) : target);
const target = (line: string) => line.slice(4).split("\t")[0]!.trim();

function parseBlock(text: string): PatchBlock {
  if (!text.startsWith("diff --git ")) {
    // Text that is not a git diff block (a bare unified diff): its `+++` targets, as filesInPatch always read them.
    const plus = text.split("\n").filter((line) => line.startsWith("+++ ")).map(target).filter((t) => t !== "/dev/null");
    return { text, oldPath: null, newPath: plus.length ? stripPrefix(plus[plus.length - 1]!, "b/") : null, added: false, deleted: false, written: plus.length > 0 };
  }
  const header = /^diff --git a\/(.+?) b\/(.+)$/m.exec(text);
  let oldPath: string | null = header?.[1] ?? null;
  let newPath: string | null = header?.[2] ?? null;
  let written = false;
  let added = false;
  let deleted = false;
  // Only the lines before the first hunk are headers; a hunk line can start with "--- " or "+++ ".
  for (const line of text.split("\n")) {
    if (line.startsWith("@@")) break;
    if (line.startsWith("new file mode ")) added = true;
    else if (line.startsWith("deleted file mode ")) deleted = true;
    else if (line.startsWith("rename from ")) oldPath = line.slice("rename from ".length).trim();
    else if (line.startsWith("rename to ")) newPath = line.slice("rename to ".length).trim();
    else if (line.startsWith("--- ")) {
      const t = target(line);
      if (t !== "/dev/null") oldPath = stripPrefix(t, "a/");
    } else if (line.startsWith("+++ ")) {
      const t = target(line);
      if (t !== "/dev/null") { newPath = stripPrefix(t, "b/"); written = true; }
    }
  }
  if (added) oldPath = null;
  if (deleted) newPath = null;
  return { text, oldPath, newPath, added, deleted, written };
}

/** The patch's blocks, in order. Their texts joined give the patch back. */
export function patchBlocks(patch: string): PatchBlock[] {
  return patch.split(/^(?=diff --git )/m).filter((text) => text.length > 0).map(parseBlock);
}

export type FileStatus = "added" | "modified" | "deleted";

/** One file's final state after the whole patch. */
export type PatchFile = {
  path: string;
  /** added: not at the base, there after; modified: at the base and after; deleted: at the base, gone after. */
  status: FileStatus;
  /** Some block wrote its content (`+++`), or it is there after under a name a rename gave it. */
  changed: boolean;
  /** Some block wrote its content (`+++`) under this path, or under the path it was renamed from. */
  written: boolean;
};

/**
 * Each file the patch touches, once, with its final state, in the order the files first appear. A file added by one
 * block and changed by a later one is added; a file added and then deleted, or renamed away, is not listed; the old
 * path of a rename is not a deletion.
 */
export function patchFiles(patch: string): PatchFile[] {
  type State = { atBase: boolean; exists: boolean; renamedAway: boolean; written: boolean; renamedInto: boolean };
  const states = new Map<string, State>();
  const state = (path: string, atBase: boolean): State => {
    let found = states.get(path);
    if (!found) states.set(path, (found = { atBase, exists: atBase, renamedAway: false, written: false, renamedInto: false }));
    return found;
  };
  for (const block of patchBlocks(patch)) {
    if (block.deleted && block.oldPath) {
      Object.assign(state(block.oldPath, true), { exists: false, renamedAway: false, written: false, renamedInto: false });
    } else if (block.added && block.newPath) {
      Object.assign(state(block.newPath, false), { exists: true, renamedAway: false, written: true, renamedInto: false });
    } else if (block.oldPath && block.newPath && block.oldPath !== block.newPath) {
      const from = state(block.oldPath, true);
      const carried = from.written;
      Object.assign(from, { exists: false, renamedAway: true, written: false, renamedInto: false });
      const to = state(block.newPath, false);
      Object.assign(to, { exists: true, renamedAway: false, written: to.written || carried || block.written, renamedInto: true });
    } else if (block.newPath) {
      const file = state(block.newPath, true);
      file.exists = true;
      file.written ||= block.written;
    }
  }
  const out: PatchFile[] = [];
  for (const [path, file] of states) {
    if (file.exists) out.push({ path, status: file.atBase ? "modified" : "added", changed: file.written || file.renamedInto, written: file.written });
    else if (file.atBase && !file.renamedAway) out.push({ path, status: "deleted", changed: false, written: false });
  }
  return out;
}

/**
 * The patch cut into steps that each apply with one `git apply`, in order: a new step starts at a block that touches a
 * path an earlier block of the current step touches. A patch in which no file repeats is one step, the patch itself.
 */
export function applySteps(patch: string): string[] {
  const steps: string[] = [];
  let current = "";
  let paths = new Set<string>();
  for (const block of patchBlocks(patch)) {
    const touched = [block.oldPath, block.newPath].filter((path): path is string => path !== null);
    if (touched.some((path) => paths.has(path))) {
      steps.push(current);
      current = "";
      paths = new Set();
    }
    current += block.text;
    for (const path of touched) paths.add(path);
  }
  if (current || steps.length === 0) steps.push(current);
  return steps;
}

/**
 * The files a patch is written to for the container or a Harbor task: `name` (like `test.diff`) for the first step,
 * then `test.2.diff`, `test.3.diff`, ... for the rest. A patch that is one step is one file named `name`, as before.
 */
export function patchStepFiles(name: string, patch: string): Array<{ name: string; text: string }> {
  const dot = name.lastIndexOf(".");
  return applySteps(patch).map((text, index) => ({
    name: index === 0 ? name : `${name.slice(0, dot)}.${index + 1}${name.slice(dot)}`,
    text,
  }));
}

/** A parsed hunk: its header numbers and body lines. */
type Hunk = { oldStart: number; oldLines: number; newStart: number; newLines: number; body: string[] };

function hunksOf(text: string): Hunk[] {
  const hunks: Hunk[] = [];
  let current: Hunk | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of text.split("\n")) {
    if (current && (oldLeft > 0 || newLeft > 0)) {
      if (line.startsWith("\\")) continue;
      current.body.push(line);
      if (line.startsWith("+")) newLeft--;
      else if (line.startsWith("-")) oldLeft--;
      else { oldLeft--; newLeft--; }
      continue;
    }
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!header) continue;
    current = {
      oldStart: Number(header[1]), oldLines: header[2] === undefined ? 1 : Number(header[2]),
      newStart: Number(header[3]), newLines: header[4] === undefined ? 1 : Number(header[4]), body: [],
    };
    oldLeft = current.oldLines;
    newLeft = current.newLines;
    hunks.push(current);
  }
  return hunks;
}

/** The post-block line numbers of the block's `+` lines. */
export function addedLines(text: string): number[] {
  const lines: number[] = [];
  for (const hunk of hunksOf(text)) {
    let next = hunk.newStart;
    for (const line of hunk.body) {
      if (line.startsWith("+")) lines.push(next++);
      else if (!line.startsWith("-")) next++;
    }
  }
  return lines;
}

/**
 * Where line `n` of the file before the block is after it, or null when the block removes it. A line no hunk touches
 * moves by what the hunks before it add and remove.
 */
export function mapLineThrough(text: string, n: number): number | null {
  let delta = 0;
  for (const hunk of hunksOf(text)) {
    const first = hunk.oldLines === 0 ? hunk.oldStart + 1 : hunk.oldStart;
    if (n < first) return n + delta;
    if (n < first + hunk.oldLines) {
      let oldAt = first;
      let newAt = hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart;
      for (const line of hunk.body) {
        if (line.startsWith("+")) { newAt++; continue; }
        if (oldAt === n) return line.startsWith("-") ? null : newAt;
        oldAt++;
        if (!line.startsWith("-")) newAt++;
      }
      return null;
    }
    delta += hunk.newLines - hunk.oldLines;
  }
  return n + delta;
}
