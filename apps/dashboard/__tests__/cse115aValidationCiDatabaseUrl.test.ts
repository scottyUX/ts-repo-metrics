// A CI test job that sets its own DATABASE_URL and has no database service: the run gets that
// value instead of the Postgres placeholder (#462). Repositories here are made up.

import { describe, expect, it } from "vitest";
import { CONTAINER_ENV, detectEnvironment, type Environment } from "@/lib/cse115a/benchmark/validation/environment";
import { buildHarborTask, harborEnvFrom } from "@/lib/cse115a/benchmark/validation/harbor";
import type { TaskRow } from "@/lib/cse115a/benchmark/validation/validateTask";

const repo = (files: Record<string, string>) => async (path: string) => files[path] ?? null;
const PLACEHOLDER = CONTAINER_ENV.DATABASE_URL;

/** A FastAPI-style backend whose settings default to SQLite and whose CI job points the tests at an in-memory one. */
const backendJob = (env: string, stepEnv = "", workflowEnv = "") => `name: CI
on: [push]
${workflowEnv}jobs:
  backend:
    runs-on: ubuntu-24.04
    defaults:
      run:
        working-directory: backend
${env}    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: '3.12'
      - run: python -m pip install -r requirements.txt
      - name: Run backend tests
        run: python -m pytest -q
${stepEnv}`;

const JOB_ENV = "    env:\n      DATABASE_URL: 'sqlite:///:memory:'\n      SECRET_KEY: ci-only\n";

async function detectPython(workflow: string, extra: Record<string, string> = {}): Promise<Environment> {
  const files = { "backend/requirements.txt": "fastapi\nsqlalchemy\n", ".github/workflows/ci.yml": workflow, ...extra };
  const env = await detectEnvironment({ testFiles: ["backend/tests/test_recipes.py"], read: repo(files), workflowFiles: [".github/workflows/ci.yml"] });
  if (!env.supported) throw new Error(env.detail);
  return env;
}

describe("DATABASE_URL from the CI test job", () => {
  it("uses the job's own DATABASE_URL instead of the placeholder when the job has no service", async () => {
    const env = await detectPython(backendJob(JOB_ENV));
    expect(env.env.DATABASE_URL).toBe("sqlite:///:memory:");
    expect(env.services).toEqual([]);
    expect(env.dockerfile).toContain("# DATABASE_URL from CI\nENV DATABASE_URL=sqlite:///:memory:\n");
    expect(env.dockerfile).not.toContain(PLACEHOLDER);
  });

  it("takes the test step's env over the job's, and the workflow's when the job sets none", async () => {
    const step = "        env:\n          DATABASE_URL: sqlite:///./step.db\n";
    expect((await detectPython(backendJob(JOB_ENV, step))).env.DATABASE_URL).toBe("sqlite:///./step.db");
    const workflow = "env:\n  DATABASE_URL: sqlite:///./workflow.db\n";
    expect((await detectPython(backendJob("", "", workflow))).env.DATABASE_URL).toBe("sqlite:///./workflow.db");
  });

  it("resolves ${{ env.NAME }} from the job and workflow env", async () => {
    const env = "    env:\n      DB_FILE: ci.db\n      DATABASE_URL: sqlite:///./${{ env.DB_FILE }}\n";
    expect((await detectPython(backendJob(env))).env.DATABASE_URL).toBe("sqlite:///./ci.db");
  });

  it("leaves the rest of the container variables as they were", async () => {
    const env = await detectPython(backendJob(JOB_ENV));
    const before = (await detectPython(backendJob(""))).env;
    expect(env.env).toEqual({ ...before, DATABASE_URL: "sqlite:///:memory:" });
  });

  it("puts CI's value in the Harbor recipe and its Dockerfile", async () => {
    const env = await detectPython(backendJob(JOB_ENV));
    const recipe = harborEnvFrom(env);
    expect(recipe.env.DATABASE_URL).toBe("sqlite:///:memory:");
    const row: TaskRow = {
      instance_id: "example-org__recipe-box-1", repo: "example-org/recipe-box", base_commit: "0123456789abcdef0123456789abcdef01234567",
      patch: "", test_patch: "", FAIL_TO_PASS: [], PASS_TO_PASS: [],
    };
    const dockerfile = buildHarborTask({ row, env: recipe, source: { kind: "github" } }).get("environment/Dockerfile")!;
    expect(dockerfile).toContain("ENV DATABASE_URL=sqlite:///:memory:");
    expect(dockerfile).not.toContain(PLACEHOLDER);
  });

  it("works the same for a JavaScript suite (a Prisma SQLite file)", async () => {
    const workflow = `on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    env:
      DATABASE_URL: file:./test.db
    steps:
      - uses: actions/checkout@v4
      - run: npm ci
      - run: npm test
`;
    const files = {
      "package.json": JSON.stringify({ scripts: { test: "vitest run" }, devDependencies: { vitest: "3", prisma: "6" } }),
      "package-lock.json": "{}",
      ".github/workflows/ci.yml": workflow,
    };
    const env = await detectEnvironment({ testFiles: ["tests/notes.test.ts"], read: repo(files), workflowFiles: [".github/workflows/ci.yml"] });
    expect(env.supported && env.env.DATABASE_URL).toBe("file:./test.db");
  });
});

describe("DATABASE_URL: what stays as it was", () => {
  it("keeps the placeholder when CI's value is a secret or other expression", async () => {
    const env = "    env:\n      DATABASE_URL: ${{ secrets.DATABASE_URL }}\n";
    expect((await detectPython(backendJob(env))).env.DATABASE_URL).toBe(PLACEHOLDER);
  });

  it("keeps the placeholder when CI sets no DATABASE_URL", async () => {
    expect((await detectPython(backendJob(""))).env.DATABASE_URL).toBe(PLACEHOLDER);
  });

  it("keeps the placeholder when the job that sets it does not run this suite", async () => {
    const workflow = `on: [push]
jobs:
  web:
    runs-on: ubuntu-latest
    env:
      DATABASE_URL: sqlite:///./web.db
    defaults:
      run:
        working-directory: frontend
    steps:
      - run: npm ci
      - run: npm test
`;
    expect((await detectPython(workflow)).env.DATABASE_URL).toBe(PLACEHOLDER);
  });

  it("keeps the service's URL when the job has a Postgres service", async () => {
    const env = `    services:
      db:
        image: postgres:16
        env:
          POSTGRES_USER: app
          POSTGRES_PASSWORD: app
          POSTGRES_DB: app_test
    env:
      DATABASE_URL: postgresql://app:app@localhost:5432/app_test
`;
    const detected = await detectPython(backendJob(env));
    expect(detected.services).toHaveLength(1);
    expect(detected.env.DATABASE_URL).toBe("postgresql://app:app@db:5432/app_test");
  });
});

describe("DATABASE_URL: a job with a service the validator does not start", () => {
  it("keeps the placeholder when the job's only service is not Postgres", async () => {
    const env = "    services:\n      db:\n        image: mysql:8\n    env:\n      DATABASE_URL: mysql://root@localhost:3306/app\n";
    const detected = await detectPython(backendJob(env));
    expect(detected.services).toEqual([]);
    expect(detected.env.DATABASE_URL).toBe(PLACEHOLDER);
  });
});
