// #466: the benchmark row is built from the main PR and its extra PRs (#437), in merge order. buildInstance, the
// extra-PR change that rebuilds the row, a later save that must not undo it, and the validator's patch helpers. Fakes
// only: nothing reaches GitHub or Supabase. Names, repos, emails and ids are made up.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildInstance } from "@/lib/cse115a/benchmark/buildInstance";
import { extractAddedTests } from "@/lib/cse115a/benchmark/extractTests";
import { changedLinesInPatch } from "@/lib/cse115a/benchmark/validation/fixCoverage";
import { buildHarborTask, type HarborEnv } from "@/lib/cse115a/benchmark/validation/harbor";
import { applySteps, patchFiles, patchStepFiles } from "@/lib/cse115a/benchmark/validation/patchFiles";
import { containerScript } from "@/lib/cse115a/benchmark/validation/runner";
import { withPatchedWorktree } from "@/lib/cse115a/benchmark/validation/runRow";
import { changedFilesInPatch, deletedFilesInPatch, filesInPatch } from "@/lib/cse115a/benchmark/validation/validateTask";
import { planBenchmarkSave, snapshotExtraCodePrs, type StoredSource } from "@/lib/cse115a/jobs/benchmarkSave";
import { runNextJob, type BenchmarkSave, type JobStore, type Submission } from "@/lib/cse115a/jobs/runner";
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

// ---------------------------------------------------------------------------------------------------------------------
// 4. The validator on a patch that holds one file more than once (real git, a temporary repository, no network).

const exec = promisify(execFile);
let tmp: string;
beforeAll(async () => { tmp = await mkdtemp(join(tmpdir(), "hecate-extras-row-")); });
afterAll(async () => { await rm(tmp, { recursive: true, force: true }); });
const gitEnv = () => ({ ...process.env, HOME: tmp, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(tmp, ".gitconfig-none"), GIT_TERMINAL_PROMPT: "0" });

/**
 * A base and four PRs merged one after the other, each diff relative to the one before: PR 1 edits f, adds n and t,
 * edits g and r; PR 2 edits f and n again, deletes t (added by PR 1) and g (edited by PR 1), renames r to s; PR 3
 * deletes h; PR 4 adds h back. `combined` is the four diffs in order, as a row built from them holds them.
 */
async function fourPrRepo() {
  const repo = await mkdtemp(join(tmp, "repo-"));
  const git = async (...args: string[]) => (await exec("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: repo, env: gitEnv() })).stdout;
  const put = async (files: Record<string, string | null>, message: string) => {
    for (const [file, text] of Object.entries(files)) {
      if (text === null) await git("rm", "-q", "--", file);
      else { await writeFile(join(repo, file), text); await git("add", "--", file); }
    }
    await git("commit", "-q", "-m", message);
    return (await git("rev-parse", "HEAD")).trim();
  };
  await git("init", "-q", "-b", "main");
  const base = await put({ "f.ts": "a\nb\nc\n", "g.ts": "g\n", "h.ts": "h\n", "r.ts": "r\n" }, "base");
  const one = await put({ "f.ts": "a\nB\nc\n", "n.ts": "n1\n", "t.ts": "t\n", "g.ts": "g\nG\n", "r.ts": "r\nR\n" }, "one");
  await git("mv", "r.ts", "s.ts");
  const two = await put({ "f.ts": "a\nB\nc\nd\n", "n.ts": "n0\nn1\nn2\n", "t.ts": null, "g.ts": null }, "two");
  const three = await put({ "h.ts": null }, "three");
  const four = await put({ "h.ts": "H\n" }, "four");
  const diff = (from: string, to: string) => git("diff", "--no-color", "-M", from, to);
  const steps = [await diff(base, one), await diff(one, two), await diff(two, three), await diff(three, four)];
  return { repo, git, base, final: four, steps, combined: steps.join(""), whole: await diff(base, four) };
}

/** Every tracked or untracked file of a folder and its text. */
async function tree(dir: string, git: (...args: string[]) => Promise<string>, at?: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (at) {
    for (const file of (await git("ls-tree", "-r", "--name-only", at)).split("\n").filter(Boolean)) out[file] = await git("show", `${at}:${file}`);
    return out;
  }
  for (const file of (await readdir(dir)).filter((name) => name !== ".git").sort()) out[file] = await readFile(join(dir, file), "utf8");
  return out;
}

describe("4. the validator on a patch that holds one file more than once", () => {
  it("withPatchedWorktree applies two consecutive diffs of one file and gives the final content (add-modify, modify-modify, add-delete, modify-delete, modify-rename, delete-add)", async () => {
    const { repo, git, base, final, combined } = await fourPrRepo();
    expect(applySteps(combined).length).toBeGreaterThan(1);
    expect(applySteps(combined).join("")).toBe(combined);
    const expected = await tree(repo, git, final);
    expect(Object.keys(expected).sort()).toEqual(["f.ts", "h.ts", "n.ts", "s.ts"]);
    await withPatchedWorktree(repo, base, [combined], async (dir) => {
      expect(await tree(dir, git)).toEqual(expected);
    });
    // A patch whose blocks cannot apply is still an error, as before (no 3-way merge).
    const broken = editDiff("f.ts", "not there", "x");
    await expect(withPatchedWorktree(repo, base, [broken], async () => null)).rejects.toThrow();
  });

  it("a patch in which no file repeats is one step, itself, and goes to the container and to Harbor as before", () => {
    const single = KETTLE + KETTLE_TEST;
    expect(applySteps(single)).toEqual([single]);
    expect(applySteps("")).toEqual([""]);
    expect(patchStepFiles("test.diff", single)).toEqual([{ name: "test.diff", text: single }]);
    const plan = { repoDir: "/r", baseCommit: "0".repeat(40), patch: KETTLE, testPatch: KETTLE_TEST, installDir: "", installCommand: "npm ci", packageDir: "", testSteps: ["npx vitest run"] };
    const script = containerScript(plan, "r2");
    expect(script).toContain("git apply --whitespace=nowarn /patches/test.diff\ngit apply --whitespace=nowarn /patches/fix.diff\n");
    expect(script).not.toContain(".2.diff");
    const files = buildHarborTask({ row: harborRow(KETTLE, KETTLE_TEST), env: HARBOR_ENV, source: { kind: "github" } });
    expect([...files.keys()].filter((name) => name.endsWith(".diff")).sort()).toEqual(["solution/fix.diff", "tests/test.diff"]);
    expect(files.get("tests/test.sh")).toContain("\ngit apply --whitespace=nowarn /tests/test.diff || { echo 'test patch did not apply'");
  });

  it("the container script and the Harbor task apply a repeated-file patch in steps, and the steps give the final content", async () => {
    const { repo, git, base, final, combined } = await fourPrRepo();
    const steps = patchStepFiles("fix.diff", combined);
    expect(steps.map((step) => step.name)).toEqual(["fix.diff", ...steps.slice(1).map((_, index) => `fix.${index + 2}.diff`)]);
    const script = containerScript({ repoDir: repo, baseCommit: base, patch: combined, testPatch: "", installDir: "", installCommand: "true", packageDir: "", testSteps: [] }, "r2");
    expect(script).toContain(steps.map((step) => `git apply --whitespace=nowarn /patches/${step.name}`).join("\n"));
    const files = buildHarborTask({ row: harborRow(combined, combined), env: HARBOR_ENV, source: { kind: "github" } });
    const solve = files.get("solution/solve.sh")!;
    const applies = solve.split("\n").filter((line) => line.startsWith("git apply "));
    expect(applies).toEqual(steps.map((step) => `git apply --whitespace=nowarn /solution/${step.name}`));
    expect(files.get("tests/test.sh")).toContain(`{ ${steps.map((step) => `git apply --whitespace=nowarn /tests/${step.name.replace("fix", "test")}`).join(" && ")}; } || { echo 'test patch did not apply'`);
    // Run solve.sh's git apply lines, in order, on a checkout of the base.
    const out = await mkdtemp(join(tmp, "harbor-"));
    for (const step of steps) await writeFile(join(out, step.name), files.get(`solution/${step.name}`)!);
    const work = await mkdtemp(join(tmp, "work-"));
    await git("worktree", "add", "--detach", "--quiet", work, base);
    for (const line of applies) await exec("git", ["apply", "--whitespace=nowarn", line.replace(/^.* \/solution\//, `${out}/`)], { cwd: work, env: gitEnv() });
    expect(await tree(work, git)).toEqual(await tree(repo, git, final));
  });

  it("every file-list helper gives one entry per file with its final state", async () => {
    const { combined, whole } = await fourPrRepo();
    expect(patchFiles(combined)).toEqual([
      { path: "f.ts", status: "modified", changed: true, written: true },
      { path: "g.ts", status: "deleted", changed: false, written: false },
      { path: "n.ts", status: "added", changed: true, written: true },
      { path: "s.ts", status: "added", changed: true, written: true },
      { path: "h.ts", status: "modified", changed: true, written: true },
    ]);
    // Test-patch files and deleted files (validateTask, compareRuns): t.ts was added then deleted, so it is in neither.
    expect(filesInPatch(combined)).toEqual(["f.ts", "n.ts", "s.ts", "h.ts"]);
    expect(changedFilesInPatch(combined)).toEqual(["f.ts", "n.ts", "s.ts", "h.ts"]);
    expect(deletedFilesInPatch(combined)).toEqual(["g.ts"]);
    // The old path of a rename is not a deletion; a file deleted and added back is there.
    expect(deletedFilesInPatch(combined)).not.toContain("r.ts");
    // The coverage run's changed lines are the final file's, as the diff from the base to the last PR gives them.
    expect(Object.fromEntries(changedLinesInPatch(combined))).toEqual(Object.fromEntries(changedLinesInPatch(whole)));
    expect(Object.fromEntries(changedLinesInPatch(combined))).toEqual({ "f.ts": [2, 4], "n.ts": [1, 2, 3], "s.ts": [2], "h.ts": [1] });
    // A line an earlier PR added and a later PR removed is not a changed line.
    const undo = editDiff("src/a.ts", "x", "y") + "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1 @@\n-y\n z\n";
    expect(changedLinesInPatch(undo).get("src/a.ts")).toEqual([]);
  });

  it("a single diff reads as before: renames, deletions, mode changes", () => {
    const patch = KETTLE + deleteDiff("src/gone.ts", "g") + "diff --git a/src/old.ts b/src/moved.ts\nsimilarity index 100%\nrename from src/old.ts\nrename to src/moved.ts\n"
      + "diff --git a/bin/run.ts b/bin/run.ts\nold mode 100644\nnew mode 100755\n";
    expect(filesInPatch(patch)).toEqual(["src/kettle.ts"]);
    expect(changedFilesInPatch(patch)).toEqual(["src/kettle.ts", "src/moved.ts"]);
    expect(deletedFilesInPatch(patch)).toEqual(["src/gone.ts"]);
    expect(Object.fromEntries(changedLinesInPatch(patch))).toEqual({ "src/kettle.ts": [1], "src/moved.ts": [] });
  });
});

const HARBOR_ENV: HarborEnv = {
  image: "node:24-bookworm@sha256:8fa9", runners: ["vitest"], package_dir: "", install_steps: [{ cwd: "", command: "npm ci" }],
  test_steps: [{ kind: "vitest", command: "npx vitest run --reporter=json --outputFile=$REPORT_DIR/vitest-0.json --passWithNoTests" }],
  env: { CI: "true" }, services: [], node_source: "default",
};
const harborRow = (patch: string, testPatch: string) => ({
  instance_id: "team-kappa__kettle-US-7-T-1", repo: "team-kappa/kettle", base_commit: "0".repeat(40), patch, test_patch: testPatch,
  FAIL_TO_PASS: ["src/__tests__/kettle.test.ts::stops"], PASS_TO_PASS: [],
});

// ---------------------------------------------------------------------------------------------------------------------
// 3. A later save must not undo the rebuild.

describe("3. planBenchmarkSave with extra PRs", () => {
  const sub = (id = "sub-kappa"): Submission => ({ id, course_id: "course-k", user_id: "user-k", assignment_number: 7, status: "graded", superseded_at: null, snapshot: { version: 1, capturedAt: "2026-10-05T00:00:00.000Z", tasks: [] } });
  const tests = extra(6, KETTLE_TEST);
  const more = extra(8, fileDiff("src/lid.ts", "l"));
  const task = (extras: ExtraCodePr[]) => rowTask({ diff: KETTLE, ...(extras.length ? { extraCodePrs: extras } : {}) });
  /** The row a benchmark job saves for the task, as runBenchmark builds it. */
  const save = (extras: ExtraCodePr[]): BenchmarkSave => {
    const t = task(extras);
    return { slot: 1, mergeCommit: t.pr.mergeCommitSha, extraMergeCommits: extras.map((e) => e.mergeCommitSha), ...build(t) };
  };
  const settled = (extras: ExtraCodePr[], submissionId = "sub-kappa"): StoredSource => ({
    instance_id: build(task(extras)).instance.instance_id, assignment_submission_id: submissionId, task_slot: 1, validation_status: "validated",
    flags: [...build(task(extras)).flags, "validator_note"], merge_commit: "m".repeat(40), extra_merge_commits: extras.map((e) => e.mergeCommitSha),
  });

  it("a regrade or re-save of the same submission keeps a combined row (it does not replace it with a main-only one)", () => {
    const plan = planBenchmarkSave(sub(), [save([tests])], [settled([tests])], "2026-11-28T00:00:00.000Z");
    expect(plan.tasks).toEqual([]);
    expect(plan.kept).toHaveLength(1);
    expect(plan.sources[0]).toMatchObject({ validation_status: "validated", flags: expect.arrayContaining(["extra_code_prs", "validator_note"]) });
  });

  it("does not keep a stale row after the extra PRs changed: added, removed or swapped, it is captured again as a candidate", () => {
    for (const [before, now] of [[[], [tests]], [[tests], []], [[tests], [tests, more]], [[tests], [more]]] as ExtraCodePr[][][]) {
      const plan = planBenchmarkSave(sub(), [save(now)], [settled(before)], "2026-11-28T00:00:00.000Z");
      expect(plan.kept).toEqual([]);
      expect(plan.tasks).toEqual([{ ...save(now).instance, harbor_env: null, validation_detail: null }]);
      expect(plan.sources[0]!.validation_status).toBe("candidate");
    }
  });

  it("a new attempt (no extra PRs carried over) gets a main-only row, back to candidate, without the flag", () => {
    const plan = planBenchmarkSave(sub("sub-kappa-2"), [save([])], [settled([tests], "sub-kappa")], "2026-11-28T00:00:00.000Z");
    expect(plan.tasks[0]!.test_patch).toBe("");
    expect(plan.tasks[0]!.patch).toBe(KETTLE);
    expect(plan.sources[0]).toMatchObject({ assignment_submission_id: "sub-kappa-2", validation_status: "candidate" });
    expect(plan.sources[0]!.flags).not.toContain("extra_code_prs");
  });

  it("runBenchmark gives the extra PRs' merge commits in merge order; the store reads the source's from its snapshot", async () => {
    let saved: BenchmarkSave[] = [];
    const store: JobStore = {
      claim: async () => ({ id: "j", assignment_submission_id: "sub-kappa", kind: "benchmark", attempts: 1 }),
      loadSubmission: async () => ({ ...sub(), snapshot: { version: 1, capturedAt: "", tasks: [task([more, tests]), rowTask({ slot: 2, taskId: "US-7-T-2" })] } }),
      setSubmissionStatus: async () => {}, saveGrades: async () => {}, finishJob: async () => {},
      loadRepoMetrics: async () => null, loadStudentEmail: async () => null,
      saveBenchmark: async (_submission, rows) => { saved = rows; },
    };
    await runNextJob(store, { grade: async () => [] }, () => new Date(), {});
    expect(saved.map((row) => row.extraMergeCommits)).toEqual([[tests.mergeCommitSha, more.mergeCommitSha], []]);
    expect(saved[0]!.instance.test_patch).toBe(KETTLE_TEST);
    expect(snapshotExtraCodePrs({ tasks: [task([more, tests])] }, 1).map((e) => e.merge_commit)).toEqual([tests.mergeCommitSha, more.mergeCommitSha]);
  });
});
