// A suite whose package directory the fix creates: the states before it have no tests for that
// suite, instead of a container that fails to `cd` into a missing folder (#462). Real git, a fake
// runner that fails the way Docker did. Repositories here are made up.

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunResults } from "@/lib/cse115a/benchmark/validation/compareRuns";
import { packageExists, packageManifestPaths, type Environment } from "@/lib/cse115a/benchmark/validation/environment";
import { validateRow } from "@/lib/cse115a/benchmark/validation/runRow";
import { FakeSuiteRunner, runThreeStates, type RunPlan, type State, type SuiteRunner } from "@/lib/cse115a/benchmark/validation/runner";
import type { TaskRow } from "@/lib/cse115a/benchmark/validation/validateTask";

const git = (args: string[], cwd: string) => promisify(execFile)("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { cwd }).then((r) => r.stdout);

/** A new file as a git diff. */
const newFile = (path: string, text: string) => {
  const lines = text.replace(/\n$/, "").split("\n");
  return `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}\n`;
};

const TEST_ID = "scanner/tests/test_scan.py::test_reads_a_frame";

/**
 * Fails a run whose package folder is missing, as the container's `cd /work/<dir>` did ("docker
 * run exited 1"); otherwise the test passes. Records every run it was asked for.
 */
class FolderRunner implements SuiteRunner {
  calls: Array<{ state: State; label?: string }> = [];
  constructor(private readonly missingIn: State[], private readonly results: RunResults = { [TEST_ID]: "passed" }) {}
  async runSuite(plan: RunPlan, state: State): Promise<RunResults> {
    this.calls.push({ state, label: plan.label });
    if (this.missingIn.includes(state)) throw new Error(`docker run exited 1:\n/patches/run.sh: line 6: cd: /work/${plan.packageDir}: No such file or directory`);
    return this.results;
  }
}

let scratch = "";
let repoDir = "";
let base = "";
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "hecate-absent-package-"));
  repoDir = join(scratch, "repo");
  await mkdir(join(repoDir, "viewer"), { recursive: true });
  await git(["init", "-q", "-b", "main"], repoDir);
  await writeFile(join(repoDir, "README.md"), "# example\n");
  await writeFile(join(repoDir, "viewer", "requirements.txt"), "numpy\n");
  await writeFile(join(repoDir, "viewer", "view.py"), "def show():\n    return 1\n");
  await git(["add", "-A"], repoDir);
  await git(["commit", "-qm", "base"], repoDir);
  base = (await git(["rev-parse", "HEAD"], repoDir)).trim();
});
afterAll(async () => { await rm(scratch, { recursive: true, force: true }); });

/** The fix creates scanner/ with its requirements.txt; the test patch creates scanner/tests/ and a conftest, but no manifest. */
const row = (): TaskRow => ({
  instance_id: "example-org__scanner-1", repo: "example-org/scanner", base_commit: base,
  patch: newFile("scanner/requirements.txt", "numpy\n") + newFile("scanner/scan.py", "def read_frame():\n    return 1\n"),
  test_patch: newFile("scanner/conftest.py", "import sys\n") + newFile("scanner/tests/test_scan.py", "from scan import read_frame\n\ndef test_reads_a_frame():\n    assert read_frame() == 1\n"),
  FAIL_TO_PASS: [], PASS_TO_PASS: [],
});

describe("a package the fix creates", () => {
  it("runs no container in R0 and R1, and proves the task absent-to-pass", async () => {
    const runner = new FolderRunner(["r0", "r1"]);
    const lines: string[] = [];
    const result = await validateRow({ row: row(), repoDir, logDir: join(scratch, "logs-1"), runner, log: (l) => lines.push(l) });
    expect(result.reason).not.toBe("env_error");
    expect(runner.calls.map((c) => c.state)).toEqual(["r2", "r2", "r2"]);
    expect(result.package_dir).toBe("scanner");
    expect(result.ABSENT_TO_PASS).toEqual([TEST_ID]);
    expect(result.FAIL_TO_PASS).toEqual([]);
    expect(result.validation_status).toBe("validated");
    expect(lines).toContain("python in scanner: the package does not exist in r0, r1, so those states have no tests for it");
  });

  it("still runs R1 when the test patch brings the manifest with the folder", async () => {
    const r = row();
    r.test_patch = newFile("scanner/requirements.txt", "numpy\n") + r.test_patch;
    r.patch = newFile("scanner/scan.py", "def read_frame():\n    return 1\n");
    const runner = new FakeSuiteRunner({ r1: { [TEST_ID]: "failed" }, r2: { [TEST_ID]: "passed" } });
    const result = await validateRow({ row: r, repoDir, logDir: join(scratch, "logs-2"), runner });
    expect(runner.calls.map((c) => c.state)).toEqual(["r1", "r1", "r1", "r2", "r2", "r2"]);
    expect(result.FAIL_TO_PASS).toEqual([TEST_ID]);
    expect(result.validation_status).toBe("validated");
  });

  it("leaves a package that exists at base alone: every state runs", async () => {
    const r: TaskRow = {
      ...row(),
      patch: "diff --git a/viewer/view.py b/viewer/view.py\n--- a/viewer/view.py\n+++ b/viewer/view.py\n@@ -1,2 +1,2 @@\n def show():\n-    return 1\n+    return 2\n",
      test_patch: newFile("viewer/tests/test_view.py", "from view import show\n\ndef test_show():\n    assert show() == 2\n"),
    };
    const runner = new FakeSuiteRunner({ r1: { "viewer/tests/test_view.py::test_show": "failed" }, r2: { "viewer/tests/test_view.py::test_show": "passed" } });
    const result = await validateRow({ row: r, repoDir, logDir: join(scratch, "logs-3"), runner });
    expect(runner.calls.map((c) => c.state)).toEqual(["r0", "r0", "r0", "r1", "r1", "r1", "r2", "r2", "r2"]);
    expect(result.FAIL_TO_PASS).toEqual(["viewer/tests/test_view.py::test_show"]);
  });
});

describe("absentStates in the runs", () => {
  const plan = (packageDir: string, label: string, absentStates?: State[]): RunPlan => ({
    repoDir: "/r", baseCommit: "abc", patch: "", testPatch: "", installDir: packageDir, installCommand: "true", packageDir, testSteps: [], label,
    ...(absentStates ? { absentStates } : {}),
  });

  it("skips only the absent suite and keeps the other suite's results", async () => {
    const calls: string[] = [];
    const runner: SuiteRunner = {
      async runSuite(p, state) {
        calls.push(`${p.label} ${state}`);
        return { [`${p.packageDir}/t.py::x`]: "passed" };
      },
    };
    const runs = await runThreeStates([plan("old", "python in old"), plan("new", "python in new", ["r0"])], runner);
    expect(calls.filter((c) => c.endsWith("r0"))).toEqual(["python in old r0", "python in old r0", "python in old r0"]);
    expect(runs.r0[0]).toEqual({ "old/t.py::x": "passed" });
    expect(runs.r1[0]).toEqual({ "old/t.py::x": "passed", "new/t.py::x": "passed" });
  });
});

describe("packageExists", () => {
  const env = (packageDir: string, runners: Environment["runners"]) => ({ packageDir, runners }) as Environment;
  const read = (files: string[]) => async (path: string) => (files.includes(path) ? "" : null);

  it("looks for package.json for JavaScript and the Python manifests for Python", async () => {
    expect(packageManifestPaths(env("web", ["vitest"]))).toEqual(["web/package.json"]);
    expect(packageManifestPaths(env("svc", ["pytest"]))).toEqual(["svc/pyproject.toml", "svc/requirements.txt", "svc/setup.py", "svc/setup.cfg"]);
    expect(await packageExists(env("svc", ["pytest"]), read(["svc/setup.cfg"]))).toBe(true);
    expect(await packageExists(env("svc", ["pytest"]), read(["svc/conftest.py"]))).toBe(false);
    expect(await packageExists(env("web", ["vitest"]), read(["web/src/a.ts"]))).toBe(false);
  });

  it("treats the repository root as always there", async () => {
    expect(packageManifestPaths(env("", ["pytest"]))).toEqual([]);
    expect(await packageExists(env("", ["pytest"]), read([]))).toBe(true);
  });
});
