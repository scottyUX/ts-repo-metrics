// A Python package that names opencv-python gets libGL and GLib from apt-get before its install,
// since python:*-bookworm has neither and `import cv2` fails to load without them (#462).
// Repositories here are made up.

import { describe, expect, it } from "vitest";
import { detectEnvironment, OPENCV_SYSTEM_PACKAGES, type Environment } from "@/lib/cse115a/benchmark/validation/environment";
import { buildHarborTask, harborEnvFrom } from "@/lib/cse115a/benchmark/validation/harbor";
import { containerScript, FakeSuiteRunner } from "@/lib/cse115a/benchmark/validation/runner";
import { suitePlan, validateTask, type TaskRow } from "@/lib/cse115a/benchmark/validation/validateTask";

const repo = (files: Record<string, string>) => async (path: string) => files[path] ?? null;
const APT = "apt-get update && apt-get install -y --no-install-recommends libgl1 libglib2.0-0";

async function detect(files: Record<string, string>, testFiles = ["vision/tests/test_frames.py"]): Promise<Environment> {
  const env = await detectEnvironment({ testFiles, read: repo(files) });
  if (!env.supported) throw new Error(env.detail);
  return env;
}

const row: TaskRow = {
  instance_id: "example-org__camera-kit-1", repo: "example-org/camera-kit", base_commit: "0123456789abcdef0123456789abcdef01234567",
  patch: "diff --git a/vision/frames.py b/vision/frames.py\n", test_patch: "diff --git a/vision/tests/test_frames.py b/vision/tests/test_frames.py\n",
  FAIL_TO_PASS: [], PASS_TO_PASS: [],
};

describe("system packages for opencv-python", () => {
  it("adds libgl1 and libglib2.0-0 when requirements.txt names opencv-python", async () => {
    const env = await detect({ "vision/requirements.txt": "numpy\nopencv-python==4.10.0.84\npytest\n" });
    expect(env.systemPackages).toEqual([...OPENCV_SYSTEM_PACKAGES]);
    expect(env.systemPackages).toEqual(["libgl1", "libglib2.0-0"]);
    expect(env.dockerfile).toContain(`RUN ${APT}\n# cd vision && pip install -r requirements.txt && pip install pytest`);
  });

  it("reads pyproject.toml dependencies and the extra requirement files too", async () => {
    const pyproject = `[project]\nname = "vision"\ndependencies = ["numpy", "opencv-python>=4.8"]\n`;
    expect((await detect({ "vision/pyproject.toml": pyproject })).systemPackages).toEqual(["libgl1", "libglib2.0-0"]);
    const files = { "vision/requirements.txt": "numpy\n", "vision/requirements-dev.txt": "OpenCV-Python\n" };
    expect((await detect(files)).systemPackages).toEqual(["libgl1", "libglib2.0-0"]);
  });

  it("runs apt-get inside the install guard, after the patches and before the Python install", async () => {
    const env = await detect({ "vision/requirements.txt": "opencv-python\n" });
    const script = containerScript(suitePlan({ row, repoDir: "/r" }, env), "r2");
    const apt = script.indexOf(`if ! { ${APT}; } > /patches/install.log 2>&1; then`);
    expect(apt).toBeGreaterThan(script.indexOf("git apply --whitespace=nowarn /patches/fix.diff"));
    expect(apt).toBeLessThan(script.indexOf("pip install -r requirements.txt"));
  });

  it("puts the packages in eval_script and in the Harbor recipe and Dockerfile, before the install", async () => {
    const env = await detect({ "vision/requirements.txt": "opencv-python\n" });
    const result = await validateTask({ row, repoDir: "/r", env, modified: new Set(), runner: new FakeSuiteRunner({}) });
    expect(result.eval_script).toContain(APT);
    const recipe = harborEnvFrom(env);
    expect(recipe.system_packages).toEqual(["libgl1", "libglib2.0-0"]);
    const dockerfile = buildHarborTask({ row, env: recipe, source: { kind: "github" } }).get("environment/Dockerfile")!;
    const apt = dockerfile.indexOf(`RUN ${APT} && rm -rf /var/lib/apt/lists/*`);
    expect(apt).toBeGreaterThan(0);
    expect(apt).toBeLessThan(dockerfile.indexOf("pip install -r requirements.txt"));
  });
});

describe("system packages: what stays as it was", () => {
  it("adds nothing for the headless builds", async () => {
    for (const name of ["opencv-python-headless", "opencv-contrib-python-headless"]) {
      const env = await detect({ "vision/requirements.txt": `${name}>=4.8\n` });
      expect(env.systemPackages).toBeUndefined();
      expect(env.dockerfile).not.toContain("apt-get");
    }
  });

  it("adds nothing when opencv-python appears only in a comment", async () => {
    const env = await detect({ "vision/requirements.txt": "# on the device use the system cv2; do not pip-install opencv-python\nnumpy\n" });
    expect(env.systemPackages).toBeUndefined();
  });

  it("adds nothing when another package names it (only the test files' package counts)", async () => {
    const env = await detect({ "vision/requirements.txt": "numpy\n", "tools/requirements.txt": "opencv-python\n" });
    expect(env.systemPackages).toBeUndefined();
  });

  it("leaves the plan, the script, the recipe and the Dockerfile as they were without it", async () => {
    const env = await detect({ "vision/requirements.txt": "numpy\n" });
    const plan = suitePlan({ row, repoDir: "/r" }, env);
    expect("systemPackages" in plan).toBe(false);
    expect(containerScript(plan, "r2")).not.toContain("apt-get");
    const recipe = harborEnvFrom(env);
    expect("system_packages" in recipe).toBe(false);
    expect(buildHarborTask({ row, env: recipe, source: { kind: "github" } }).get("environment/Dockerfile")).not.toContain("apt-get");
  });
});
