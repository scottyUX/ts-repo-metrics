// #466: tasks without extra PRs whose benchmark row is pinned byte for byte (cse115aExtrasInRow.test.ts). The pin was
// computed with buildInstance as it was before #466. Names, repos, emails and ids are made up.
import type { TaskSnapshot } from "@/lib/cse115a/submissionSnapshot";
import type { TaskSpec } from "@/lib/cse115a/taskSpec";

export const fileDiff = (path: string, line: string) => `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+${line}\n`;
export const deleteDiff = (path: string, line: string) => `diff --git a/${path} b/${path}\ndeleted file mode 100644\n--- a/${path}\n+++ /dev/null\n@@ -1 +0,0 @@\n-${line}\n`;
const SPEC = "# US-7-T-1: Kettle\n\nChange src/kettle.ts so the kettle stops at 100 degrees.\n";
export const TASK_PATH = "docs/tasks/sprint-7/US-7-T-1.md";
const DIFF = fileDiff("src/kettle.ts", "export const stop = 100;")
  + fileDiff("src/__tests__/kettle.test.ts", "it('stops', () => expect(stop).toBe(100));")
  + fileDiff("package-lock.json", "{}");

export function rowTask(overrides: Partial<TaskSnapshot> = {}): TaskSnapshot {
  return {
    slot: 1, taskId: "US-7-T-1", prUrl: "https://github.com/team-kappa/kettle/pull/4", repoFullName: "team-kappa/kettle", prNumber: 4,
    taskPath: TASK_PATH, specMarkdown: SPEC, spec: { id: "US-7-T-1", title: "Kettle", estimateHours: 2 } as TaskSpec,
    validation: { prMerged: true, specCommittedFirst: true }, analysisResultId: "result-7",
    pr: { title: "Kettle", body: "Stops at 100.", headRef: "kettle", author: "student-kappa", mergedAt: "2026-10-04T00:00:00Z", baseSha: "b".repeat(40), mergeCommitSha: "m".repeat(40) },
    baseCommit: "0".repeat(40), baseCommitSource: "merge_base", taskFileFirstCommit: true, headCommit: "h".repeat(40), diffEnd: "head",
    diff: DIFF, diffBytes: DIFF.length, diffTruncated: false, diffError: null, comments: [{ kind: "issue", author: "student-kappa", body: "Done.", createdAt: "2026-10-04T00:00:00Z" }],
    checks: [{ source: "check_run", name: "test", status: "completed", conclusion: "success" }],
    ...overrides,
  };
}

/** [name, task, student email]. */
export const ROW_PIN_TASKS: Array<[string, TaskSnapshot, string | null]> = [
  ["plain", rowTask(), null],
  ["AI-tool and task files dropped", rowTask({ diff: DIFF + fileDiff(".claude/settings.json", "{}") + fileDiff(TASK_PATH, "# spec") }), null],
  ["no tests, cut off", rowTask({ diff: fileDiff("src/kettle.ts", "x"), diffTruncated: true }), null],
  ["only tests", rowTask({ diff: "diff --git a/tests/test_kettle.py b/tests/test_kettle.py\nnew file mode 100644\n--- /dev/null\n+++ b/tests/test_kettle.py\n@@ -0,0 +1,2 @@\n+def test_stops():\n+    assert True\n" }), null],
  ["tests with no test ids", rowTask({ diff: fileDiff("src/kettle.ts", "x") + fileDiff("src/__tests__/helpers.ts", "export const h = 1;") }), null],
  ["diff error", rowTask({ diff: "", diffError: "GitHub 500" }), null],
  ["email scrubbed", rowTask({ diff: fileDiff("src/kettle.ts", "// by kappa.student@example.invalid") + fileDiff("src/__tests__/kettle.test.ts", "it('a', () => {});") }), "kappa.student@example.invalid"],
  ["deleted test file", rowTask({ diff: fileDiff("src/kettle.ts", "x") + deleteDiff("src/__tests__/old.test.ts", "it('old', () => {});") }), null],
  ["task file from another PR", rowTask({ taskFilePr: { url: "https://github.com/team-kappa/kettle/pull/2", number: 2, mergeSha: "t".repeat(40) } }), null],
];
