// #468: the cause staff set on a benchmark task that cannot be used. The route that sets, changes and clears it, and
// the two downloads, which never carry it. The database and the sign-in are fakes; nothing reaches GitHub or Supabase.
// Emails, repos and task ids are made up.
import AdmZip from "adm-zip";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CONSENT_VERSION } from "@/lib/cse115a/consent";
import { CAUSE_ERRORS, CAUSE_WRITE_COLUMNS } from "@/lib/cse115a/benchmark/staffCause";
import { loadCourseSources } from "@/lib/cse115a/benchmark/loadCourseBenchmark";
import { POST as causePost } from "@/app/api/cse115a/instructor/courses/[slug]/benchmark/tasks/[id]/cause/route";
import { GET as jsonlGet } from "@/app/api/cse115a/instructor/courses/[slug]/benchmark.jsonl/route";
import { GET as harborGet } from "@/app/api/cse115a/instructor/courses/[slug]/benchmark-harbor.zip/route";

vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  missing: new Set<string>(),
  updates: [] as Array<{ table: string; values: Record<string, unknown>; where: Array<[string, unknown]> }>,
  selects: [] as Array<{ table: string; columns: string }>,
}));

function fakeDb() {
  return {
    from(table: string) {
      return {
        insert: () => { throw new Error("no inserts"); },
        upsert: () => { throw new Error("no upserts"); },
        delete: () => { throw new Error("no deletes"); },
        update(values: Record<string, unknown>) {
          const where: Array<[string, unknown]> = [];
          const query = {
            eq(column: string, value: unknown) { where.push([column, value]); return query; },
            then(resolve: (value: { error: unknown }) => unknown) {
              state.updates.push({ table, values, where });
              for (const row of state.tables[table] ?? []) if (where.every(([column, value]) => row[column] === value)) Object.assign(row, values);
              return Promise.resolve({ error: null }).then(resolve);
            },
          };
          return query;
        },
        select(columns: string) {
          state.selects.push({ table, columns });
          const filters: Array<(row: Record<string, unknown>) => boolean> = [];
          let window: [number, number] | null = null;
          const query = {
            eq(column: string, value: unknown) { filters.push((row) => row[column] === value); return query; },
            is(column: string, value: null) { filters.push((row) => (row[column] ?? null) === value); return query; },
            in(column: string, values: unknown[]) { filters.push((row) => values.includes(row[column])); return query; },
            order() { return query; },
            limit() { return query; },
            range(from: number, to: number) { window = [from, to]; return query; },
            then(resolve: (value: { data: unknown[] | null; error: unknown }) => unknown) {
              const absent = columns.split(",").find((column) => state.missing.has(column));
              if (absent) return Promise.resolve({ data: null, error: { message: `column ${table}.${absent} does not exist` } }).then(resolve);
              let rows = (state.tables[table] ?? []).filter((row) => filters.every((filter) => filter(row)));
              if (window) rows = rows.slice(window[0], window[1] + 1);
              const pick = (row: Record<string, unknown>) => columns === "*" ? { ...row } : Object.fromEntries(columns.split(",").map((column) => [column, row[column] ?? null]));
              return Promise.resolve({ data: rows.map(pick), error: null }).then(resolve);
            },
          };
          return query;
        },
      };
    },
  };
}

vi.mock("@/lib/supabase/server", () => ({ isSupabaseConfigured: () => true, getSupabase: () => fakeDb() }));
vi.mock("@/lib/cse115a/instructorApi", () => ({
  guardCourse: async () => ({ identity: { userId: "staff-1", email: "ta-one@ucsc.edu", githubLogin: null }, course: { id: "course-1", slug: "cse115a-ex" } }),
}));

const NOW = "2026-11-29T09:00:00.000Z";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  state.missing = new Set();
  state.updates = [];
  state.selects = [];
  state.tables = {
    cse_benchmark_task_sources: [
      { id: "src-c", course_id: "course-1", instance_id: "kettle-co__kettle-app-US-1-T-1", user_id: "u-ann", assignment_submission_id: "sub-1", task_slot: 1, validation_status: "candidate", flags: ["no_test_patch"], created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", staff_cause: null, staff_cause_note: null, staff_cause_by: null, staff_cause_at: null },
      { id: "src-v", course_id: "course-1", instance_id: "kettle-co__kettle-app-US-1-T-2", user_id: "u-ann", assignment_submission_id: "sub-1", task_slot: 2, validation_status: "validated", flags: [], created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", staff_cause: null, staff_cause_note: null, staff_cause_by: null, staff_cause_at: null },
      { id: "src-other", course_id: "course-2", instance_id: "other__other-US-0-T-1", user_id: "u-zed", assignment_submission_id: "sub-9", task_slot: 1, validation_status: "candidate", flags: [], created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", staff_cause: null },
    ],
    cse_research_consent: [{ course_id: "course-1", user_id: "u-ann", consented: true, consent_version: CONSENT_VERSION }],
    cse_benchmark_tasks: [],
  };
});

const post = (id: string, body: unknown) => causePost(
  new Request(`http://localhost/api/cse115a/instructor/courses/cse115a-ex/benchmark/tasks/${id}/cause`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }),
  { params: Promise.resolve({ slug: "cse115a-ex", id }) },
);
const source = (id: string) => state.tables.cse_benchmark_task_sources!.find((row) => row.id === id)!;

describe("the cause route (#468)", () => {
  it("sets a cause with its note, who and when, and writes the four cause columns only", async () => {
    const response = await post("src-c", { cause: "manual_tests_only", note: "  Tested in the browser by hand.  " });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ cause: { key: "manual_tests_only", note: "Tested in the browser by hand.", by: "ta-one@ucsc.edu", at: NOW } });
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]!.table).toBe("cse_benchmark_task_sources");
    expect(Object.keys(state.updates[0]!.values).sort()).toEqual([...CAUSE_WRITE_COLUMNS].sort());
    expect(state.updates[0]!.where).toEqual([["id", "src-c"], ["course_id", "course-1"]]);
    // Nothing else on the row changed: not the status, the flags or updated_at.
    expect(source("src-c")).toMatchObject({ validation_status: "candidate", flags: ["no_test_patch"], updated_at: "2026-11-01T00:00:00Z", staff_cause: "manual_tests_only" });
  });

  it("changes a cause, and an empty note is stored as none", async () => {
    await post("src-c", { cause: "other", note: "First look." });
    const response = await post("src-c", { cause: "outside_pr", note: "   " });
    expect(response.status).toBe(200);
    expect((await response.json() as { cause: unknown }).cause).toEqual({ key: "outside_pr", note: null, by: "ta-one@ucsc.edu", at: NOW });
    expect(source("src-c")).toMatchObject({ staff_cause: "outside_pr", staff_cause_note: null });
  });

  it("Not set clears all four columns", async () => {
    await post("src-c", { cause: "waiting_on_student", note: "Asked on Slack." });
    const response = await post("src-c", { cause: null, note: "ignored" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ cause: null });
    expect(source("src-c")).toMatchObject({ staff_cause: null, staff_cause_note: null, staff_cause_by: null, staff_cause_at: null });
  });

  it("refuses a task of another course, and one that does not exist, writing nothing", async () => {
    for (const id of ["src-other", "nope"]) {
      const response = await post(id, { cause: "other" });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: CAUSE_ERRORS.notFound });
    }
    expect(state.updates).toEqual([]);
  });

  it("refuses a validated task", async () => {
    const response = await post("src-v", { cause: "other" });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: CAUSE_ERRORS.validated });
    expect(state.updates).toEqual([]);
  });

  it("refuses an unknown key, a note that is not text, a note over 200 characters, and a body that is not JSON", async () => {
    expect((await post("src-c", { cause: "made_up" })).status).toBe(400);
    expect((await post("src-c", { cause: "other", note: 5 })).status).toBe(400);
    const long = await post("src-c", { cause: "other", note: "x".repeat(201) });
    expect(long.status).toBe(400);
    expect(await long.json()).toEqual({ error: "The note can be at most 200 characters." });
    expect((await post("src-c", { cause: "other", note: "x".repeat(200) })).status).toBe(200);
    const notJson = await post("src-c", "not json");
    expect(notJson.status).toBe(400);
    expect(await notJson.json()).toEqual({ error: "Send the reason as JSON." });
    expect(state.updates).toHaveLength(1);
  });

  it("says the migration is not applied when the columns are missing, writing nothing", async () => {
    state.missing = new Set(["staff_cause", "staff_cause_note", "staff_cause_by", "staff_cause_at"]);
    const response = await post("src-c", { cause: "other" });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: CAUSE_ERRORS.notReady });
    expect(state.updates).toEqual([]);
  });
});

describe("the route's messages say \"reason\", never \"cause\" (#470)", () => {
  it("no message the route sends back contains \"cause\" in any letter case", async () => {
    for (const message of Object.values(CAUSE_ERRORS)) expect(message).not.toMatch(/cause/i);
    expect(CAUSE_ERRORS).toMatchObject({
      notReady: "The reason columns are not in the database yet. Apply the migration first.",
      validated: "A validated task takes no reason.",
      unknownKey: "That is not one of the reasons.",
      failed: "Could not save the reason.",
    });
    // Each refusal as the route sends it: not JSON, an unknown key, a long note, another course, a validated task, no columns.
    const bodies: unknown[] = [];
    for (const [id, body] of [["src-c", "not json"], ["src-c", { cause: "made_up" }], ["src-c", { cause: "other", note: 5 }], ["src-c", { cause: "other", note: "x".repeat(201) }], ["nope", { cause: "other" }], ["src-v", { cause: "other" }]] as const) {
      const response = await post(id, body);
      expect(response.status).toBeGreaterThanOrEqual(400);
      bodies.push(await response.json());
    }
    state.missing = new Set(["staff_cause", "staff_cause_note", "staff_cause_by", "staff_cause_at"]);
    bodies.push(await (await post("src-c", { cause: "other" })).json());
    for (const body of bodies) expect(JSON.stringify(body)).not.toMatch(/cause/i);
    expect(state.updates).toEqual([]);
  });
});

describe("the downloads never carry the cause (#468)", () => {
  beforeEach(() => {
    Object.assign(source("src-v"), { staff_cause: "other", staff_cause_note: "SECRET_CAUSE_NOTE", staff_cause_by: "ta-one@ucsc.edu", staff_cause_at: "2026-11-28T10:00:00Z" });
    state.tables.cse_benchmark_tasks = [{
      instance_id: "kettle-co__kettle-app-US-1-T-2", repo: "kettle-co/kettle-app", base_commit: "a".repeat(40), environment_setup_commit: "a".repeat(40),
      problem_statement: "# Kettle\n", patch: "diff --git a/src/k.ts b/src/k.ts\n--- a/src/k.ts\n+++ b/src/k.ts\n@@ -1 +1 @@\n-a\n+b\n",
      test_patch: "diff --git a/test/k.test.ts b/test/k.test.ts\n--- a/test/k.test.ts\n+++ b/test/k.test.ts\n@@ -1 +1 @@\n-a\n+b\n",
      FAIL_TO_PASS: ["test/k.test.ts::boils"], PASS_TO_PASS: [], version: "1", created_at: "2026-11-01T00:00:00Z", hints_text: "",
      image: "node:24", eval_script: "npx vitest run", log_parser: "vitest", validation_detail: null, harbor_env: null, repo_metrics: null,
    }];
  });

  it("the sources the downloads read select no cause column", async () => {
    await loadCourseSources(fakeDb() as never, "course-1");
    const reads = state.selects.filter((call) => call.table === "cse_benchmark_task_sources");
    expect(reads.length).toBeGreaterThan(0);
    for (const call of reads) expect(call.columns).not.toMatch(/staff_cause/);
  });

  it("the JSONL download and the Harbor download hold no cause, note, who or when", async () => {
    const params = { params: Promise.resolve({ slug: "cse115a-ex" }) };
    const jsonl = await jsonlGet(new Request("http://localhost/x.jsonl?validated=1"), params);
    expect(jsonl.status).toBe(200);
    const text = await jsonl.text();
    expect(text).toContain("kettle-co__kettle-app-US-1-T-2");
    const harbor = await harborGet(new Request("http://localhost/x.zip"), params);
    expect(harbor.status).toBe(200);
    const zip = new AdmZip(Buffer.from(await harbor.arrayBuffer()));
    const zipped = zip.getEntries().map((entry) => `${entry.entryName}\n${entry.getData().toString("utf8")}`).join("\n");
    for (const body of [text, zipped]) {
      for (const marker of ["staff_cause", "SECRET_CAUSE_NOTE", "ta-one@ucsc.edu", "2026-11-28"]) expect(body).not.toContain(marker);
    }
  });
});
