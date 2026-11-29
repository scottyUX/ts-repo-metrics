// #466: the benchmark row is built from the main PR and its extra PRs (#437), in merge order. buildInstance, the
// extra-PR change that rebuilds the row, a later save that must not undo it, and the validator's patch helpers. Fakes
// only: nothing reaches GitHub or Supabase. Names, repos, emails and ids are made up.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildInstance } from "@/lib/cse115a/benchmark/buildInstance";
import { extractAddedTests } from "@/lib/cse115a/benchmark/extractTests";
import type { ExtraCodePr, TaskSnapshot } from "@/lib/cse115a/submissionSnapshot";
import { deleteDiff, fileDiff, ROW_PIN_TASKS, rowTask, TASK_PATH } from "./cse115aExtrasInRowFixture";

const editDiff = (path: string, from: string, to: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-${from}\n+${to}\n`;

export function extra(prNumber: number, diff: string, overrides: Partial<ExtraCodePr> = {}): ExtraCodePr {
  const c = String.fromCharCode(96 + prNumber);
  return {
    prNumber, prUrl: `https://github.com/team-kappa/kettle/pull/${prNumber}`, title: `Part ${prNumber}`,
    mergedAt: `2026-10-${String(prNumber).padStart(2, "0")}T00:00:00Z`, mergeCommitSha: c.repeat(39) + "m", baseCommit: c.repeat(39) + "0",
    headCommit: c.repeat(39) + "h", diffEnd: "head", diff, diffBytes: diff.length, diffTruncated: false, checks: [],
    addedBy: "ta-kappa@example.invalid", addedAt: "2026-11-20T00:00:00Z", reason: "More of the code.", ...overrides,
  };
}

const KETTLE = fileDiff("src/kettle.ts", "export const stop = 100;");
const KETTLE_TEST = fileDiff("src/__tests__/kettle.test.ts", "it('stops', () => expect(stop).toBe(100));");
const build = (task: TaskSnapshot, email: string | null = null) => buildInstance(task, 7, { m: 1 }, email);

describe("1. buildInstance with extra PRs", () => {
  it("a task without extra PRs gives byte for byte the row it gave before #466 (pinned)", () => {
    const pins = ROW_PIN_TASKS.map(([name, task, email]) => [name, createHash("sha256").update(JSON.stringify(build(task, email))).digest("hex")]);
    expect(pins).toEqual([
      ["plain", "299a3dbfcdd2940dec6c76936c87b74ca8cac76c910d1756f8920357ae63d40d"],
      ["AI-tool and task files dropped", "8235baac544bc538e2451b3d6ce17c011be30f5b9fc9e41725732555020e1a0b"],
      ["no tests, cut off", "38edf4e611c5038ba8d3309f7f32c513d33d8c9b6211fd5472b110f3ccf90fd2"],
      ["only tests", "7b3efebdd0e3cc68b189f02d6b214166e90e3ccc7ecf7969bf22cc7135fa964d"],
      ["tests with no test ids", "3a361ab199145e2a4455f6591ec63e94f15250d1623d04084b1b3d68c718e504"],
      ["diff error", "180f2ea0fc425ce468b85a9ca0889f23218835e1e433039927652e41fa84155a"],
      ["email scrubbed", "10a7c4c03d99985c454144e992721428d20701e1c4bf3cb7cdbb6ad2e05b632c"],
      ["deleted test file", "c18a8d87c5652095f8b3de8df24c4df3fca980d8f7e54f99919306e045a5b259"],
      ["task file from another PR", "05178a3b298d8de62a2d5941573cbafecfbb9115ac95284d3b7627561ae61865"],
    ]);
    // An empty list is no extra PRs.
    expect(build(rowTask({ extraCodePrs: [] }))).toEqual(build(rowTask()));
  });

  it("one extra PR with only tests: code from the main PR, tests from the extra PR, FAIL_TO_PASS from them", () => {
    const main = rowTask({ diff: KETTLE });
    const plain = build(main);
    expect(plain.flags).toContain("no_test_patch");
    const { instance, flags } = build(rowTask({ diff: KETTLE, extraCodePrs: [extra(6, KETTLE_TEST)] }));
    expect(instance.patch).toBe(KETTLE);
    expect(instance.test_patch).toBe(KETTLE_TEST);
    expect(instance.FAIL_TO_PASS).toEqual(["src/__tests__/kettle.test.ts::stops"]);
    expect(instance.base_commit).toBe(main.baseCommit);
    expect(instance.environment_setup_commit).toBe(main.baseCommit);
    expect(flags).toEqual([...plain.flags.filter((flag) => flag !== "no_test_patch"), "extra_code_prs"]);
  });

  it("two extra PRs changing one file keep merge order, whatever order the list is in; the file appears once per PR", () => {
    const first = extra(6, editDiff("src/kettle.ts", "export const stop = 100;", "export const stop = 99;"));
    const second = extra(8, editDiff("src/kettle.ts", "export const stop = 99;", "export const stop = 98;") + editDiff("src/__tests__/kettle.test.ts", "a", "b"));
    for (const extras of [[first, second], [second, first]]) {
      const { instance } = build(rowTask({ diff: KETTLE + KETTLE_TEST, extraCodePrs: extras }));
      expect(instance.patch).toBe(KETTLE + first.diff + editDiff("src/kettle.ts", "export const stop = 99;", "export const stop = 98;"));
      expect(instance.test_patch).toBe(KETTLE_TEST + editDiff("src/__tests__/kettle.test.ts", "a", "b"));
    }
    // Same merge time: by PR number.
    const tie = extra(9, fileDiff("src/lid.ts", "l"), { mergedAt: second.mergedAt });
    expect(build(rowTask({ diff: KETTLE, extraCodePrs: [tie, second] })).instance.patch)
      .toBe(KETTLE + editDiff("src/kettle.ts", "export const stop = 99;", "export const stop = 98;") + tie.diff);
  });

  it("an extra PR's task files and AI-tool files are dropped, and flagged, as the main PR's are", () => {
    const { instance, flags } = build(rowTask({
      diff: KETTLE + KETTLE_TEST,
      extraCodePrs: [extra(6, fileDiff(TASK_PATH, "# spec") + fileDiff(".cursor/rules.md", "r") + fileDiff("src/pot.ts", "p") + fileDiff("skills-lock.json", "{}"))],
    }));
    expect(instance.patch).toBe(KETTLE + fileDiff("src/pot.ts", "p"));
    expect(instance.test_patch).toBe(KETTLE_TEST);
    expect(flags).toEqual(expect.arrayContaining(["ai_tool_files_dropped", "task_files_dropped", "extra_code_prs"]));
    expect(build(rowTask({ diff: KETTLE + KETTLE_TEST })).flags).not.toContain("task_files_dropped");
  });

  it("flags are decided on the combined patches: no_source_patch, no_test_patch, no_tests_found, diff_truncated, pii_scrubbed_from_patch", () => {
    const testsOnly = rowTask({ diff: KETTLE_TEST });
    expect(build(testsOnly).flags).toContain("no_source_patch");
    expect(build({ ...testsOnly, extraCodePrs: [extra(6, KETTLE)] }).flags).not.toContain("no_source_patch");
    // A helper-only test file from the main PR and real tests from the extra PR: tests are found.
    const helper = fileDiff("src/__tests__/helpers.ts", "export const h = 1;");
    const noIds = rowTask({ diff: KETTLE + helper });
    expect(build(noIds).flags).toContain("no_tests_found");
    expect(build({ ...noIds, extraCodePrs: [extra(6, KETTLE_TEST)] }).flags).not.toContain("no_tests_found");
    // An extra PR whose own diff was cut off sets diff_truncated.
    expect(build(rowTask()).flags).not.toContain("diff_truncated");
    expect(build(rowTask({ extraCodePrs: [extra(6, KETTLE_TEST, { diffTruncated: true })] })).flags).toContain("diff_truncated");
    // Scrubbing covers an extra PR's lines too.
    const email = "kappa.student@example.invalid";
    const scrubbed = build(rowTask({ extraCodePrs: [extra(6, fileDiff("src/pot.ts", `// ${email}`))] }), email);
    expect(scrubbed.flags).toContain("pii_scrubbed_from_patch");
    expect(scrubbed.instance.patch).not.toContain(email);
    expect(build(rowTask(), email).flags).not.toContain("pii_scrubbed_from_patch");
  });

  it("FAIL_TO_PASS has no duplicates, and a test file a later PR deletes adds none", () => {
    const changed = "diff --git a/src/__tests__/kettle.test.ts b/src/__tests__/kettle.test.ts\n--- a/src/__tests__/kettle.test.ts\n+++ b/src/__tests__/kettle.test.ts\n@@ -1 +1,2 @@\n it('stops', () => expect(stop).toBe(100));\n+it('stops', () => {});\n+it('boils', () => {});\n";
    expect(build(rowTask({ extraCodePrs: [extra(6, changed)] })).instance.FAIL_TO_PASS).toEqual(["src/__tests__/kettle.test.ts::stops", "src/__tests__/kettle.test.ts::boils"]);
    const gone = deleteDiff("src/__tests__/kettle.test.ts", "it('stops', () => expect(stop).toBe(100));");
    const deleted = build(rowTask({ extraCodePrs: [extra(6, gone)] }));
    expect(deleted.instance.test_patch).toBe(KETTLE_TEST + gone);
    expect(deleted.instance.FAIL_TO_PASS).toEqual([]);
    // Deleted, then added again: the later diff's tests count.
    expect(extractAddedTests(gone + KETTLE_TEST)).toEqual(["src/__tests__/kettle.test.ts::stops"]);
  });
});
