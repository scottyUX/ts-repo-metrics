// #444 and #445: the staff Benchmark page's summary of validation results and its table of every current task, with
// the two staff routes behind them; #449: the Consented column and counts, Sprint wording, heading help, the two
// benchmark columns, and the opened row's grade by box and Repo Metrics scores; #452: the tasks behind each count in
// the box, the last-run flag, three consent values, the new headings and column order, and "Tests and criteria" in
// the opened row; #454: the box compact again (no "Who can fix it"), and "Coverage" without "(experimental)".
// The database and the sign-in are fakes;
// nothing reaches GitHub or Supabase. Names, emails, repos, PR numbers, task ids and reports are made up.
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  sectionItems, taskFileCounts, taskFileText, wordCount, untestedNote, runTimeText, CAUSE_NOTE_MAX, causeLines, causeShort, CAUSES, shortTeamName, TEAM_NAME_MAX, teamOptions, causeSplit, isCauseKey, matchesCause, showsCauseControl,
  ATTEMPT_FLAG_PREFIX, changedByStaffLines, consentCell, countSplit, coverageFileLine, coverageNotes, matchesPeople, taskListLine, taskListRows, type CoverageDetail, type StatusKey, consentCounts, coverageCell, DEFAULT_FILTERS, FLAG_TEXT, flagText, goldCell, gradeBoxes, gradeBoxLines, gradeCell,
  matchesFilters, nextTaskSort, REASON_FLAG_PREFIX, REASON_RESULT, repoCell, reportDateText, RESULTS, sortTaskRows, staffChangeLines, statusCell, statusHelpLines,
  statusKey, summarize, TASK_SORT_KEYS, TASK_TABLE_TEXT, taskCell, visibleRows, withStatus,
  type Filters, type GradeBox, type TaskDetail, type TaskGrade, type TaskTableRow,
} from "@/lib/cse115a/benchmark/taskTable";
import { buildOverviewScoreStrip } from "@/lib/buildOverviewCards";
import { CONSENT_VERSION } from "@/lib/cse115a/consent";
import { staffRule, tileCounts } from "@/lib/cse115a/benchmark/loadCourseBenchmark";
import { CAUSE_ERRORS } from "@/lib/cse115a/benchmark/staffCause";
import { coverageDetail, REPORT_SCORE_IDS, reportScores, TASK_TABLE_CONSENT_COLUMNS, TASK_TABLE_TABLES } from "@/lib/cse115a/benchmark/loadTaskTable";
import type { RepoReport } from "@/lib/reportTypes";
import { ATTEMPT_FLAG_PREFIX as WRITEBACK_ATTEMPT_PREFIX, REASON_FLAG_PREFIX as WRITEBACK_REASON_PREFIX } from "@/lib/cse115a/benchmark/validation/writeback";
import { ATTEMPT_REASONS } from "@/lib/cse115a/benchmark/validation/attempts";
import { noCodeFromFlags } from "@/lib/cse115a/noCodePr";
import { TASK_POINTS } from "@/lib/cse115a/rubric";
import { CauseSectionView, COLUMNS, GradeSection, Header, OpenedRow, ScoresSection, StatusHelp, SummaryBoxView, TaskCells, TaskDetailView, TaskFilters, TestsSection } from "@/components/cse115a/instructor/BenchmarkTaskTable";
import { HelpTip, HelpTipView, nextTipOpen, tipPosition, type TipEvent } from "@/components/cse115a/instructor/HelpTip";
import { GET as listGet } from "@/app/api/cse115a/instructor/courses/[slug]/benchmark/tasks/route";
import { GET as detailGet } from "@/app/api/cse115a/instructor/courses/[slug]/benchmark/tasks/[id]/route";
import { GET as tilesGet } from "@/app/api/cse115a/instructor/courses/[slug]/benchmark/route";

vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({
  guard: "staff" as "staff" | "forbidden" | "signed-out",
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  fail: new Set<string>(),
  calls: [] as Array<{ table: string; columns: string }>,
  writes: 0,
  /** Columns the database does not have yet (a migration not applied): a select naming one fails as PostgREST does. */
  missing: new Set<string>(),
}));

/** Picks `a,b,alias:x->y->>z` from a row like PostgREST does. */
function project(row: Record<string, unknown>, columns: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const column of columns.split(",")) {
    const [alias, path] = column.includes(":") ? column.split(":") as [string, string] : [column, column];
    const parts = path.split(/->>?/);
    let value: unknown = row[parts[0]!];
    for (const part of parts.slice(1)) {
      value = value === null || value === undefined ? undefined : (value as Record<string, unknown>)[/^\d+$/.test(part) ? Number(part) : part];
    }
    out[alias] = value ?? null;
  }
  return out;
}

function fakeDb() {
  return {
    from(table: string) {
      const refuse = () => { state.writes++; throw new Error("the task table routes must not write"); };
      return {
        insert: refuse, update: refuse, upsert: refuse, delete: refuse,
        select(columns: string) {
          state.calls.push({ table, columns });
          const filters: Array<(row: Record<string, unknown>) => boolean> = [];
          let window: [number, number] | null = null;
          const query = {
            eq(column: string, value: unknown) { filters.push((row) => row[column] === value); return query; },
            is(column: string, value: null) { filters.push((row) => (row[column] ?? null) === value); return query; },
            in(column: string, values: unknown[]) { filters.push((row) => values.includes(row[column])); return query; },
            order() { return query; },
            range(from: number, to: number) { window = [from, to]; return query; },
            then(resolve: (value: { data: unknown[] | null; error: unknown }) => unknown) {
              if (state.fail.has(table)) return Promise.resolve({ data: null, error: { message: "down" } }).then(resolve);
              const absent = columns.split(",").map((column) => column.split(":").pop()!.split(/->/)[0]!).find((column) => state.missing.has(column));
              if (absent) return Promise.resolve({ data: null, error: { message: `column ${table}.${absent} does not exist` } }).then(resolve);
              let rows = (state.tables[table] ?? []).filter((row) => filters.every((filter) => filter(row)));
              if (window) rows = rows.slice(window[0], window[1] + 1);
              return Promise.resolve({ data: rows.map((row) => project(row, columns)), error: null }).then(resolve);
            },
          };
          return query;
        },
      };
    },
  };
}

vi.mock("@/lib/supabase/server", () => ({ isSupabaseConfigured: () => true, getSupabase: () => fakeDb() }));
vi.mock("@/lib/cse115a/instructorApi", async () => {
  const { NextResponse } = await import("next/server");
  return {
    guardCourse: async () => state.guard === "staff"
      ? { identity: { userId: "staff-1" }, course: { id: "course-1", slug: "CSE115A-EX", assignment_count: 5 } }
      : { response: NextResponse.json({ error: state.guard === "forbidden" ? "You are not on this course's staff." : "Sign in with UCSC Google." }, { status: state.guard === "forbidden" ? 403 : 401 }) },
  };
});

// ---- Fixtures ----

const snapshotTask = (slot: number, taskId: string, title: string, repo: string, extra: Record<string, unknown> = {}) => ({
  slot, taskId, repoFullName: repo, spec: { title }, prNumber: 9, diff: "diff --git a/x b/x\n+SECRET_DIFF\n", ...extra,
});

const CHOICE = { prNumber: 12, prUrl: "https://github.com/kettle-co/kettle-app/pull/12", chosenBy: "ta-one@ucsc.edu", chosenAt: "2026-11-20T18:00:00Z", reason: "The code was merged in PR #12.", replacedPrNumber: 9, before: { prNumber: 9, taskFilePr: null, files: ["docs/tasks/x.md"] } };
const EXTRAS = [
  { prNumber: 14, title: "More kettle code", addedBy: "ta-one@ucsc.edu", addedAt: "2026-11-21T10:00:00Z", reason: "Part of the timer.", diff: "diff --git a/y b/y\n+EXTRA_DIFF\n" },
  { prNumber: 15, title: "Timer fix", addedBy: "prof-x@ucsc.edu", addedAt: "2026-11-22T10:00:00Z", reason: "", diff: "" },
];

const BOX_NAMES = ["Scope", "Specs", "Acceptance criteria", "Test quality", "Tests pass", "Process"];
const BOX_POINTS = [1, 2, 2, 2, 2, 1];
/** The AI's stored rubric, with a rationale and quote the routes must never send. */
const aiRubric = (awarded: Array<number | null>) => BOX_NAMES.map((name, index) => ({ name, points: BOX_POINTS[index], level: null, awarded: awarded[index], rationale: "SECRET_RATIONALE", evidenceQuotes: ["SECRET_QUOTE"], needsReview: false, source: "llm" }));
/** The instructor's edited rubric, stored in a different order from the rubric's. */
const editedRubric = (awarded: number[]) => BOX_NAMES.map((name, index) => ({ name, points: BOX_POINTS[index], awarded: awarded[index], note: "SECRET_NOTE" })).reverse();

/** A made-up stored Repo Metrics report: enough for the score strip, plus a part the route must never send. */
const REPORT = {
  filesAnalyzed: 12, source: { type: "github" }, analysis_timestamp: "2026-11-12T08:00:00Z", perFile: ["BIG"],
  git: { totalCommits: 12, commitsPerWeek: 2 }, profile: { testFiles: 3 }, complexity: { highComplexityFunctions: 2 }, duplication: { percentage: 1.5 },
};

function seed() {
  state.tables = {
    cse_course_memberships: [
      { course_id: "course-1", user_id: "u-ann", ucsc_email: "ann.example@ucsc.edu" },
      { course_id: "course-1", user_id: "u-bo", ucsc_email: "bo.example@ucsc.edu" },
      { course_id: "course-1", user_id: "u-ta", ucsc_email: "ta-one@ucsc.edu" },
      { course_id: "course-2", user_id: "u-zed", ucsc_email: "zed.example@ucsc.edu" },
    ],
    cse_course_roles: [{ course_id: "course-1", email: "ta-one@ucsc.edu", role: "ta" }],
    // Ann: a yes to the current wording (counts). Bo: a yes to an older wording (does not). The TA: no answer.
    cse_research_consent: [
      { course_id: "course-1", user_id: "u-ann", consented: true, consent_version: CONSENT_VERSION },
      { course_id: "course-1", user_id: "u-bo", consented: true, consent_version: "2026-09-01" },
      { course_id: "course-2", user_id: "u-zed", consented: true, consent_version: CONSENT_VERSION },
    ],
    cse_assignment_submissions: [
      { id: "sub-ann-1", course_id: "course-1", user_id: "u-ann", assignment_number: 1, submitted_at: "2026-11-10T00:00:00Z", superseded_at: null,
        snapshot: { tasks: [
          snapshotTask(1, "US-1-T-1", "Kettle alarm", "kettle-co/kettle-app", { workPrChoice: CHOICE, taskFilePr: { number: 9, url: "u", mergeSha: "m" }, extraCodePrs: EXTRAS }),
          snapshotTask(2, "US-1-T-2", "Boil timer", "kettle-co/kettle-app"),
        ] } },
      // An older attempt, unlocked and submitted again: left out.
      { id: "sub-ann-0", course_id: "course-1", user_id: "u-ann", assignment_number: 1, submitted_at: "2026-11-01T00:00:00Z", superseded_at: "2026-11-09T00:00:00Z",
        snapshot: { tasks: [snapshotTask(1, "US-1-T-1", "Kettle alarm", "kettle-co/kettle-app")] } },
      { id: "sub-bo-2", course_id: "course-1", user_id: "u-bo", assignment_number: 2, submitted_at: "2026-11-15T00:00:00Z", superseded_at: null,
        snapshot: { tasks: [snapshotTask(1, "US-2-T-1", "Teapot API", "teapot-co/teapot"), snapshotTask(3, "US-2-T-3", "Cosy cover", "teapot-co/teapot")] } },
      { id: "sub-ta-2", course_id: "course-1", user_id: "u-ta", assignment_number: 2, submitted_at: "2026-11-16T00:00:00Z", superseded_at: null,
        snapshot: { tasks: [snapshotTask(1, "US-9-T-1", "Staff trial", "teapot-co/teapot")] } },
      { id: "sub-zed", course_id: "course-2", user_id: "u-zed", assignment_number: 1, submitted_at: "2026-11-15T00:00:00Z", superseded_at: null, snapshot: { tasks: [snapshotTask(1, "US-0-T-1", "Other course", "other/other")] } },
    ],
    cse_benchmark_task_sources: [
      { id: "src-1", course_id: "course-1", instance_id: "kettle-co__kettle-app-US-1-T-1", user_id: "u-ann", assignment_submission_id: "sub-ann-1", task_slot: 1, validation_status: "validated", flags: ["work_pr_chosen_by_staff", "extra_code_prs", "untested_files"] },
      { id: "src-2", course_id: "course-1", instance_id: "kettle-co__kettle-app-US-1-T-2", user_id: "u-ann", assignment_submission_id: "sub-ann-1", task_slot: 2, validation_status: "rejected", flags: ["validation_reason:regressions"] },
      { id: "src-old", course_id: "course-1", instance_id: "kettle-co__kettle-app-US-1-T-1", user_id: "u-ann", assignment_submission_id: "sub-ann-0", task_slot: 1, validation_status: "candidate", flags: [] },
      { id: "src-3", course_id: "course-1", instance_id: "teapot-co__teapot-US-2-T-1", user_id: "u-bo", assignment_submission_id: "sub-bo-2", task_slot: 1, validation_status: "candidate", flags: ["task_files_dropped", "no_source_patch", "no_test_patch"] },
      { id: "src-4", course_id: "course-1", instance_id: "teapot-co__teapot-US-2-T-3", user_id: "u-bo", assignment_submission_id: "sub-bo-2", task_slot: 3, validation_status: "candidate", flags: ["no_test_patch"] },
      { id: "src-5", course_id: "course-1", instance_id: "teapot-co__teapot-US-9-T-1", user_id: "u-ta", assignment_submission_id: "sub-ta-2", task_slot: 1, validation_status: "candidate", flags: ["mystery_flag"] },
      { id: "src-z", course_id: "course-2", instance_id: "other__other-US-0-T-1", user_id: "u-zed", assignment_submission_id: "sub-zed", task_slot: 1, validation_status: "validated", flags: [] },
    ],
    cse_benchmark_tasks: [
      { instance_id: "kettle-co__kettle-app-US-1-T-1", problem_statement: "# Kettle alarm\n\nThe kettle **beeps**.", patch: "diff --git a/src/kettle.ts b/src/kettle.ts\n+beep()\n".repeat(200), test_patch: "diff --git a/test/kettle.test.ts b/test/kettle.test.ts\n+it('beeps')\n",
        FAIL_TO_PASS: ["test/kettle.test.ts > beeps", "test/kettle.test.ts > stops"], PASS_TO_PASS: ["a", "b", "c"],
        validation_detail: { fix_coverage: { status: "measured", files: [], lines_covered: 9, lines_executable: 12 }, untested_files: ["src/timer.ts", "src/led.ts"], untested_files_source: "coverage", repo_source: "snapshot", validated_at: "2026-11-18T09:30:00Z" },
        harbor_env: { gold: { status: "passed" } }, repo_metrics: REPORT },
      // A stored report the score rule cannot read (a duplication share that is not a number).
      { instance_id: "kettle-co__kettle-app-US-1-T-2", problem_statement: "Boil", patch: "p", test_patch: "t", FAIL_TO_PASS: ["x"], PASS_TO_PASS: [],
        validation_detail: null, harbor_env: { gold: { status: "failed" } }, repo_metrics: { filesAnalyzed: 3, source: { type: "github" }, duplication: { percentage: "lots" } } },
      { instance_id: "teapot-co__teapot-US-2-T-1", problem_statement: "Teapot", patch: "", test_patch: "", FAIL_TO_PASS: [], PASS_TO_PASS: [], validation_detail: null, harbor_env: null, repo_metrics: null },
      { instance_id: "teapot-co__teapot-US-2-T-3", problem_statement: "Cover", patch: "c", test_patch: "", FAIL_TO_PASS: [], PASS_TO_PASS: [],
        validation_detail: { fix_coverage: { status: "partial", lines_covered: 1, lines_executable: 4 }, untested_files: [] }, harbor_env: { gold: { status: "skipped" } }, repo_metrics: { filesAnalyzed: 0, source: { type: "github" }, analysis_timestamp: "2026-10-30T23:59:00Z" } },
      { instance_id: "teapot-co__teapot-US-9-T-1", problem_statement: "", patch: "s", test_patch: "t", FAIL_TO_PASS: ["s1"], PASS_TO_PASS: [], validation_detail: null, harbor_env: null, repo_metrics: null },
      { instance_id: "other__other-US-0-T-1", problem_statement: "x", patch: "x", test_patch: "x", FAIL_TO_PASS: [], PASS_TO_PASS: [], validation_detail: null, harbor_env: null, repo_metrics: null },
    ],
    cse_task_grades: [
      { assignment_submission_id: "sub-ann-1", task_slot: 1, agent_total: 7, instructor_total: 8.5, released_at: "2026-11-19T00:00:00Z",
        rubric: aiRubric([1, 1, 1, 1, 2, 1]), instructor_rubric: editedRubric([1, 2, 1.5, 2, 1, 1]), instructor_notes: "SECRET_NOTE" },
      { assignment_submission_id: "sub-ann-1", task_slot: 2, agent_total: "6.5", instructor_total: null, released_at: null,
        rubric: aiRubric([1, 1.5, 2, null, 1, 1]), instructor_rubric: null },
      { assignment_submission_id: "sub-ann-0", task_slot: 1, agent_total: 2, instructor_total: null, released_at: null, rubric: aiRubric([0, 0, 0, 0, 1, 1]), instructor_rubric: null },
    ],
  };
}

beforeEach(() => {
  state.guard = "staff";
  state.fail = new Set();
  state.calls = [];
  state.writes = 0;
  state.missing = new Set();
  seed();
});

const listRequest = () => listGet(new Request("http://localhost/api/cse115a/instructor/courses/CSE115A-EX/benchmark/tasks"), { params: Promise.resolve({ slug: "CSE115A-EX" }) });
const detailRequest = (id: string) => detailGet(new Request(`http://localhost/api/cse115a/instructor/courses/CSE115A-EX/benchmark/tasks/${id}`), { params: Promise.resolve({ slug: "CSE115A-EX", id }) });

async function listRows(): Promise<TaskTableRow[]> {
  const response = await listRequest();
  expect(response.status).toBe(200);
  return (await response.json() as { rows: TaskTableRow[] }).rows;
}

async function detail(id: string): Promise<TaskDetail> {
  const response = await detailRequest(id);
  expect(response.status).toBe(200);
  return (await response.json() as { task: TaskDetail }).task;
}

/** A row with every field, for the pure tests. */
function row(patch: Partial<TaskTableRow> = {}): TaskTableRow {
  return {
    id: "r", submissionId: "s", assignment: 1, slot: 1, team: "kettle-co/kettle-app", email: "ann.example@ucsc.edu", staff: false, consent: "not_yet", taskId: "US-1-T-1", title: "Kettle alarm",
    validationStatus: "candidate", flags: [], provingTests: 0, coverage: null, untestedFiles: 0, gold: null, grade: null, extraCodePrs: 0, hasReport: false, reportDate: null, cause: null, seconds: null, flaky: 0, removedTests: 0, untestedSource: null, taskFile: null,
    ...patch,
  };
}

/** Every key, at any depth, of a JSON value. */
function allKeys(value: unknown, keys: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((item) => allKeys(item, keys));
  else if (value && typeof value === "object") for (const [key, inner] of Object.entries(value)) { keys.push(key); allKeys(inner, keys); }
  return keys;
}

const ROW_KEYS = ["id", "submissionId", "assignment", "slot", "team", "email", "staff", "consent", "taskId", "title", "validationStatus", "flags", "provingTests", "coverage", "untestedFiles", "gold", "grade", "extraCodePrs", "hasReport", "reportDate", "cause", "seconds", "flaky", "removedTests", "untestedSource", "taskFile"].sort();

/** Walks a rendered element tree (function components called, hooks-free ones only; HelpTip is not) and returns every element. */
function elements(node: ReactNode, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) { node.forEach((item) => elements(item, out)); return out; }
  if (!isValidElement(node)) return out;
  out.push(node);
  const props = node.props as { children?: ReactNode };
  if (typeof node.type === "function" && node.type !== HelpTip) elements((node.type as (props: unknown) => ReactNode)(node.props), out);
  elements(props.children, out);
  return out;
}

/** Six boxes with the given points, for the pure tests. */
const boxes = (awarded: Array<number | null>): GradeBox[] => BOX_NAMES.map((name, index) => ({ name, points: BOX_POINTS[index]!, awarded: awarded[index]! }));
const grade = (total: number, released: boolean, awarded: Array<number | null> = [1, 2, 2, 2, 2, 1]): TaskGrade => ({ total, released, boxes: boxes(awarded) });

// ---- 1. Summary of validation results (#444) ----

describe("1. summary of validation results", () => {
  it("each rule gives its row, in first-match order", () => {
    expect(statusKey(row({ validationStatus: "validated", flags: ["no_test_patch", "task_files_dropped", "no_source_patch"] }))).toBe("validated");
    expect(statusKey(row({ validationStatus: "rejected", flags: ["task_files_dropped", "no_source_patch", "no_test_patch", "validation_reason:no_test_patch"] }))).toBe("no_tests");
    // #452: a rejection with no reason this page knows is "Another result".
    expect(statusKey(row({ validationStatus: "rejected", flags: [] }))).toBe("other");
    // The "no code" marker comes before "no tests" (a no-code PR also has no test patch).
    expect(statusKey(row({ flags: ["task_files_dropped", "no_source_patch", "no_test_patch"] }))).toBe("no_code");
    expect(statusKey(row({ flags: ["task_files_dropped", "no_source_patch", "no_test_patch", "diff_missing"] }))).toBe("no_tests");
    expect(statusKey(row({ flags: ["no_test_patch"] }))).toBe("no_tests");
    expect(statusKey(row({ flags: ["pr_holds_two_tasks"] }))).toBe("not_tried");
  });

  it("uses the same no-code rule as noCodePr.ts and the same reason prefix as write-back", () => {
    for (const flags of [["task_files_dropped", "no_source_patch", "no_test_patch"], ["task_files_dropped", "no_source_patch", "no_test_patch", "ai_tool_files_dropped"], ["no_test_patch"]]) {
      expect(statusKey(row({ flags })) === "no_code").toBe(noCodeFromFlags(flags));
    }
    expect(REASON_FLAG_PREFIX).toBe(WRITEBACK_REASON_PREFIX);
  });

  it("rows add up to the total, one line per reason, with plain words and an unknown reason by its name", () => {
    const rows = [
      row({ validationStatus: "validated" }), row({ validationStatus: "validated" }),
      row({ validationStatus: "rejected", flags: ["validation_reason:regressions"] }),
      row({ validationStatus: "rejected", flags: ["validation_reason:no_fail_to_pass"] }),
      row({ validationStatus: "rejected", flags: ["validation_reason:cosmic_rays"] }),
      row({ flags: ["task_files_dropped", "no_source_patch", "no_test_patch"] }),
      row({ flags: ["no_test_patch"] }),
      row(), row(),
    ];
    const { lines, total } = summarize(rows);
    expect(total).toBe(9);
    expect(lines.reduce((sum, line) => sum + line.count, 0)).toBe(total);
    // #452: the box's fixed order and labels; an unknown reason goes to "Another result" and its cell shows its name.
    expect(lines.map((line) => [line.label, line.count])).toEqual([
      ["Validated", 2], ["No tests in the PR", 1], ["No test proves the change", 1], ["The change breaks other tests", 1],
      ["No code in the submitted PR", 1], ["Not tried yet", 2], ["Another result", 1],
    ]);
    expect(statusCell(rows[4]!).label).toBe("Not accepted: cosmic_rays");
  });

  it("leaves older attempts out: the route's rows are current attempts only", async () => {
    const rows = await listRows();
    expect(rows.map((item) => item.id).sort()).toEqual(["src-1", "src-2", "src-3", "src-4", "src-5"]);
    expect(rows.some((item) => item.id === "src-old")).toBe(false);
    expect(summarize(rows).total).toBe(5);
    expect(TASK_TABLE_TEXT.summaryNote).toContain("Current attempts only");
  });

  it("\"Show in the table\" sets the table's status filter and keeps the others", () => {
    const filters: Filters = { ...DEFAULT_FILTERS, team: "kettle-co/kettle-app", search: "ann" };
    expect(withStatus(filters, "no_code")).toEqual({ ...filters, status: "no_code" });
    const picked: string[] = [];
    const rows = [row({ validationStatus: "validated" }), row({ flags: ["no_test_patch"] })];
    const buttons = elements(SummaryBoxView({ rows, people: "students", selected: "all", open: null, onToggle: () => {}, idBase: "b", onPick: (key) => picked.push(key) }))
      .filter((element) => element.type === "button" && (element.props as { children?: unknown }).children === TASK_TABLE_TEXT.showInTable);
    expect(buttons).toHaveLength(2);
    (buttons[1]!.props as { onClick: () => void }).onClick();
    expect(picked).toEqual(["no_tests"]);
    const next = withStatus(DEFAULT_FILTERS, picked[0] as "no_tests");
    expect(visibleRows(rows, next, null)).toEqual([rows[1]]);
  });

  it("renders the box with counts, labels and the total", () => {
    const markup = renderToStaticMarkup(createElement(SummaryBoxView, { rows: [row({ validationStatus: "validated" }), row()], people: "students", selected: "all", open: null, onToggle: () => {}, idBase: "b", onPick: () => {} }));
    expect(markup).toContain("Validation results");
    expect(markup).toContain("Not tried yet");
    expect(markup).toContain("Total: 2 tasks (students only)");
  });

  it("the tiles count students' current attempts like the box (#468, #470): one short line says so, and Validated and consented in place of Flagged", () => {
    const panel = readFileSync(path.resolve(__dirname, "../components/cse115a/instructor/BenchmarkPanel.tsx"), "utf8");
    expect(panel).toContain("[\"Captured tasks\", counts.sources], [\"Unique instances\", counts.instances], [\"Consented\", counts.consented]");
    expect(panel).toContain("[\"Validated and consented\", counts.validatedConsented]");
    expect(panel).not.toContain("Flagged");
    // #470: the line says what is counted, not why two numbers differ (they no longer do).
    expect(TASK_TABLE_TEXT.tilesNote).toBe("Counts students' current attempts only.");
    expect(panel).toContain("</dl>\n      <p className=\"-mt-3 text-xs text-muted-foreground\">{TASK_TABLE_TEXT.tilesNote}</p>");
  });
});

// ---- 2. The table (#445) ----

describe("2. table rows from the list route", () => {
  it("one row per current task across assignments, with team, student, staff tag, task and grade", async () => {
    const rows = await listRows();
    const byId = new Map(rows.map((item) => [item.id, item]));
    expect(new Set(rows.map((item) => item.assignment))).toEqual(new Set([1, 2]));
    const one = byId.get("src-1")!;
    expect(one).toMatchObject({ submissionId: "sub-ann-1", assignment: 1, slot: 1, team: "kettle-co/kettle-app", email: "ann.example@ucsc.edu", staff: false, taskId: "US-1-T-1", title: "Kettle alarm",
      validationStatus: "validated", provingTests: 2, coverage: { status: "measured", covered: 9, executable: 12 }, untestedFiles: 2, gold: "passed", grade: { total: 8.5, released: true }, extraCodePrs: 2, hasReport: true, reportDate: "2026-11-12T08:00:00Z" });
    // The instructor's points per box, read by name though stored in another order.
    expect(one.grade!.boxes).toEqual(boxes([1, 2, 1.5, 2, 1, 1]));
    expect(byId.get("src-2")).toMatchObject({ grade: { total: 6.5, released: false }, gold: "failed", coverage: null, hasReport: true, reportDate: null });
    expect(byId.get("src-2")!.grade!.boxes).toEqual(boxes([1, 1.5, 2, null, 1, 1]));
    expect(byId.get("src-3")).toMatchObject({ grade: null, hasReport: false, gold: null, team: "teapot-co/teapot" });
    // Task 3 sits at the snapshot's second position: matched by slot, not by position.
    expect(byId.get("src-4")).toMatchObject({ slot: 3, taskId: "US-2-T-3", title: "Cosy cover", gold: "skipped", coverage: { status: "partial", covered: 1, executable: 4 } });
    expect(byId.get("src-5")).toMatchObject({ email: "ta-one@ucsc.edu", staff: true });
  });

  it("holds no spec, no patch and no diff, and of consent only each row's yes or no; a new field fails this test", async () => {
    const response = await listRequest();
    const raw = await response.text();
    const body = JSON.parse(raw) as { rows: TaskTableRow[] };
    expect(Object.keys(body)).toEqual(["rows", "causeReady"]);
    for (const item of body.rows) expect(Object.keys(item).sort()).toEqual(ROW_KEYS);
    const keys = allKeys(body);
    // #449, #452: `consent` is the one consent field (yes, no or not yet); never its wording version or a date.
    for (const key of keys) expect(key).not.toMatch(/consent_version|consentVersion|consented|problem_statement|^patch$|test_patch|testPatch|exportable|download|rationale|note|updated_at|date_/i);
    for (const item of body.rows) expect(["yes", "no", "not_yet"]).toContain(item.consent);
    expect(keys.filter((key) => /consent/i.test(key)).every((key) => key === "consent")).toBe(true);
    for (const text of ["SECRET_DIFF", "EXTRA_DIFF", "beep()", "The kettle **beeps**", "BIG", "SECRET_RATIONALE", "SECRET_QUOTE", "SECRET_NOTE", "2026-09-01"]) expect(raw).not.toContain(text);
    // Reads consent once, three columns only, for this course; never selects the spec or the patches or the whole report.
    const consentCalls = state.calls.filter((call) => call.table === "cse_research_consent");
    expect(consentCalls.map((call) => call.columns)).toEqual(["user_id,consented,consent_version"]);
    expect(TASK_TABLE_CONSENT_COLUMNS).toBe("user_id,consented,consent_version");
    expect(TASK_TABLE_TABLES).toContain("cse_research_consent");
    expect(new Set(state.calls.map((call) => call.table))).toEqual(new Set(TASK_TABLE_TABLES));
    for (const call of state.calls) {
      for (const column of call.columns.split(",")) expect(column).not.toMatch(/^(problem_statement|patch|test_patch|repo_metrics|snapshot|validation_detail|harbor_env|rubric|instructor_rubric|instructor_notes)$/);
      expect(call.columns).not.toMatch(/->>?diff\b/);
    }
    expect(state.writes).toBe(0);
  });

  it("refuses a signed-in student and a signed-out visitor", async () => {
    state.guard = "forbidden";
    expect((await listRequest()).status).toBe(403);
    expect((await detailRequest("src-1")).status).toBe(403);
    state.guard = "signed-out";
    expect((await listRequest()).status).toBe(401);
    expect((await detailRequest("src-1")).status).toBe(401);
    expect(state.calls).toEqual([]);
  });

  it("a read error is a 500 with a message", async () => {
    state.fail.add("cse_task_grades");
    const response = await listRequest();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Could not load the tasks." });
  });
});

describe("2. each column's wording", () => {
  it("Status: validated with its proving tests, each candidate kind, rejected", () => {
    expect(statusCell(row({ validationStatus: "validated", provingTests: 3 }))).toEqual({ label: "Validated", detail: "3 proving tests", reason: null });
    expect(statusCell(row({ validationStatus: "validated", provingTests: 1 }))).toEqual({ label: "Validated", detail: "1 proving test", reason: null });
    expect(statusCell(row({ flags: ["task_files_dropped", "no_source_patch", "no_test_patch"] })).label).toBe("No code in the submitted PR");
    expect(statusCell(row({ flags: ["no_test_patch"] })).label).toBe("No tests in the PR");
    expect(statusCell(row()).label).toBe("Not tried yet");
    expect(statusCell(row({ validationStatus: "rejected", flags: ["validation_reason:env_unsupported"] }))).toEqual({ label: "Not accepted: repository type not supported", detail: null, reason: null });
    expect(statusCell(row({ flags: ["validation_attempt:env_error"] }))).toEqual({ label: "No result yet · last run: our run failed", detail: null, reason: null });
  });

  it("Coverage: measured, partly measured, not measured, and untested files", () => {
    expect(coverageCell(row({ coverage: { status: "measured", covered: 9, executable: 12 } }))).toEqual({ main: "75%", detail: "9 of 12 changed lines", untested: null });
    expect(coverageCell(row({ coverage: { status: "partial", covered: 1, executable: 4 }, untestedFiles: 1 }))).toEqual({ main: "25%", detail: "1 of 4 changed lines, partly measured", untested: "1 untested file" });
    expect(coverageCell(row({ coverage: null, untestedFiles: 2 }))).toEqual({ main: "Not measured", detail: null, untested: "2 untested files" });
    expect(coverageCell(row({ coverage: { status: "unavailable", covered: 0, executable: 0 } })).main).toBe("Not measured");
    expect(coverageCell(row({ coverage: { status: "measured", covered: 0, executable: 0 } })).main).toBe("No runnable changed lines");
  });

  it("Gold check: passed, failed, not run", () => {
    expect([goldCell("passed"), goldCell("failed"), goldCell("skipped"), goldCell(null)]).toEqual(["Passed", "Failed", "Not run", "Not run"]);
  });

  it("Final grade: graded, ungraded, unreleased", () => {
    expect(gradeCell(grade(8.5, true))).toEqual({ text: `8.5 / ${TASK_POINTS}`, unreleased: false });
    expect(gradeCell({ total: 6.5, released: false })).toEqual({ text: `6.5 / ${TASK_POINTS}`, unreleased: true });
    expect(gradeCell(null)).toEqual({ text: "Not graded yet", unreleased: false });
  });

  it("Staff changes: code PR chosen by staff, extra code PRs, both, none", () => {
    expect(staffChangeLines(row({ flags: ["work_pr_chosen_by_staff"] }))).toEqual(["Code PR chosen by staff"]);
    expect(staffChangeLines(row({ flags: ["extra_code_prs"], extraCodePrs: 2 }))).toEqual(["2 extra code PRs"]);
    expect(staffChangeLines(row({ flags: ["extra_code_prs"], extraCodePrs: 1 }))).toEqual(["1 extra code PR"]);
    expect(staffChangeLines(row({ flags: ["work_pr_chosen_by_staff", "extra_code_prs"], extraCodePrs: 2 }))).toEqual(["Code PR chosen by staff", "2 extra code PRs"]);
    expect(staffChangeLines(row())).toEqual([]);
  });

  it("Repo: the report's own date, date unknown, no report", () => {
    expect(repoCell(row({ hasReport: true, reportDate: "2026-11-12T08:00:00Z" }))).toEqual({ text: "Report", date: "as of Nov 12" });
    expect(repoCell(row({ hasReport: true, reportDate: null }))).toEqual({ text: "Report", date: "date unknown" });
    expect(reportDateText("not a date")).toBe("date unknown");
    expect(repoCell(row({ hasReport: false }))).toEqual({ text: "No report", date: null });
  });

  it("Task: the slot and the task as the review page names it", () => {
    expect(taskCell(row({ slot: 2, taskId: "US-1-T-2", title: "Boil timer" }))).toEqual({ slot: "Task 2", name: "US-1-T-2 · Boil timer" });
    expect(taskCell(row({ taskId: "US-1-T-2", title: null })).name).toBe("US-1-T-2");
  });

  it("renders a row's cells: staff tag, team link, consent, not released tag, the two empty columns", async () => {
    const rows = await listRows();
    const table = (item: TaskTableRow) => renderToStaticMarkup(createElement("table", null, createElement("tbody", null, createElement("tr", null, createElement(TaskCells, { row: item })))));
    const ann = table(rows.find((item) => item.id === "src-1")!);
    expect(ann).toContain("href=\"https://github.com/kettle-co/kettle-app\"");
    expect(ann).toContain("Validated");
    expect(ann).toContain("2 proving tests");
    expect(ann).toContain("75%");
    expect(ann).toContain("2 untested files");
    expect(ann).toContain("8.5 / 10");
    expect(ann).toContain("Code PR chosen by staff");
    expect(ann).toContain("2 extra code PRs");
    expect(ann).toContain("as of Nov 12");
    expect(ann).not.toContain(">Staff<");
    const ungraded = table(rows.find((item) => item.id === "src-2")!);
    expect(ungraded).toContain("not released");
    expect(ungraded).toContain("date unknown");
    expect(table(rows.find((item) => item.id === "src-5")!)).toContain(">Staff<");
    expect(table(rows.find((item) => item.id === "src-3")!)).toContain("Not graded yet");
    // Cells in column order (#452): Consent is fourth, after Who; Score and Include read "Not set", around Gold check.
    const cells = (markup: string) => markup.split("<td").slice(1).map((cell) => cell.replace(/^[^>]*>/, "").replace(/<[^>]+>/g, "").replace(/<\/td>[\s\S]*/, ""));
    const annCells = cells(ann);
    expect(annCells).toHaveLength(COLUMNS.length);
    const at = (id: string) => COLUMNS.findIndex((column) => column.id === id);
    expect(annCells[at("consent")]).toBe("Yes");
    expect(at("consent")).toBe(3);
    expect(annCells[at("score")]).toBe("Not set");
    expect(annCells[at("gold")]).toBe("Passed");
    expect(annCells[at("include")]).toBe("Not set");
    expect(annCells[at("staffChanges")]).toBe("Code PR chosen by staff2 extra code PRs");
    expect(cells(table(rows.find((item) => item.id === "src-3")!))[at("consent")]).toBe("Not yet");
    // The Team cell stays on one line.
    expect(ann).toMatch(/<td class="whitespace-nowrap px-3 py-3"><a href="https:\/\/github.com\/kettle-co\/kettle-app"/);
  });

  it("the panel has no Newest rows; downloads and the consent line are unchanged", () => {
    const panel = readFileSync(path.resolve(__dirname, "../components/cse115a/instructor/BenchmarkPanel.tsx"), "utf8");
    expect(panel).not.toContain("Newest rows");
    expect(panel).not.toContain("no consent");
    expect(panel).not.toContain("row.consented");
    expect(panel).not.toContain("row.consent");
    expect(panel).toContain(">Download JSONL</a>");
    expect(panel).toContain(">Validated only</a>");
    expect(panel).toContain(">Download Harbor tasks (.zip)</a>");
    expect(panel).toContain("consentTotalsLine(consentTotals)");
    const route = readFileSync(path.resolve(__dirname, "../app/api/cse115a/instructor/courses/[slug]/benchmark/route.ts"), "utf8");
    expect(route).not.toContain("preview");
  });
});

describe("2. filters, search, sorting and the Showing line", () => {
  const rows = [
    row({ id: "a", assignment: 1, team: "kettle-co/kettle-app", email: "ann.example@ucsc.edu", consent: "yes", title: "Kettle alarm", validationStatus: "validated", grade: grade(9, true), coverage: { status: "measured", covered: 1, executable: 2 }, gold: "passed", hasReport: true, reportDate: "2026-11-12T00:00:00Z" }),
    row({ id: "b", assignment: 2, team: "teapot-co/teapot", email: "bo.example@ucsc.edu", taskId: "US-2-T-1", title: "Teapot API", flags: ["work_pr_chosen_by_staff"], grade: grade(6, false), gold: "failed", hasReport: true, reportDate: null }),
    row({ id: "c", assignment: 2, team: "teapot-co/teapot", email: "ta-one@ucsc.edu", staff: true, title: "Staff trial", flags: ["no_test_patch"], coverage: { status: "measured", covered: 4, executable: 4 }, hasReport: true, reportDate: "2026-11-20T00:00:00Z" }),
    row({ id: "d", assignment: 1, team: "kettle-co/kettle-app", email: "cy.example@ucsc.edu", consent: "yes", title: "Boil timer", flags: ["extra_code_prs"], extraCodePrs: 1, validationStatus: "rejected" }),
  ];
  const ids = (filters: Partial<Filters>, sort: Parameters<typeof visibleRows>[2] = null) => visibleRows(rows, { ...DEFAULT_FILTERS, ...filters }, sort).map((item) => item.id);

  it("defaults to students only; staff only and everyone", () => {
    expect(ids({})).toEqual(["a", "b", "d"]);
    expect(ids({ people: "staff" })).toEqual(["c"]);
    expect(ids({ people: "everyone" })).toEqual(["a", "b", "c", "d"]);
  });

  it("assignment, team, status and changed by staff", () => {
    expect(ids({ assignment: 2, people: "everyone" })).toEqual(["b", "c"]);
    expect(ids({ team: "kettle-co/kettle-app" })).toEqual(["a", "d"]);
    expect(ids({ status: "validated" })).toEqual(["a"]);
    expect(ids({ status: "no_tests", people: "everyone" })).toEqual(["c"]);
    expect(ids({ changed: "yes" })).toEqual(["b", "d"]);
    expect(ids({ changed: "no" })).toEqual(["a"]);
  });

  it("search covers email, team and task title, any case, every word", () => {
    expect(ids({ search: "BO.example" })).toEqual(["b"]);
    expect(ids({ search: "kettle-co" })).toEqual(["a", "d"]);
    expect(ids({ search: "teapot api" })).toEqual(["b"]);
    expect(ids({ search: "boil" })).toEqual(["d"]);
    expect(ids({ search: "nothing-matches" })).toEqual([]);
  });

  it("the grade is not a filter: no filter reads it", () => {
    expect(Object.keys(DEFAULT_FILTERS).sort()).toEqual(["assignment", "cause", "changed", "consent", "people", "search", "status", "team"]);
    expect(matchesFilters(row({ grade: grade(0, false) }), DEFAULT_FILTERS)).toBe(true);
    expect(statusKey(row({ grade: grade(10, true) }))).toBe("not_tried");
  });

  it("every column sorts; no value goes last both ways; three clicks go back", () => {
    for (const key of TASK_SORT_KEYS) {
      const sorted = sortTaskRows(rows, { key, direction: "asc" });
      expect(sorted).toHaveLength(rows.length);
    }
    expect(ids({ people: "everyone" }, { key: "grade", direction: "desc" })).toEqual(["a", "b", "c", "d"]);
    expect(ids({ people: "everyone" }, { key: "grade", direction: "asc" })).toEqual(["b", "a", "c", "d"]);
    expect(ids({ people: "everyone" }, { key: "coverage", direction: "desc" })).toEqual(["c", "a", "b", "d"]);
    expect(ids({ people: "everyone" }, { key: "repo", direction: "desc" })).toEqual(["c", "a", "b", "d"]);
    expect(ids({ people: "everyone" }, { key: "who", direction: "asc" })).toEqual(["a", "b", "d", "c"]);
    // #452: the box's order: Validated, No tests in the PR, Not tried yet, Another result (d is rejected with no reason).
    expect(ids({ people: "everyone" }, { key: "status", direction: "asc" })).toEqual(["a", "c", "b", "d"]);
    expect(ids({ people: "everyone" }, { key: "gold", direction: "asc" })).toEqual(["a", "b", "c", "d"]);
    expect(ids({ people: "everyone" }, { key: "staffChanges", direction: "asc" })).toEqual(["d", "b", "a", "c"]);
    expect(ids({ people: "everyone" }, { key: "assignment", direction: "desc" })).toEqual(["b", "c", "a", "d"]);
    expect(nextTaskSort(null, "who")).toEqual({ key: "who", direction: "asc" });
    expect(nextTaskSort({ key: "who", direction: "asc" }, "who")).toEqual({ key: "who", direction: "desc" });
    expect(nextTaskSort({ key: "who", direction: "desc" }, "who")).toBeNull();
    expect(nextTaskSort(null, "grade")).toEqual({ key: "grade", direction: "desc" });
  });

  it("the Showing line counts shown of all", () => {
    expect(TASK_TABLE_TEXT.showing(34, 141)).toBe("Showing 34 of 141 tasks");
    expect(TASK_TABLE_TEXT.showing(ids({}).length, rows.length)).toBe("Showing 3 of 4 tasks");
  });
});

// ---- 3. Opening a row ----

describe("3. opening a row", () => {
  it("the detail route returns the spec and both patches whole, the tests, flags, validation and staff changes", async () => {
    const task = await detail("src-1");
    const stored = state.tables.cse_benchmark_tasks![0]!;
    expect(task.problemStatement).toBe(stored.problem_statement);
    expect(task.patch).toBe(stored.patch);
    expect(task.patch.length).toBeGreaterThan(1500);
    expect(task.testPatch).toBe(stored.test_patch);
    expect(task.failToPass).toEqual(["test/kettle.test.ts > beeps", "test/kettle.test.ts > stops"]);
    expect(task.passToPass).toBe(3);
    expect(task.validation).toEqual({ validatedAt: "2026-11-18T09:30:00Z", repoSource: "snapshot", untestedFiles: ["src/timer.ts", "src/led.ts"], untestedSource: "coverage" });
    expect(task.workPrChoice).toEqual({ prNumber: 12, submittedPrNumber: 9, reason: "The code was merged in PR #12.", chosenBy: "ta-one@ucsc.edu", chosenAt: "2026-11-20T18:00:00Z" });
    expect(task.extraCodePrs).toEqual([
      { prNumber: 14, reason: "Part of the timer.", addedBy: "ta-one@ucsc.edu", addedAt: "2026-11-21T10:00:00Z" },
      { prNumber: 15, reason: "", addedBy: "prof-x@ucsc.edu", addedAt: "2026-11-22T10:00:00Z" },
    ]);
    expect(task).toMatchObject({ hasReport: true, reportDate: "2026-11-12T08:00:00Z", submissionId: "sub-ann-1", slot: 1 });
    expect(allKeys(task).some((key) => /consent/i.test(key))).toBe(false);
    expect(JSON.stringify(task)).not.toMatch(/SECRET_DIFF|EXTRA_DIFF/);
    expect(state.calls.some((call) => call.table === "cse_research_consent")).toBe(false);
    expect(state.writes).toBe(0);
  });

  it("only a task of this course and only an existing one", async () => {
    expect((await detailRequest("src-z")).status).toBe(404);
    expect((await detailRequest("nope")).status).toBe(404);
    state.fail.add("cse_benchmark_tasks");
    expect((await detailRequest("src-1")).status).toBe(500);
  });

  const render = (task: TaskDetail, raw = false) => renderToStaticMarkup(createElement(TaskDetailView, { detail: task, raw }));

  it("shows the spec formatted and raw, both patches whole with Copy, the proving tests and the still-passing count", async () => {
    const task = await detail("src-1");
    const formatted = render(task);
    expect(formatted).toContain("<strong>beeps</strong>");
    expect(formatted).toContain(">Formatted</button>");
    const raw = render(task, true);
    expect(raw).toContain("The kettle **beeps**.");
    expect(raw).toContain("aria-pressed=\"true\"");
    expect(formatted).toContain("aria-label=\"Copy the whole code patch\"");
    expect(formatted).toContain("aria-label=\"Copy the whole test patch\"");
    expect(formatted).toContain("aria-label=\"Copy the task spec&#x27;s markdown\"");
    expect(formatted.split("+beep()").length - 1).toBe(200);
    expect(formatted).toContain("Proving tests (2)");
    expect(formatted).toContain("test/kettle.test.ts &gt; stops");
    expect(formatted).toContain("3 tests still pass after the change.");
    expect(formatted).toContain("Validated on Nov 18, 2026.");
    expect(formatted).toContain("The validator read the repository from the stored copy.");
    expect(formatted).toContain("src/timer.ts");
    expect(formatted).not.toContain(TASK_TABLE_TEXT.provingGuess);
  });

  it("a candidate's tests are marked as not yet proven", async () => {
    const markup = render(await detail("src-5"));
    expect(markup).toContain(TASK_TABLE_TEXT.provingGuess);
    expect(markup).toContain("This task has no spec.");
    expect(markup).not.toContain("Validated on");
  });

  it("flags in plain words; an unknown flag shows its name", async () => {
    expect(flagText("no_test_patch")).toBe("The PR changes no test file.");
    expect(flagText("validation_reason:regressions")).toBe("Not accepted: Tests that passed before the student's change fail after it.");
    expect(flagText("validation_reason:cosmic_rays")).toBe("Not accepted: cosmic_rays");
    expect(flagText("mystery_flag")).toBe("mystery_flag");
    const flags: string[] = ["base_commit_from_pr_base", "base_commit_from_first_commit", "base_commit_from_merge_base", "diff_from_merge_commit", "task_file_not_first", "task_files_dropped", "diff_missing", "diff_truncated", "no_test_patch", "no_source_patch", "no_tests_found", "pii_scrubbed_from_patch", "ai_tool_files_dropped", "pr_holds_two_tasks", "task_file_from_other_pr", "recaptured_same_patch", "work_pr_chosen_by_staff", "extra_code_prs", "proof_outside_test_patch", "untested_files", "harbor_gold_failed", "staff_rebuilt:merge-parent"];
    for (const flag of flags) expect(FLAG_TEXT[flag], flag).toBeTruthy();
    expect(render(await detail("src-5"))).toContain(">mystery_flag</li>");
    expect(render(await detail("src-1"))).toContain("Some changed code files are not run by the proving tests.");
  });

  it("both links, the report's date beside its link, and No report", async () => {
    const markup = render(await detail("src-1"));
    expect(markup).toContain("href=\"/cse115a/instructor/submissions/sub-ann-1\"");
    expect(markup).toContain(">Open the review page</a>");
    expect(markup).toContain("href=\"/cse115a/instructor/submissions/sub-ann-1/tasks/1/metrics\"");
    expect(markup).toContain(">Open the Repo Metrics report</a>");
    expect(markup).toContain("as of Nov 12");
    expect(render(await detail("src-2"))).toContain("date unknown");
    const none = render(await detail("src-3"));
    expect(none).toContain("No report");
    expect(none).not.toContain("Open the Repo Metrics report");
  });

  it("a failed load shows a message in the row; loading says so", () => {
    expect(renderToStaticMarkup(createElement(OpenedRow, { opened: { status: "failed", message: "Request failed (500)." }, raw: false, onRaw: () => {} })))
      .toContain("This task could not be loaded: Request failed (500).");
    expect(renderToStaticMarkup(createElement(OpenedRow, { opened: { status: "loading" }, raw: false, onRaw: () => {} }))).toContain("Loading the task…");
  });

  it("one request per open: the component asks the detail route only in toggle, once per row", () => {
    const component = readFileSync(path.resolve(__dirname, "../components/cse115a/instructor/BenchmarkTaskTable.tsx"), "utf8");
    // The list, the opened row, and the cause's Save (#468).
    expect(component.match(/fetchJson</g)).toHaveLength(3);
    expect(component).toContain("if (opened[id]?.status === \"loaded\") return;");
  });

  const base: TaskDetail = {
    id: "x", submissionId: "sub-x", slot: 1, validationStatus: "candidate", flags: [], problemStatement: "Spec", patch: "p", testPatch: "t", failToPass: [], passToPass: 0,
    validation: null, workPrChoice: null, extraCodePrs: [], hasReport: true, reportDate: "2026-11-12T00:00:00Z", grade: null, scores: null, coverage: null, cause: null, causeReady: false, removedTests: 0, taskFile: null,
  };
  const choice = { prNumber: 12, submittedPrNumber: 9, reason: "Code is in #12.", chosenBy: "ta-one@ucsc.edu", chosenAt: "2026-11-20T18:00:00Z" };
  const extras = [{ prNumber: 14, reason: "Timer part.", addedBy: "ta-one@ucsc.edu", addedAt: "2026-11-21T10:00:00Z" }];

  it("Changed by staff: a chosen PR", () => {
    expect(changedByStaffLines({ workPrChoice: choice, extraCodePrs: [] })).toEqual([
      { kind: "chosen", lines: ["Staff chose PR #12 for this task's code. The submitted PR #9 is kept as the task-file PR.", "Reason: Code is in #12.", "By ta-one@ucsc.edu on Nov 20, 2026."] },
    ]);
    const markup = render({ ...base, workPrChoice: choice });
    expect(markup).toContain("Changed by staff");
    expect(markup).toContain("This report is from the original submission, before the staff change.");
    expect(markup).not.toContain("The benchmark row is built from the main PR and these PRs, in merge order.");
  });

  it("Changed by staff: extra PRs", () => {
    expect(changedByStaffLines({ workPrChoice: null, extraCodePrs: extras })).toEqual([
      { kind: "extra", lines: ["Staff added PR #14 as more of this task's code.", "Reason: Timer part.", "By ta-one@ucsc.edu on Nov 21, 2026."] },
      { kind: "note", lines: ["The benchmark row is built from the main PR and these PRs, in merge order."] },
    ]);
    const markup = render({ ...base, extraCodePrs: extras });
    expect(markup).toContain("Staff added PR #14 as more of this task&#x27;s code.");
    expect(markup).toContain("The benchmark row is built from the main PR and these PRs, in merge order.");
    expect(markup).toContain("This report is from the original submission, before the staff change.");
  });

  it("Changed by staff: both, from the route", async () => {
    const markup = render(await detail("src-1"));
    expect(markup).toContain("Staff chose PR #12 for this task&#x27;s code. The submitted PR #9 is kept as the task-file PR.");
    expect(markup).toContain("Staff added PR #14 as more of this task&#x27;s code.");
    expect(markup).toContain("Staff added PR #15 as more of this task&#x27;s code.");
    expect(markup).toContain("Reason: none given");
    expect(markup).toContain("By prof-x@ucsc.edu on Nov 22, 2026.");
    expect(markup).toContain("The benchmark row is built from the main PR and these PRs, in merge order.");
    expect(markup).toContain("This report is from the original submission, before the staff change.");
  });

  it("an unchanged task has no Changed by staff block and no report note", () => {
    const markup = render(base);
    expect(markup).not.toContain("Changed by staff");
    expect(markup).not.toContain("before the staff change");
  });
});

// ---- 4. Polish (#449) ----

describe("4. Consent column and counts (#449, three values since #452)", () => {
  const consentFor = (answer: Record<string, unknown> | null) => {
    state.tables.cse_research_consent = answer ? [{ course_id: "course-1", user_id: "u-ann", ...answer }] : [];
  };
  const annRow = async () => (await listRows()).find((item) => item.id === "src-1")!;

  it("Yes for a yes to the current, approved wording; No for a no to it; Not yet for no answer or an older wording", async () => {
    consentFor({ consented: true, consent_version: CONSENT_VERSION });
    expect((await annRow()).consent).toBe("yes");
    consentFor({ consented: false, consent_version: CONSENT_VERSION });
    expect((await annRow()).consent).toBe("no");
    consentFor(null);
    expect((await annRow()).consent).toBe("not_yet");
    consentFor({ consented: true, consent_version: "2026-09-01" });
    expect((await annRow()).consent).toBe("not_yet");
    consentFor({ consented: false, consent_version: "2026-09-01" });
    expect((await annRow()).consent).toBe("not_yet");
    // Another course's yes does not count here.
    state.tables.cse_research_consent = [{ course_id: "course-2", user_id: "u-ann", consented: true, consent_version: CONSENT_VERSION }];
    expect((await annRow()).consent).toBe("not_yet");
  });

  it("from the seeded route: Ann (current yes) Yes, Bo (older wording) Not yet, the TA (no answer) Not yet", async () => {
    const rows = await listRows();
    const by = (id: string) => rows.find((item) => item.id === id)!.consent;
    expect([by("src-1"), by("src-2"), by("src-3"), by("src-4"), by("src-5")]).toEqual(["yes", "yes", "not_yet", "not_yet", "not_yet"]);
    expect([consentCell("yes"), consentCell("no"), consentCell("not_yet")]).toEqual(["Yes", "No", "Not yet"]);
  });

  it("the Consent filter: Any, Yes, No, Not yet", () => {
    const rows = [row({ id: "y", consent: "yes" }), row({ id: "n", consent: "no" }), row({ id: "w", consent: "not_yet" })];
    const ids = (consent: Filters["consent"]) => visibleRows(rows, { ...DEFAULT_FILTERS, consent }, null).map((item) => item.id);
    expect(ids("any")).toEqual(["y", "n", "w"]);
    expect(ids("yes")).toEqual(["y"]);
    expect(ids("no")).toEqual(["n"]);
    expect(ids("not_yet")).toEqual(["w"]);
    expect([TASK_TABLE_TEXT.consentLabel, TASK_TABLE_TEXT.consentAny, TASK_TABLE_TEXT.consentYes, TASK_TABLE_TEXT.consentNo, TASK_TABLE_TEXT.consentNotYet]).toEqual(["Consent", "Any", "Yes", "No", "Not yet"]);
    const component = readFileSync(path.resolve(__dirname, "../components/cse115a/instructor/BenchmarkTaskTable.tsx"), "utf8");
    expect(component).toContain("<select value={filters.consent} onChange={(event) => set({ consent: event.target.value as ConsentFilter })}");
    expect(component).toContain("<option value=\"not_yet\">{T.consentNotYet}</option>");
  });

  it("the Consent column sorts: Yes, No, Not yet ascending, reversed descending, ties keep the server's order", () => {
    const rows = [row({ id: "w1" }), row({ id: "y1", consent: "yes" }), row({ id: "n1", consent: "no" }), row({ id: "y2", consent: "yes" })];
    expect(TASK_SORT_KEYS).toContain("consent");
    expect(nextTaskSort(null, "consent")).toEqual({ key: "consent", direction: "asc" });
    expect(sortTaskRows(rows, { key: "consent", direction: "asc" }).map((item) => item.id)).toEqual(["y1", "y2", "n1", "w1"]);
    expect(sortTaskRows(rows, { key: "consent", direction: "desc" }).map((item) => item.id)).toEqual(["w1", "n1", "y1", "y2"]);
  });

  it("the headings and their order (#452, #470); Consent follows Who and sorts", () => {
    expect(COLUMNS.map((column) => column.label)).toEqual([
      "Sprint", "Team", "Who", "Consent", "Task", "Task file", "Status", "Coverage", "Final grade", "Score", "Gold check", "Run time", "Include", "Repo", "Staff changes",
    ]);
    // The rendered header is in the same order, and a row's cells line up under it.
    const header = renderToStaticMarkup(createElement("table", null, createElement(Header, { sort: null, onSort: () => {} })));
    const headings = header.split(/<th[ >]/).slice(1).map((cell) => cell.replace(/<span aria-hidden="true">[^<]*<\/span>/g, "").replace(/<span id="help-[\s\S]*$/, "").replace(/<[^>]+>/g, "").replace(/^[^>]*>/, "").replace(/[▲▼↕]|\?$/g, "").trim());
    expect(headings).toEqual(COLUMNS.map((column) => column.label));
    const cells = renderToStaticMarkup(createElement("table", null, createElement("tbody", null, createElement("tr", null, createElement(TaskCells, { row: row({ seconds: 125, gold: "passed" }) }))))).split("<td").slice(1);
    expect(cells[COLUMNS.findIndex((column) => column.id === "gold")]).toContain(">Passed</td>");
    expect(cells[COLUMNS.findIndex((column) => column.id === "runTime")]).toContain(">2 min 5 s</td>");
    expect(COLUMNS.find((column) => column.id === "consent")!.sort).toBe("consent");
  });

  it("two lines at the foot of the summary box count Yes only, apart from the total, which they do not change", () => {
    const rows = [
      row({ validationStatus: "validated", consent: "yes" }), row({ validationStatus: "validated", consent: "yes" }),
      row({ validationStatus: "validated", consent: "no" }), row({ validationStatus: "validated", consent: "not_yet" }),
      row({ consent: "yes" }), row({ validationStatus: "rejected", consent: "yes", flags: ["validation_reason:regressions"] }),
    ];
    expect(consentCounts(rows)).toEqual({ consented: 2, notConsented: 2 });
    const { lines, total } = summarize(rows);
    expect(total).toBe(6);
    expect(lines.reduce((sum, line) => sum + line.count, 0)).toBe(6);
    // Without consent on any row, the box's lines and total are the same counts.
    const without = summarize(rows.map((item) => ({ ...item, consent: "not_yet" as const })));
    expect(without.lines.map((line) => [line.key, line.count])).toEqual(lines.map((line) => [line.key, line.count]));
    const markup = renderToStaticMarkup(createElement(SummaryBoxView, { rows, people: "students", selected: "all", open: null, onToggle: () => {}, idBase: "b", onPick: () => {} }));
    expect(markup).toContain("Total: 6 tasks (students only)");
    expect(markup).toContain("<p>Validated and consented: 2</p>");
    expect(markup).toContain("<p>Validated, not consented: 2</p>");
    expect(markup).toContain("A download holds a validated task only when its student consented.");
    expect(markup.indexOf("Total: 6 tasks")).toBeLessThan(markup.indexOf("Validated and consented"));
    // The two lines are not buttons: the box's only buttons are each result line, and each Show tasks and Show in the table.
    const buttons = elements(SummaryBoxView({ rows, people: "students", selected: "all", open: null, onToggle: () => {}, idBase: "b", onPick: () => {} })).filter((element) => element.type === "button");
    expect(buttons).toHaveLength(lines.length + 2 * lines.filter((line) => line.count > 0).length);
  });

  it("the download tests' rule is the same one: countsAsConsent, imported, not copied", () => {
    const loader = readFileSync(path.resolve(__dirname, "../lib/cse115a/benchmark/loadTaskTable.ts"), "utf8");
    expect(loader).toContain("import { CONSENT_VERSION, countsAsConsent } from \"@/lib/cse115a/consent\";");
    expect(loader).toContain("if (countsAsConsent(answer)) return \"yes\";");
    // CONSENT_VERSION is read only to tell a no to the current wording from a no to an older one.
    expect(loader.match(/CONSENT_VERSION/g)).toHaveLength(2);
  });
});

describe("4. wording: Sprint, Coverage, the line under Tasks (#449, #454)", () => {
  it("Sprint in the heading and the filter; the Submissions page keeps Assignment", () => {
    expect(TASK_TABLE_TEXT.columns.assignment).toBe("Sprint");
    expect([TASK_TABLE_TEXT.assignmentLabel, TASK_TABLE_TEXT.allAssignments, TASK_TABLE_TEXT.assignmentOption(3)]).toEqual(["Sprint", "All sprints", "Sprint 3"]);
    // #454: "Coverage", not "Coverage (experimental)"; the help still says the numbers are experimental.
    expect(TASK_TABLE_TEXT.columns.coverage).toBe("Coverage");
    expect(TASK_TABLE_TEXT.coverageHeading).toBe("Coverage");
    expect(TASK_TABLE_TEXT.coverageHelp).toContain("Experimental: nobody has checked these numbers by hand yet.");
    const submissions = readFileSync(path.resolve(__dirname, "../components/cse115a/instructor/InstructorHome.tsx"), "utf8");
    expect(submissions).not.toContain("All sprints");
  });

  it("the line under the Tasks heading", () => {
    expect(TASK_TABLE_TEXT.tableIntro).toBe("This table joins each benchmark task to its grade and its validation result. The grade, coverage and gold check are shown here only and are not in the downloads.");
    const component = readFileSync(path.resolve(__dirname, "../components/cse115a/instructor/BenchmarkTaskTable.tsx"), "utf8");
    expect(component).toContain("<h2 className=\"font-semibold\">{T.tableHeading}</h2>\n        <p className=\"mt-1 text-sm text-muted-foreground\">{T.tableIntro}</p>");
  });
});

describe("4. help on the headings (#449)", () => {
  const header = () => renderToStaticMarkup(createElement("table", null, createElement(Header, { sort: null, onSort: () => {} })));

  it("Status, Run time, Coverage, Score, Gold check, Include and Repo have a ? button pointing at their panel", () => {
    const markup = header();
    for (const [id, label] of [["status", "Status"], ["runTime", "Run time"], ["coverage", "Coverage"], ["score", "Score"], ["gold", "Gold check"], ["include", "Include"], ["repo", "Repo"]]) {
      expect(markup).toContain(`<button type="button" aria-label="What ${label} means" aria-describedby="help-${id}"`);
      expect(markup).toMatch(new RegExp(`<span id="help-${id}" role="tooltip" hidden=""`));
    }
    expect(markup.match(/role="tooltip"/g)).toHaveLength(COLUMNS.filter((column) => column.help).length);
    // #452: the Repo heading has no tagline and no title attribute; its text is in the help. The only title is Sprint's (#470).
    expect(markup).not.toContain("Repo Metrics report stored at submit time");
    expect(markup.match(/title="[^"]*"/g)).toEqual(["title=\"Sprint\""]);
    // Not a title attribute alone: the help is in the page, named by aria-describedby.
    expect(markup).not.toMatch(/title="[^"]*proving tests ran/);
  });

  it("each panel's text", () => {
    const markup = header();
    expect(TASK_TABLE_TEXT.coverageHelp).toBe("Of the code lines this task changes, the share the proving tests ran. Measured by a coverage run in the validator. Experimental: nobody has checked these numbers by hand yet. \"Not measured\" means the coverage run has not been done for this task.");
    expect(TASK_TABLE_TEXT.goldHelp).toBe("Harbor is the format coding agents are run in. The gold check builds this task as a Harbor task and applies the student's own change. Passed means the task's tests pass there, so the task can be solved as packaged. Not run means it has not been tried yet. The Harbor download holds only tasks that passed.");
    expect(TASK_TABLE_TEXT.scoreHelp).toBe("How good the task is as a benchmark item. It is separate from the student's grade and never changes it. Not scored yet.");
    expect(TASK_TABLE_TEXT.includeHelp).toBe("Staff's decision to put the task in the benchmark or leave it out, with a reason. Not decided yet.");
    expect(TASK_TABLE_TEXT.repoHelp).toBe("The Repo Metrics report stored with the task when it was submitted. It is not made again when staff change the task's PRs. Open a row for the link.");
    for (const text of [TASK_TABLE_TEXT.coverageHelp, TASK_TABLE_TEXT.goldHelp, TASK_TABLE_TEXT.scoreHelp, TASK_TABLE_TEXT.includeHelp, TASK_TABLE_TEXT.repoHelp]) {
      expect(markup).toContain(text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;"));
    }
  });

  it("the Status help uses the summary box's own labels and sentences, one line per result", () => {
    const lines = statusHelpLines();
    expect(lines.slice(0, RESULTS.length)).toEqual(RESULTS.map((result) => ({ label: result.label, meaning: result.meaning })));
    expect(lines.slice(RESULTS.length)).toEqual([
      { label: "Not accepted: …", meaning: "Staff wrote this result back as the validator's decision." },
      { label: "No result yet · last run: …", meaning: "The validator's last run of the task ended this way. The task is still waiting for a result." },
      // #468: Flaky and removed tests are in the Status cell's line, so the Status help says what they mean.
      { label: "N flaky", meaning: "Tests that gave different results when the validator ran them again in the same state. They do not count as proof or as broken." },
      { label: "N removed by the test patch", meaning: "Tests that passed before and that the test patch removed or renamed. They do not count as broken." },
    ]);
    // Every reason the validator writes has its row.
    for (const reason of ["no_fail_to_pass", "regressions", "regression_skip", "env_unsupported", "env_error", "no_source_patch", "no_test_patch", "test_file_never_loaded"]) expect(REASON_RESULT[reason]).toBeDefined();
    // The box's lines for the same results carry the very same words.
    const box = summarize([row({ validationStatus: "validated" }), row({ flags: ["no_test_patch"] }), row({ validationStatus: "rejected", flags: ["validation_reason:env_error"] })]).lines;
    for (const line of box) expect(lines).toContainEqual({ label: line.label, meaning: line.meaning });
    const markup = renderToStaticMarkup(createElement(StatusHelp));
    expect(markup).toContain("<span class=\"font-semibold\">Validated</span>: Its tests fail before the student&#x27;s change and pass after it.");
    expect(markup).toContain("<span class=\"font-semibold\">Our run failed</span>: Our test run failed; this says nothing about the student&#x27;s work.");
    // #470: one sentence after the lines says what the second line under a status is.
    expect(markup).toContain("</ul><p class=\"mt-2\">A second line under a status is the reason staff recorded for it.</p>");
    const source = readFileSync(path.resolve(__dirname, "../lib/cse115a/benchmark/taskTable.ts"), "utf8");
    // One source: the sentences appear once in the code.
    expect(source.split("Its tests fail before the student's change and pass after it.").length - 1).toBe(1);
  });

  it("opens on focus and on hover, closes on Esc, on blur and on moving away", () => {
    expect(nextTipOpen(false, "focus")).toBe(true);
    expect(nextTipOpen(false, "enter")).toBe(true);
    expect(nextTipOpen(false, "click")).toBe(true);
    expect(nextTipOpen(true, "click")).toBe(true);
    expect(nextTipOpen(true, "escape")).toBe(false);
    expect(nextTipOpen(true, "blur")).toBe(false);
    expect(nextTipOpen(true, "leave")).toBe(false);
    const events: TipEvent[] = [];
    const view = (open: boolean) => elements(HelpTipView({ id: "help-gold", open, position: null, onEvent: (event) => events.push(event), kind: "button", label: "What Gold check means", panel: TASK_TABLE_TEXT.goldHelp }));
    const closed = view(false);
    const wrapper = closed[0]!.props as { onMouseEnter: () => void; onMouseLeave: () => void };
    const button = closed.find((element) => element.type === "button")!.props as { onFocus: () => void; onBlur: () => void; onKeyDown: (event: { key: string }) => void; onClick: (event: { stopPropagation: () => void }) => void; "aria-describedby": string };
    expect(button["aria-describedby"]).toBe("help-gold");
    button.onFocus();
    wrapper.onMouseEnter();
    wrapper.onMouseLeave();
    button.onBlur();
    // Esc on a closed panel does nothing; on an open one it closes it.
    button.onKeyDown({ key: "Escape" });
    const open = view(true).find((element) => element.type === "button")!.props as typeof button;
    open.onKeyDown({ key: "Enter" });
    open.onKeyDown({ key: "Escape" });
    // A click on "?" opens the help and never reaches the heading's sort button or the row.
    let stopped = false;
    open.onClick({ stopPropagation: () => { stopped = true; } });
    expect(events).toEqual(["focus", "enter", "leave", "blur", "escape", "click"]);
    expect(stopped).toBe(true);
    const panel = (state: boolean) => renderToStaticMarkup(HelpTipView({ id: "help-gold", open: state, position: null, onEvent: () => {}, kind: "button", label: "x", panel: "Gold" }));
    expect(panel(false)).toContain("role=\"tooltip\" hidden=\"\"");
    expect(panel(true)).not.toContain("hidden");
    // Esc anywhere closes an open panel too (a panel opened by hover has no focus).
    const tip = readFileSync(path.resolve(__dirname, "../components/cse115a/instructor/HelpTip.tsx"), "utf8");
    expect(tip).toContain("const onKey = (event: KeyboardEvent) => { if (event.key === \"Escape\") close(); };");
    expect(tipPosition({ bottom: 100, left: 2000 }, 1200)).toEqual({ top: 104, left: 1200 - 320 - 8 });
    expect(tipPosition({ bottom: 10, left: 0 }, 1200)).toEqual({ top: 14, left: 8 });
  });

  it("the heading still sorts: the ? sits beside the sort button, not in it, and the sort button still calls onSort", () => {
    const sorted: string[] = [];
    const tree = elements(Header({ sort: { key: "status", direction: "asc" }, onSort: (key) => sorted.push(key) }));
    const sortButtons = tree.filter((element) => element.type === "button");
    expect(sortButtons).toHaveLength(COLUMNS.filter((column) => column.sort).length);
    for (const button of sortButtons) (button.props as { onClick: () => void }).onClick();
    expect(sorted).toEqual(COLUMNS.filter((column) => column.sort).map((column) => column.sort));
    expect(tree.filter((element) => element.type === HelpTip)).toHaveLength(COLUMNS.filter((column) => column.help).length);
    const markup = renderToStaticMarkup(createElement("table", null, createElement(Header, { sort: { key: "status", direction: "asc" }, onSort: () => {} })));
    expect(markup).toContain("aria-sort=\"ascending\"");
  });
});

describe("4. the two empty benchmark columns (#449; Score and Include since #452)", () => {
  it("Score sits after Final grade, Include after Run time; both read Not set in every row, do not sort or filter", async () => {
    const ids = COLUMNS.map((column) => column.id);
    expect(ids.indexOf("score")).toBe(ids.indexOf("grade") + 1);
    expect(ids.indexOf("gold")).toBe(ids.indexOf("grade") + 2);
    // #470: Run time sits between Gold check and Include.
    expect(ids.indexOf("include")).toBe(ids.indexOf("grade") + 4);
    for (const id of ["score", "include"]) expect(COLUMNS.find((column) => column.id === id)!.sort).toBeUndefined();
    expect(TASK_SORT_KEYS).not.toContain("score");
    expect(TASK_SORT_KEYS).not.toContain("include");
    expect(Object.keys(DEFAULT_FILTERS)).not.toContain("score");
    for (const item of await listRows()) {
      const markup = renderToStaticMarkup(createElement("table", null, createElement("tbody", null, createElement("tr", null, createElement(TaskCells, { row: item })))));
      expect(markup.match(/>Not set<\/td>/g)).toHaveLength(2);
      expect(Object.keys(item).some((key) => /benchmark|score|include/i.test(key))).toBe(false);
    }
    const header = renderToStaticMarkup(createElement("table", null, createElement(Header, { sort: null, onSort: () => {} })));
    expect(header).toContain("<span class=\"whitespace-nowrap\">Score</span>");
    expect(header).toContain("<span class=\"whitespace-nowrap\">Include</span>");
    expect(header).not.toContain("Benchmark grade");
    expect(header).not.toContain("Benchmark include");
    const component = readFileSync(path.resolve(__dirname, "../components/cse115a/instructor/BenchmarkTaskTable.tsx"), "utf8");
    expect(component).toContain("// Placeholders (#449): no data, no route field and no migration yet");
  });
});

describe("4. the opened row's grade and scores (#449)", () => {
  it("each box's final points: the instructor's where edited, else the AI's; a box nobody scored says so", () => {
    expect(gradeBoxes([{ name: "Specs", awarded: 2 }, { name: "Scope", awarded: 0 }], [
      { name: "Scope", awarded: 1 }, { name: "Specs", awarded: 1 }, { name: "Acceptance criteria", awarded: 2 }, { name: "Test quality", awarded: null }, { name: "Tests pass", awarded: 2 }, { name: "Process", awarded: 1 },
    ])).toEqual(boxes([0, 2, 2, null, 2, 1]));
    expect(gradeBoxLines(grade(8.5, true, [1, 2, 1.5, 2, 1, 1]))).toEqual([
      "Scope: 1 / 1", "Specs: 2 / 2", "Acceptance criteria: 1.5 / 2", "Test quality: 2 / 2", "Tests pass: 1 / 2", "Process: 1 / 1",
    ]);
    expect(gradeBoxLines(grade(5, false, [1, 1, 1, null, 1, 1]))[3]).toBe("Test quality: not scored / 2");
    expect(gradeBoxLines(null)).toEqual([]);
  });

  it("the detail route sends the grade by box and the total, and never the rationales or notes", async () => {
    const task = await detail("src-1");
    expect(task.grade).toEqual({ total: 8.5, released: true, boxes: boxes([1, 2, 1.5, 2, 1, 1]) });
    expect((await detail("src-2")).grade).toEqual({ total: 6.5, released: false, boxes: boxes([1, 1.5, 2, null, 1, 1]) });
    expect((await detail("src-3")).grade).toBeNull();
    const raw = JSON.stringify(await detail("src-1"));
    for (const text of ["SECRET_RATIONALE", "SECRET_QUOTE", "SECRET_NOTE", "BIG", "perFile"]) expect(raw).not.toContain(text);
    for (const call of state.calls.filter((item) => item.table === "cse_task_grades")) {
      for (const column of call.columns.split(",")) expect(column).not.toMatch(/^(rubric|instructor_rubric|instructor_notes)$/);
    }
    expect(state.writes).toBe(0);
  });

  it("shows six boxes, the total and not released under Grade; Not graded yet without a grade", async () => {
    const released = renderToStaticMarkup(createElement(GradeSection, { grade: (await detail("src-1")).grade }));
    expect(released).toContain("<h4 class=\"font-medium\">Grade</h4>");
    for (const line of ["Scope: 1 / 1", "Specs: 2 / 2", "Acceptance criteria: 1.5 / 2", "Test quality: 2 / 2", "Tests pass: 1 / 2", "Process: 1 / 1"]) expect(released).toContain(`<li>${line}</li>`);
    expect(released).toContain("Total: 8.5 / 10");
    expect(released).not.toContain("not released");
    const unreleased = renderToStaticMarkup(createElement(GradeSection, { grade: (await detail("src-2")).grade }));
    expect(unreleased).toContain("Total: 6.5 / 10");
    expect(unreleased).toContain("not released");
    expect(unreleased).toContain("Test quality: not scored / 2");
    expect(renderToStaticMarkup(createElement(GradeSection, { grade: null }))).toContain("Not graded yet");
    expect(renderToStaticMarkup(createElement(TaskDetailView, { detail: await detail("src-1") }))).toContain("Total: 8.5 / 10");
  });

  it("the same six lines are the Final grade cell's hover and focus text", async () => {
    const rows = await listRows();
    const one = rows.find((item) => item.id === "src-1")!;
    const markup = renderToStaticMarkup(createElement("table", null, createElement("tbody", null, createElement("tr", null, createElement(TaskCells, { row: one })))));
    expect(markup).toContain("<span tabindex=\"0\" aria-describedby=\"grade-boxes-src-1\"");
    const panel = markup.match(/<span id="grade-boxes-src-1" role="tooltip" hidden=""[^>]*>(.*?)<\/span>/)![1]!;
    expect(panel.match(/<li[^>]*>([^<]+)<\/li>/g)!.map((item) => item.replace(/<[^>]+>/g, ""))).toEqual(gradeBoxLines(one.grade));
    // No grade: no hover text.
    const ungraded = renderToStaticMarkup(createElement("table", null, createElement("tbody", null, createElement("tr", null, createElement(TaskCells, { row: rows.find((item) => item.id === "src-3")! })))));
    expect(ungraded).not.toContain("grade-boxes-");
  });

  it("the Repo Metrics scores, worked out on the server by the metrics page's rule, with the report's date", async () => {
    const task = await detail("src-1");
    const strip = buildOverviewScoreStrip(REPORT as unknown as RepoReport, false).items;
    expect(task.scores).toEqual(REPORT_SCORE_IDS.map((id) => {
      const item = strip.find((entry) => entry.id === id)!;
      return { id, title: item.title, score: item.score };
    }));
    expect(task.scores!.map((item) => item.title)).toEqual(["Commit Habits", "Testing", "Code Quality", "Code Complexity"]);
    expect(task.scores!.find((item) => item.id === "code-complexity")!.score).toBeNull();
    const markup = renderToStaticMarkup(createElement(ScoresSection, { detail: task }));
    expect(markup).toContain("Repo Metrics scores");
    expect(markup).toContain("as of Nov 12");
    expect(markup).toContain(`<dt class="text-muted-foreground">Commit Habits</dt><dd class="font-medium tabular-nums">${task.scores![0]!.score}</dd>`);
    expect(markup).toContain("<dd class=\"font-medium tabular-nums\">Not measured</dd>");
    // The opened row keeps the link to the report.
    expect(renderToStaticMarkup(createElement(TaskDetailView, { detail: task }))).toContain(">Open the Repo Metrics report</a>");
    // The detail route reads the stored report; the list never does.
    expect(state.calls.some((call) => call.table === "cse_benchmark_tasks" && call.columns.split(",").includes("repo_metrics"))).toBe(true);
  });

  it("no scores: a report that cannot be scored says so and keeps the link; no report shows nothing", async () => {
    const broken = await detail("src-2");
    expect(broken.hasReport).toBe(true);
    expect(broken.scores).toBeNull();
    const markup = renderToStaticMarkup(createElement(TaskDetailView, { detail: broken }));
    expect(markup).toContain("The scores could not be worked out from the stored report.");
    expect(markup).toContain(">Open the Repo Metrics report</a>");
    const none = await detail("src-3");
    expect(none.scores).toBeNull();
    expect(renderToStaticMarkup(createElement(TaskDetailView, { detail: none }))).not.toContain("Repo Metrics scores");
    expect(reportScores(null)).toBeNull();
    expect(reportScores(["not", "a", "report"])).toBeNull();
    // A report the analysis skipped has no Testing or Code Quality, as on the metrics page.
    expect(reportScores({ ...REPORT, analysisSkipped: true })!.map((item) => item.title)).toEqual(["Commit Habits", "Code Complexity"]);
  });

  it("the scores load with the opened row, not with the list", async () => {
    const rows = await listRows();
    for (const item of rows) expect(Object.keys(item)).not.toContain("scores");
    const component = readFileSync(path.resolve(__dirname, "../components/cse115a/instructor/BenchmarkTaskTable.tsx"), "utf8");
    // The list, the opened row, and the cause's Save (#468).
    expect(component.match(/fetchJson</g)).toHaveLength(3);
  });
});

// ---- #452: the results box ----

describe("5. the results box (#452)", () => {
  const view = (rows: TaskTableRow[], extra: Partial<Parameters<typeof SummaryBoxView>[0]> = {}) =>
    createElement(SummaryBoxView, { rows, people: "students", selected: "all", open: null, onToggle: () => {}, idBase: "box", onPick: () => {}, ...extra });
  const candidate = (flags: string[], patch: Partial<TaskTableRow> = {}) => row({ flags, ...patch });
  const rejected = (reason: string, patch: Partial<TaskTableRow> = {}) => row({ validationStatus: "rejected", flags: [`validation_reason:${reason}`], ...patch });
  const attempt = (reason: string, patch: Partial<TaskTableRow> = {}) => candidate([`validation_attempt:${reason}`], patch);

  it("each row's rule, by a decision, by the last run, and by the capture's flags", () => {
    const cases: Array<[TaskTableRow, StatusKey]> = [
      [row({ validationStatus: "validated", flags: ["validation_attempt:env_error"] }), "validated"],
      [rejected("no_test_patch"), "no_tests"], [attempt("no_test_patch"), "no_tests"], [candidate(["no_test_patch"]), "no_tests"],
      [rejected("no_fail_to_pass"), "no_fail_to_pass"], [attempt("no_fail_to_pass"), "no_fail_to_pass"],
      [rejected("regressions"), "regressions"], [attempt("regressions"), "regressions"],
      [rejected("regression_skip"), "regression_skip"], [attempt("regression_skip"), "regression_skip"],
      [rejected("no_source_patch"), "no_code"], [attempt("no_source_patch"), "no_code"], [candidate(["task_files_dropped", "no_source_patch", "no_test_patch"]), "no_code"],
      [attempt("test_file_never_loaded"), "never_loaded"],
      [rejected("env_unsupported"), "env_unsupported"], [attempt("env_unsupported"), "env_unsupported"],
      [attempt("env_error"), "env_error"],
      [candidate([]), "not_tried"], [candidate(["pr_holds_two_tasks", "untested_files"]), "not_tried"],
      [rejected("cosmic_rays"), "other"], [attempt("cosmic_rays"), "other"],
    ];
    for (const [item, key] of cases) expect([item.flags, statusKey(item)]).toEqual([item.flags, key]);
    // A decision or a last run is newer than the capture's flags: it wins.
    expect(statusKey(candidate(["no_test_patch", "validation_attempt:env_error"]))).toBe("env_error");
    expect(statusKey(row({ validationStatus: "rejected", flags: ["no_test_patch", "validation_reason:regressions", "validation_attempt:env_error"] }))).toBe("regressions");
    // Every reason write-back can note has its row.
    for (const reason of ATTEMPT_REASONS) expect(statusKey(attempt(reason))).not.toBe("other");
  });

  it("the order and the labels; no \"Who can fix it\" anywhere (#454)", () => {
    expect(RESULTS.map((result) => result.label)).toEqual([
      "Validated", "No tests in the PR", "No test proves the change", "The change breaks other tests", "The change turns tests off",
      "No code in the submitted PR", "A test file never loaded", "Repository type not supported", "Our run failed", "Not tried yet", "Another result",
    ]);
    for (const result of RESULTS) expect(Object.keys(result).sort()).toEqual(["key", "label", "meaning"]);
    const markup = renderToStaticMarkup(view([attempt("env_error"), row({ validationStatus: "validated" }), rejected("regressions")]));
    const order = ["Validated", "The change breaks other tests", "Our run failed", "Not tried yet"].map((label) => markup.indexOf(`<span class="font-medium">${label}</span>`));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(markup).not.toContain("Who can fix it");
    expect(markup).not.toContain("The validator</");
    expect(markup).not.toContain("<table");
    const sources = ["../components/cse115a/instructor/BenchmarkTaskTable.tsx", "../lib/cse115a/benchmark/taskTable.ts", "../../../docs/CSE115A_APP.md"]
      .map((file) => readFileSync(path.resolve(__dirname, file), "utf8"));
    expect(sources[0]).not.toMatch(/whoColumn|line\.who|statusWho/);
    expect(sources[1]).not.toMatch(/Who can fix it|whoColumn|statusWho/);
    expect(sources[2]).not.toContain("| Who can fix it |");
  });

  it("compact again (#454): small text, one line per result with its count, label and meaning, as before #452", () => {
    const rows = [row({ validationStatus: "validated" }), attempt("env_error"), attempt("env_error")];
    const markup = renderToStaticMarkup(view(rows));
    expect(markup).toContain("<h2 id=\"validation-results\" class=\"font-semibold\">Validation results</h2>");
    expect(markup).toContain("<ul class=\"mt-3 divide-y divide-border text-sm\">");
    expect(markup).not.toContain("text-2xl");
    expect(markup).not.toContain("text-base");
    // One line: count, label, meaning, in a button setting the Status filter (the style before #452).
    expect(markup).toContain("<button type=\"button\" aria-pressed=\"false\" class=\"grid min-w-0 flex-1 grid-cols-[4rem_minmax(10rem,16rem)_1fr] items-baseline gap-3 px-2 py-2 text-left hover:bg-muted/50\"><span class=\"text-right\"><span class=\"font-semibold tabular-nums\">2</span></span><span class=\"font-medium\">Our run failed</span><span class=\"text-muted-foreground\">Our test run failed; this says nothing about the student&#x27;s work.</span></button>");
    // The Show tasks button is small, beside the line.
    expect(markup).toContain("aria-label=\"Show the 2 tasks: Our run failed\" class=\"mt-1.5 shrink-0 whitespace-nowrap rounded-md border border-input px-2 py-0.5 text-xs font-medium hover:bg-muted\">Show tasks</button>");
    // Exactly one rule above the Total line: the list draws rules only between lines, the Total line its own top one.
    expect(markup).toContain("<p class=\"mt-2 border-t border-border px-2 pt-2 text-sm font-medium\">Total: 3 tasks (students only)</p>");
    const beforeTotal = markup.slice(0, markup.indexOf("Total: 3 tasks"));
    expect(beforeTotal).not.toMatch(/[" ]border-b[" ]|<thead|<table/);
    expect(beforeTotal.match(/border-t/g)).toHaveLength(1);
  });

  it("clicking a line sets the table's Status filter, and the line of the current filter shows as pressed (#454)", () => {
    const rows = [row({ validationStatus: "validated" }), attempt("env_error")];
    const picked: StatusKey[] = [];
    // Validated, Our run failed, Not tried yet.
    const lines = elements(SummaryBoxView({ rows, people: "students", selected: "env_error", open: null, onToggle: () => {}, idBase: "box", onPick: (key) => picked.push(key) }))
      .filter((element) => element.type === "button" && "aria-pressed" in (element.props as object));
    expect(lines.map((element) => (element.props as { "aria-pressed": boolean })["aria-pressed"])).toEqual([false, true, false]);
    (lines[1]!.props as { onClick: () => void }).onClick();
    (lines[0]!.props as { onClick: () => void }).onClick();
    expect(picked).toEqual(["env_error", "validated"]);
    const markup = renderToStaticMarkup(view(rows, { selected: "env_error" }));
    expect(markup).toContain("aria-pressed=\"true\" class=\"grid min-w-0 flex-1 grid-cols-[4rem_minmax(10rem,16rem)_1fr] items-baseline gap-3 px-2 py-2 text-left hover:bg-muted/50 bg-muted\"");
    const component = readFileSync(path.resolve(__dirname, "../components/cse115a/instructor/BenchmarkTaskTable.tsx"), "utf8");
    expect(component).toContain("selected={filters.status}");
  });

  it("exactly one row per task, the rows add up to the total, and a 0-count row is hidden but Validated and Not tried yet", () => {
    const rows = [rejected("no_test_patch"), attempt("no_test_patch"), candidate(["no_test_patch"]), attempt("env_error"), attempt("env_error"), attempt("test_file_never_loaded"), rejected("cosmic_rays")];
    const { lines, total } = summarize(rows);
    expect(total).toBe(7);
    expect(lines.reduce((sum, line) => sum + line.count, 0)).toBe(total);
    expect(lines.flatMap((line) => line.tasks)).toHaveLength(total);
    expect(new Set(lines.flatMap((line) => line.tasks)).size).toBe(total);
    expect(lines.map((line) => [line.key, line.count])).toEqual([["validated", 0], ["no_tests", 3], ["never_loaded", 1], ["env_error", 2], ["not_tried", 0], ["other", 1]]);
    const markup = renderToStaticMarkup(view(rows));
    expect(markup).not.toContain("The change breaks other tests");
    expect(markup).toContain(">Validated</span>");
    expect(markup).toContain(">Not tried yet</span>");
    // A 0-count row has no Show tasks button and no list.
    expect(markup.match(/>Show tasks</g)).toHaveLength(4);
    expect(summarize([]).lines.map((line) => line.key)).toEqual(["validated", "not_tried"]);
  });

  it("\"3 decided, 6 from the last run\" under a count only when both kinds are present", () => {
    const rows = [...Array.from({ length: 3 }, () => rejected("regressions")), ...Array.from({ length: 6 }, () => attempt("regressions")), rejected("no_test_patch"), candidate(["no_test_patch"])];
    const { lines } = summarize(rows);
    const by = (key: StatusKey) => lines.find((line) => line.key === key)!;
    expect(countSplit(by("regressions"))).toBe("3 decided, 6 from the last run");
    expect(countSplit(by("no_tests"))).toBeNull();
    expect(countSplit(by("validated"))).toBeNull();
    const markup = renderToStaticMarkup(view(rows));
    expect(markup).toContain("<span class=\"font-semibold tabular-nums\">9</span><span class=\"block text-xs text-muted-foreground\">3 decided, 6 from the last run</span>");
  });

  it("follows the People filter: the counts and the total line", async () => {
    const rows = await listRows();
    const forPeople = (people: Filters["people"]) => rows.filter((item) => matchesPeople(item, people));
    const total = (people: Filters["people"]) => renderToStaticMarkup(view(forPeople(people), { people })).match(/Total: [^<]*/)![0];
    expect(total("students")).toBe("Total: 4 tasks (students only)");
    expect(total("staff")).toBe("Total: 1 task (staff only)");
    expect(total("everyone")).toBe("Total: 5 tasks (everyone)");
    // The TA's test task is "Not tried yet": counted only when staff are.
    expect(summarize(forPeople("students")).lines.find((line) => line.key === "not_tried")!.count).toBe(0);
    expect(summarize(forPeople("everyone")).lines.find((line) => line.key === "not_tried")!.count).toBe(1);
    const component = readFileSync(path.resolve(__dirname, "../components/cse115a/instructor/BenchmarkTaskTable.tsx"), "utf8");
    expect(component).toContain("<SummaryBox rows={people} people={filters.people} selected={filters.status} onPick={(key) => setFilters((current) => withStatus(current, key))} />");
    expect(component).toContain("const people = useMemo(() => (rows ?? []).filter((row) => matchesPeople(row, filters.people)), [rows, filters.people]);");
  });

  it("Show tasks opens a list under the row like the Grader tab's: aria-expanded, aria-controls, a name, links, (decided), a fixed height", () => {
    const rows = [
      attempt("env_error", { id: "t1", submissionId: "sub-9", assignment: 3, slot: 2, team: "pond-co/duck-app", email: "dee.example@ucsc.edu" }),
      rejected("env_unsupported", { id: "t2", submissionId: "sub 7", assignment: 1, slot: 1, team: null, email: "" }),
      attempt("env_unsupported", { id: "t3", submissionId: "sub-8", assignment: 1, slot: 3, team: "pond-co/duck-app", email: "eli.example@ucsc.edu" }),
    ];
    const closed = renderToStaticMarkup(view(rows));
    expect(closed).toContain("<button type=\"button\" aria-expanded=\"false\" aria-controls=\"box-env_error\" aria-label=\"Show the 1 task: Our run failed\"");
    expect(closed).toContain("<div id=\"box-env_error\" hidden=\"\"");
    const open = renderToStaticMarkup(view(rows, { open: "env_unsupported" }));
    expect(open).toContain("<button type=\"button\" aria-expanded=\"true\" aria-controls=\"box-env_unsupported\" aria-label=\"Hide the tasks: Repository type not supported\"");
    expect(open).toContain(">Hide tasks</button>");
    expect(open).toMatch(/<div id="box-env_unsupported" class="bg-muted\/20 px-2 py-2">/);
    expect(open).toContain("Tasks with this result: Repository type not supported");
    expect(open).toContain("<ul class=\"mt-1 max-h-64 space-y-0.5 overflow-y-auto\">");
    // Lines by sprint and task; a rejected one says "(decided)"; each links to the staff review page.
    expect(open).toContain("<a class=\"text-primary underline\" href=\"/cse115a/instructor/submissions/sub%207\">Sprint 1 · Task 1 · — · — (decided)</a>");
    expect(open).toContain("<a class=\"text-primary underline\" href=\"/cse115a/instructor/submissions/sub-8\">Sprint 1 · Task 3 · duck-app · eli.example@ucsc.edu</a>");
    expect(open.indexOf("Sprint 1 · Task 1")).toBeLessThan(open.indexOf("Sprint 1 · Task 3"));
    expect(taskListLine(rows[0]!)).toBe("Sprint 3 · Task 2 · duck-app · dee.example@ucsc.edu");
    expect(taskListRows(rows).map((item) => item.id)).toEqual(["t2", "t3", "t1"]);
    // The toggle reports which row; the box keeps one list open at a time.
    const toggled: string[] = [];
    const show = elements(SummaryBoxView({ rows, people: "students", selected: "all", open: null, onToggle: (key) => toggled.push(key), idBase: "box", onPick: () => {} }))
      .filter((element) => element.type === "button" && (element.props as { children?: unknown }).children === TASK_TABLE_TEXT.showTasks);
    (show[0]!.props as { onClick: () => void }).onClick();
    expect(toggled).toEqual(["env_unsupported"]);
    const component = readFileSync(path.resolve(__dirname, "../components/cse115a/instructor/BenchmarkTaskTable.tsx"), "utf8");
    expect(component).toContain("onToggle={(key) => setOpen((current) => current === key ? null : key)}");
  });

  it("\"Show in the table\" in an opened list sets the Status filter to that result", () => {
    const rows = [attempt("env_error"), rejected("env_error"), row({ validationStatus: "validated" })];
    const picked: StatusKey[] = [];
    const markup = renderToStaticMarkup(view(rows, { open: "env_error" }));
    expect(markup).toContain("aria-label=\"Show in the table the tasks with this result: Our run failed\"");
    const buttons = elements(SummaryBoxView({ rows, people: "students", selected: "all", open: "env_error", onToggle: () => {}, idBase: "box", onPick: (key) => picked.push(key) }))
      .filter((element) => element.type === "button" && (element.props as { children?: unknown }).children === TASK_TABLE_TEXT.showInTable);
    (buttons[1]!.props as { onClick: () => void }).onClick();
    expect(picked).toEqual(["env_error"]);
    expect(visibleRows(rows, withStatus(DEFAULT_FILTERS, "env_error"), null)).toEqual([rows[0], rows[1]]);
  });

  it("the Status cell, filter and help use the box's labels; a last run reads No result yet · last run, a decision Not accepted", () => {
    expect(statusCell(attempt("env_error")).label).toBe("No result yet · last run: our run failed");
    expect(statusCell(attempt("test_file_never_loaded")).label).toBe("No result yet · last run: a test file never loaded");
    expect(statusCell(attempt("cosmic_rays")).label).toBe("No result yet · last run: cosmic_rays");
    expect(statusCell(rejected("no_fail_to_pass")).label).toBe("Not accepted: no test proves the change");
    expect(statusCell(rejected("no_source_patch")).label).toBe("Not accepted: no code in the submitted PR");
    for (const result of RESULTS) {
      if (result.key === "validated" || result.key === "not_tried" || result.key === "other") continue;
      const lower = result.label[0]!.toLowerCase() + result.label.slice(1);
      const reason = Object.keys(REASON_RESULT).find((key) => REASON_RESULT[key] === result.key)!;
      expect(statusCell(attempt(reason)).label).toBe(`No result yet · last run: ${lower}`);
      expect(statusCell(rejected(reason)).label).toBe(`Not accepted: ${lower}`);
    }
    // The filter's options are the box's lines, with counts, for the rows the People filter keeps.
    const rows = [attempt("env_error"), attempt("env_error", { staff: true }), row({ validationStatus: "validated" })];
    const options = (people: Filters["people"]) => elements(TaskFilters({ rows, filters: { ...DEFAULT_FILTERS, people }, onChange: () => {} }))
      .filter((element) => element.type === "option" && /^(validated|env_error|not_tried)$/.test(String((element.props as { value?: unknown }).value)))
      .map((element) => (element.props as { children: unknown[] }).children.join(""));
    expect(options("students")).toEqual(["Validated (1)", "Our run failed (1)", "Not tried yet (0)"]);
    expect(options("everyone")).toEqual(["Validated (1)", "Our run failed (2)", "Not tried yet (0)"]);
    expect(statusHelpLines().map((line) => line.label)).toEqual([...RESULTS.map((result) => result.label), "Not accepted: …", "No result yet · last run: …", "N flaky", "N removed by the test patch"]);
  });

  it("the attempt flag: the same prefix as write-back, and in plain words in the opened row's Flags", () => {
    expect(ATTEMPT_FLAG_PREFIX).toBe(WRITEBACK_ATTEMPT_PREFIX);
    expect(flagText("validation_attempt:env_error")).toBe("Last run: Our test run failed; this says nothing about the student's work.");
    expect(flagText("validation_reason:regressions")).toBe("Not accepted: Tests that passed before the student's change fail after it.");
    expect(flagText("validation_attempt:cosmic_rays")).toBe("Last run: cosmic_rays");
  });
});

// ---- #452: Tests and criteria ----

describe("6. Tests and criteria in the opened row (#452)", () => {
  const RUN = {
    status: "measured", tools: ["vitest 4.1.12 (v8)"],
    files: [
      { path: "src/kettle.ts", state: "run", changed_lines: 14, executable: 12, covered: 9, uncovered: "40-42" },
      { path: "src/timer.ts", state: "not_run", changed_lines: 5, executable: null, covered: null, uncovered: null },
      { path: "src/types.ts", state: "no_code", changed_lines: 3, executable: 0, covered: 0, uncovered: "" },
    ],
    files_changed: 2, files_run: 1, files_not_run: 1, files_not_measured: 0, files_no_code: 1, lines_executable: 12, lines_covered: 9,
  };
  const render = (task: TaskDetail) => renderToStaticMarkup(createElement(TaskDetailView, { detail: task, raw: false }));

  it("the detail route sends the stored run's files and totals, copied, and nothing else of it", async () => {
    state.tables.cse_benchmark_tasks![0]!.validation_detail = { ...(state.tables.cse_benchmark_tasks![0]!.validation_detail as object), fix_coverage: RUN };
    const task = await detail("src-1");
    expect(task.coverage).toEqual({
      status: "measured", reason: null, filesChanged: 2, filesRun: 1, linesCovered: 9, linesExecutable: 12,
      files: [
        { path: "src/kettle.ts", state: "run", covered: 9, executable: 12 },
        { path: "src/timer.ts", state: "not_run", covered: null, executable: null },
        { path: "src/types.ts", state: "no_code", covered: 0, executable: 0 },
      ],
    });
    expect(JSON.stringify(task)).not.toContain("40-42");
    expect((await detail("src-3")).coverage).toBeNull();
    expect(coverageDetail({ status: "weird" })).toBeNull();
    expect(coverageDetail(null)).toBeNull();
    expect(state.writes).toBe(0);
  });

  it("sits directly under the spec, above the patches, with the proving tests, per-file coverage and the foot line", async () => {
    state.tables.cse_benchmark_tasks![0]!.validation_detail = { ...(state.tables.cse_benchmark_tasks![0]!.validation_detail as object), fix_coverage: RUN };
    const markup = render(await detail("src-1"));
    const at = (text: string) => markup.indexOf(text);
    expect(at(">Spec</h4>")).toBeGreaterThan(-1);
    expect(at(">Tests and criteria</h4>")).toBeGreaterThan(at(">Spec</h4>"));
    expect(at(">Tests and criteria</h4>")).toBeLessThan(at(">Code patch</h4>"));
    expect(at(">Proving tests (2)</h5>")).toBeGreaterThan(at(">Tests and criteria</h4>"));
    expect(at("<li>test/kettle.test.ts &gt; beeps</li>")).toBeGreaterThan(at(">Tests and criteria</h4>"));
    expect(at("<li>test/kettle.test.ts &gt; beeps</li>")).toBeLessThan(at(">Code patch</h4>"));
    expect(markup.match(/Proving tests \(/g)).toHaveLength(1);
    expect(markup).toContain("3 tests still pass after the change.");
    expect(markup).toContain(">Coverage</h5>");
    expect(markup).not.toContain("(experimental)");
    expect(markup).toContain("<li><span class=\"font-mono text-xs\">src/kettle.ts</span>: run by the proving tests<span class=\"text-muted-foreground tabular-nums\">, 9 of 12 changed lines</span></li>");
    expect(markup).toContain("<li><span class=\"font-mono text-xs\">src/timer.ts</span>: not run</li>");
    expect(markup).toContain("In total, the proving tests run 1 of 2 changed code files.");
    expect(markup).toContain("In the files they run, they run 9 of 12 changed lines.");
    expect(markup).toContain("Which acceptance criteria each test checks is not shown here yet.");
    expect(at("Which acceptance criteria")).toBeLessThan(at(">Code patch</h4>"));
  });

  it("Not measured yet without a stored run; the 0-runnable-lines sentence; partial and unavailable runs say so", () => {
    expect(coverageNotes(null)).toEqual(["Not measured yet."]);
    const none: CoverageDetail = { status: "measured", reason: null, files: [{ path: "src/types.ts", state: "no_code", covered: 0, executable: 0 }], filesChanged: 0, filesRun: 0, linesCovered: 0, linesExecutable: 0 };
    expect(coverageNotes(none)).toEqual(["The coverage run found no runnable changed lines. This can be a limit of the coverage run for this repository."]);
    expect(coverageFileLine(none.files[0]!)).toEqual({ path: "src/types.ts", state: "no runnable changed lines", lines: "0 of 0 changed lines" });
    // Changed files none of which ran: not "no runnable lines", just the files total.
    expect(coverageNotes({ ...none, filesChanged: 2 })).toEqual(["In total, the proving tests run 0 of 2 changed code files."]);
    expect(coverageNotes({ ...none, status: "unavailable", reason: "no coverage tool for this runner" })).toEqual(["The coverage run could not measure this task.", "The coverage run says: no coverage tool for this runner"]);
    expect(coverageNotes({ ...none, status: "partial", filesChanged: 1, filesRun: 1, linesCovered: 1, linesExecutable: 4, reason: "one step failed" }))
      .toEqual(["In total, the proving tests run 1 of 1 changed code file.", "In the files they run, they run 1 of 4 changed lines.", "Partly measured.", "The coverage run says: one step failed"]);
    const markup = renderToStaticMarkup(createElement(TestsSection, { detail: { validationStatus: "candidate", failToPass: [], passToPass: 0, coverage: null, removedTests: 0 } }));
    expect(markup).toContain("Read from the test patch; no test run has proven them yet.");
    expect(markup).toContain("<p class=\"mt-1\">Not measured yet.</p>");
    expect(markup).toContain("Which acceptance criteria each test checks is not shown here yet.");
  });
});

// ---- 7. A cause set by staff (#468) ----

describe("7. a cause set by staff (#468)", () => {
  it("keeps the six causes, their labels and what each would take in one list, the migration's keys", () => {
    expect(CAUSES.map((cause) => [cause.key, cause.label, cause.takes])).toEqual([
      ["manual_tests_only", "Tested by hand, no automated tests", "Tests would have to be written"],
      ["outside_pr", "Tests or code pushed with no pull request", "Nothing we can do from the site"],
      ["earlier_sprint", "Code is from an earlier sprint", "Nothing; this PR only adds tests"],
      ["needs_outside_files", "Tests need files that are in none of the task's PRs", "Nothing we can do from the site"],
      ["waiting_on_student", "Waiting on the student", "An answer from the student"],
      ["other", "Other (see the note)", "See the note"],
    ]);
    const migration = readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261129000000_cse115a_benchmark_staff_cause.sql"), "utf8");
    expect(migration).toContain(`staff_cause in (${CAUSES.map((cause) => `'${cause.key}'`).join(", ")})`);
    expect(migration).toContain(`char_length(staff_cause_note) <= ${CAUSE_NOTE_MAX}`);
    expect(CAUSE_NOTE_MAX).toBe(200);
    expect(isCauseKey("outside_pr")).toBe(true);
    expect(isCauseKey("made_up")).toBe(false);
    expect(isCauseKey(null)).toBe(false);
  });

  it("the Status cell: a reason on a task that is not validated is a line under the result; never on a validated row (#470)", () => {
    // Validated, with a reason still stored: no reason line.
    expect(statusCell(row({ validationStatus: "validated", provingTests: 2, cause: "other" }))).toEqual({ label: "Validated", detail: "2 proving tests", reason: null });
    // Not validated, with a reason and without.
    expect(statusCell(row({ flags: ["no_test_patch"], cause: "manual_tests_only" }))).toEqual({ label: "No tests in the PR", detail: null, reason: "Tested by hand" });
    expect(statusCell(row({ flags: ["no_test_patch"] }))).toEqual({ label: "No tests in the PR", detail: null, reason: null });
    // A last run and a decision keep their words; the reason is a line of its own.
    expect(statusCell(row({ flags: [`${ATTEMPT_FLAG_PREFIX}env_error`], cause: "waiting_on_student" }))).toEqual({ label: "No result yet · last run: our run failed", detail: null, reason: "Waiting on the student" });
    expect(statusCell(row({ validationStatus: "rejected", flags: ["validation_reason:no_test_patch"], cause: "outside_pr" })).reason).toBe("Pushed with no pull request");
    expect(causeShort(row({ cause: "needs_outside_files" }))).toBe("Needs files from outside its PRs");
    // Every reason has a short form, short enough for the Status column.
    for (const cause of CAUSES) expect(cause.short.length).toBeGreaterThan(0);
    for (const cause of CAUSES) expect(cause.short.length).toBeLessThanOrEqual(32);
  });

  it("the Status cell renders the reason in the small muted style, below the detail line", () => {
    const statusTd = (item: TaskTableRow) => {
      const markup = renderToStaticMarkup(createElement("table", null, createElement("tbody", null, createElement("tr", null, createElement(TaskCells, { row: item })))));
      return markup.split("<td").slice(1)[COLUMNS.findIndex((column) => column.id === "status")]!;
    };
    const small = "<span class=\"block text-xs text-muted-foreground\">";
    expect(statusTd(row({ flags: ["no_test_patch"], cause: "manual_tests_only" }))).toContain(`<span>No tests in the PR</span>${small}Tested by hand</span></td>`);
    expect(statusTd(row({ flags: ["no_test_patch"] }))).toContain("<span>No tests in the PR</span></td>");
    // A validated row with a reason stored: the detail line only.
    const validated = statusTd(row({ validationStatus: "validated", provingTests: 1, flaky: 1, cause: "other" }));
    expect(validated).toContain(`<span>Validated</span>${small}1 proving test · 1 flaky</span></td>`);
    expect(validated).not.toContain("Other (see the note)");
  });

  it("the Why filter: Any, Not set (not validated and no reason), and each reason", () => {
    const rows = [
      row({ id: "a", cause: "manual_tests_only" }),
      row({ id: "b" }),
      row({ id: "c", validationStatus: "validated" }),
      row({ id: "d", validationStatus: "rejected", cause: "outside_pr" }),
      row({ id: "e", validationStatus: "rejected" }),
    ];
    const ids = (filter: Filters["cause"]) => visibleRows(rows, { ...DEFAULT_FILTERS, cause: filter }, null).map((item) => item.id);
    expect(ids("any")).toEqual(["a", "b", "c", "d", "e"]);
    expect(ids("not_set")).toEqual(["b", "e"]);
    expect(ids("manual_tests_only")).toEqual(["a"]);
    expect(ids("outside_pr")).toEqual(["d"]);
    expect(ids("other")).toEqual([]);
    expect(matchesCause(row({ validationStatus: "validated", cause: "other" }), "other")).toBe(false);
    expect(DEFAULT_FILTERS.cause).toBe("any");
    const markup = renderToStaticMarkup(createElement(TaskFilters, { rows, filters: DEFAULT_FILTERS, onChange: () => {}, causeReady: true }));
    const select = markup.slice(markup.indexOf(">Why</span>"));
    const options = [...select.slice(0, select.indexOf("</select>")).matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((match) => match[1]!.replaceAll("&#x27;", "'"));
    expect(options).toEqual(["Any", "Not set", ...CAUSES.map((cause) => cause.label)]);
  });

  it("sorting by Status keeps the box's order; within one status, rows with a reason come first, in the reasons' order, both ways", () => {
    const rows = [
      row({ id: "t-none", flags: ["no_test_patch"] }),
      row({ id: "t-other", flags: ["no_test_patch"], cause: "other" }),
      row({ id: "valid", validationStatus: "validated", cause: "outside_pr" }),
      row({ id: "t-hand", flags: ["no_test_patch"], cause: "manual_tests_only" }),
      row({ id: "n-none" }),
      row({ id: "n-wait", cause: "waiting_on_student" }),
      row({ id: "t-hand-2", flags: ["no_test_patch"], cause: "manual_tests_only" }),
    ];
    const ids = (direction: "asc" | "desc") => sortTaskRows(rows, { key: "status", direction }).map((item) => item.id);
    expect(ids("asc")).toEqual(["valid", "t-hand", "t-hand-2", "t-other", "t-none", "n-wait", "n-none"]);
    expect(ids("desc")).toEqual(["n-wait", "n-none", "t-hand", "t-hand-2", "t-other", "t-none", "valid"]);
    // The separate sort is gone.
    expect(TASK_SORT_KEYS).not.toContain("cause");
  });

  it("the box shows a line's causes under its count, only when one of its tasks has a cause", () => {
    const tasks = [
      ...Array.from({ length: 5 }, (_, index) => row({ id: `h${index}`, flags: ["no_test_patch"], cause: "manual_tests_only" })),
      row({ id: "p1", flags: ["no_test_patch"], cause: "outside_pr" }),
      row({ id: "p2", flags: ["no_test_patch"], cause: "outside_pr" }),
      row({ id: "n", flags: ["no_test_patch"] }),
    ];
    const line = summarize(tasks).lines.find((item) => item.key === "no_tests")!;
    expect(causeSplit(line)).toBe("5 tested by hand, 2 with no pull request, 1 not set");
    expect(causeSplit({ tasks: [row(), row()] })).toBeNull();
    expect(causeSplit({ tasks: [row({ cause: "other" })] })).toBe("1 other");
    const markup = renderToStaticMarkup(createElement(SummaryBoxView, { rows: tasks, people: "students", selected: "all", open: null, onToggle: () => {}, idBase: "b", onPick: () => {} }));
    expect(markup).toContain("5 tested by hand, 2 with no pull request, 1 not set");
  });

  it("there is no column for it; the filter is left out while the columns are missing", () => {
    expect(COLUMNS.map((column) => column.id)).not.toContain("cause");
    const cells = renderToStaticMarkup(createElement("table", null, createElement("tbody", null, createElement("tr", null, createElement(TaskCells, { row: row({ cause: "outside_pr" }) })))));
    expect(cells.match(/<td/g)).toHaveLength(COLUMNS.length);
    expect(cells).toContain("Pushed with no pull request");
    const filters = (causeReady: boolean) => renderToStaticMarkup(createElement(TaskFilters, { rows: [row()], filters: DEFAULT_FILTERS, onChange: () => {}, causeReady }));
    expect(filters(true)).toContain(">Why</span>");
    for (const cause of CAUSES) expect(filters(true)).toContain(`>${cause.label.replaceAll("'", "&#x27;")}</option>`);
    expect(filters(false)).not.toContain(">Why</span>");
  });

  it("no text a person reads says \"cause\": the table, its help, the filters, the box and the opened row", async () => {
    // Every page text and every reason's words.
    for (const value of Object.values(TASK_TABLE_TEXT)) if (typeof value === "string") expect(value).not.toMatch(/cause/i);
    for (const value of Object.values(TASK_TABLE_TEXT.columns)) expect(value).not.toMatch(/cause/i);
    for (const cause of CAUSES) for (const text of [cause.label, cause.short, cause.takes, cause.counted]) expect(text).not.toMatch(/cause/i);
    // The rendered table: the header with every help panel, rows with a reason, the filters, the box with a list open.
    const rows = [row({ id: "a", flags: ["no_test_patch"], cause: "manual_tests_only" }), row({ id: "b", flags: ["no_test_patch"] }), row({ id: "c", validationStatus: "validated", cause: "other" })];
    const markups = [
      renderToStaticMarkup(createElement("table", null, createElement(Header, { sort: { key: "status", direction: "asc" }, onSort: () => {} }))),
      ...rows.map((item) => renderToStaticMarkup(createElement("table", null, createElement("tbody", null, createElement("tr", null, createElement(TaskCells, { row: item })))))),
      renderToStaticMarkup(createElement(TaskFilters, { rows, filters: DEFAULT_FILTERS, onChange: () => {}, causeReady: true })),
      renderToStaticMarkup(createElement(TaskFilters, { rows, filters: { ...DEFAULT_FILTERS, cause: "not_set" }, onChange: () => {}, causeReady: true })),
      renderToStaticMarkup(createElement(SummaryBoxView, { rows, people: "students", selected: "no_tests", open: "no_tests", onToggle: () => {}, idBase: "b", onPick: () => {} })),
      renderToStaticMarkup(createElement(StatusHelp)),
    ];
    // The opened row with a reason set, and the control in each of its states.
    Object.assign(state.tables.cse_benchmark_task_sources!.find((item) => item.id === "src-3")!, { staff_cause: "other", staff_cause_note: "A note.", staff_cause_by: "ta-one@ucsc.edu", staff_cause_at: "2026-11-28T10:00:00Z" });
    const open = await detail("src-3");
    expect(showsCauseControl(open)).toBe(true);
    markups.push(renderToStaticMarkup(createElement(TaskDetailView, { detail: open })));
    const view = (props: Partial<Parameters<typeof CauseSectionView>[0]>) => renderToStaticMarkup(createElement(CauseSectionView, {
      detail: { id: "src-3", cause: open.cause }, draft: "other", note: "", save: { status: "idle" }, onDraft: () => {}, onNote: () => {}, onSave: () => {}, ...props,
    }));
    markups.push(view({}), view({ save: { status: "saving" } }), view({ save: { status: "saved" } }), view({ save: { status: "failed", message: "down" } }), view({ note: "x".repeat(201) }));
    // Every message the route can send back, as the opened row shows it after a failed save.
    const routeMessages = Object.values(CAUSE_ERRORS);
    expect(routeMessages).toContain("Could not save the reason.");
    for (const message of routeMessages) markups.push(view({ save: { status: "failed", message } }));
    for (const markup of markups) expect(markup).not.toMatch(/cause/i);
    // The control reads "Why", with its line, and its empty choice is still "Not set".
    const control = view({ draft: "" });
    expect(control).toContain(">Why</h4>");
    expect(control).toContain("Why this task cannot be used. For the benchmark only; it does not change a grade or a download.");
    expect(control).toMatch(/<select id="why-src-3" aria-labelledby="why-src-3-heading" aria-describedby="why-src-3-help"/);
    expect(control).toContain("<option value=\"\" selected=\"\">Not set</option>");
  });

  it("the list sends each row's cause key, none for a validated row, and never the note, who or when", async () => {
    const sources = state.tables.cse_benchmark_task_sources!;
    Object.assign(sources.find((item) => item.id === "src-3")!, { staff_cause: "outside_pr", staff_cause_note: "SECRET_CAUSE_NOTE", staff_cause_by: "ta-one@ucsc.edu", staff_cause_at: "2026-11-28T10:00:00Z" });
    Object.assign(sources.find((item) => item.id === "src-1")!, { staff_cause: "other", staff_cause_note: "old note" });
    const response = await listRequest();
    const raw = await response.text();
    const body = JSON.parse(raw) as { rows: TaskTableRow[]; causeReady: boolean };
    expect(body.causeReady).toBe(true);
    const byId = new Map(body.rows.map((item) => [item.id, item]));
    expect(byId.get("src-3")!.cause).toBe("outside_pr");
    expect(byId.get("src-1")!.cause).toBeNull();
    expect(byId.get("src-4")!.cause).toBeNull();
    for (const text of ["SECRET_CAUSE_NOTE", "old note", "2026-11-28"]) expect(raw).not.toContain(text);
    const sourceCalls = state.calls.filter((call) => call.table === "cse_benchmark_task_sources" && call.columns.startsWith("id,"));
    expect(sourceCalls.map((call) => call.columns)).toEqual(["id,instance_id,user_id,assignment_submission_id,task_slot,validation_status,flags,staff_cause"]);
  });

  it("the opened row carries the note, who and when; a validated row shows no control and no stored cause", async () => {
    Object.assign(state.tables.cse_benchmark_task_sources!.find((item) => item.id === "src-3")!, { staff_cause: "other", staff_cause_note: "Tests are in a gist.", staff_cause_by: "ta-one@ucsc.edu", staff_cause_at: "2026-11-28T10:00:00Z" });
    Object.assign(state.tables.cse_benchmark_task_sources!.find((item) => item.id === "src-1")!, { staff_cause: "other", staff_cause_note: "kept in the database" });
    const open = await detail("src-3");
    expect(open.causeReady).toBe(true);
    expect(open.cause).toEqual({ key: "other", note: "Tests are in a gist.", by: "ta-one@ucsc.edu", at: "2026-11-28T10:00:00Z" });
    expect(showsCauseControl(open)).toBe(true);
    const markup = renderToStaticMarkup(createElement(TaskDetailView, { detail: open }));
    expect(markup).toContain("What it would take: See the note");
    expect(markup).toContain("Note: Tests are in a gist.");
    expect(markup).toContain("Set by ta-one@ucsc.edu on Nov 28, 2026.");
    expect(markup).toContain("<option value=\"\">Not set</option>");
    const validated = await detail("src-1");
    expect(validated.cause).toBeNull();
    expect(showsCauseControl(validated)).toBe(false);
    expect(renderToStaticMarkup(createElement(TaskDetailView, { detail: validated }))).not.toContain("What it would take");
    expect(state.writes).toBe(0);
  });

  it("the page loads as today when the cause columns are missing: no cause read, no control", async () => {
    state.missing = new Set(["staff_cause", "staff_cause_note", "staff_cause_by", "staff_cause_at"]);
    const response = await listRequest();
    expect(response.status).toBe(200);
    const body = await response.json() as { rows: TaskTableRow[]; causeReady: boolean };
    expect(body.causeReady).toBe(false);
    expect(body.rows).toHaveLength(5);
    expect(body.rows.every((item) => item.cause === null)).toBe(true);
    const open = await detail("src-3");
    expect(open).toMatchObject({ causeReady: false, cause: null });
    expect(showsCauseControl(open)).toBe(false);
    expect(renderToStaticMarkup(createElement(TaskDetailView, { detail: open }))).not.toContain(">Why</h4>");
    // Only the one check names the cause columns.
    for (const call of state.calls.filter((item) => item.columns.includes("staff_cause"))) expect(call.columns).toBe("staff_cause,staff_cause_note,staff_cause_by,staff_cause_at");
  });

  it("any other error on the check is a 500, as every read", async () => {
    state.fail.add("cse_benchmark_task_sources");
    expect((await listRequest()).status).toBe(500);
  });

  it("the control: Not set and the six causes, a note, Save, and the lines when set", () => {
    const view = (props: Partial<Parameters<typeof CauseSectionView>[0]> = {}) => renderToStaticMarkup(createElement(CauseSectionView, {
      detail: { id: "src-3", cause: null }, draft: "", note: "", save: { status: "idle" }, onDraft: () => {}, onNote: () => {}, onSave: () => {}, ...props,
    }));
    const empty = view();
    expect(empty.match(/<option/g)).toHaveLength(7);
    expect(empty).toContain(">Save</button>");
    expect(empty).toContain(`maxLength="${CAUSE_NOTE_MAX}"`);
    expect(empty).not.toContain("Set by");
    expect(view({ note: "x".repeat(201) })).toContain("The note can be at most 200 characters.");
    expect(view({ save: { status: "failed", message: "down" } })).toContain("This could not be saved: down");
    expect(causeLines({ key: "waiting_on_student", note: null, by: "prof-x@ucsc.edu", at: "2026-11-27T00:00:00Z" })).toEqual(["What it would take: An answer from the student", "Set by prof-x@ucsc.edu on Nov 27, 2026."]);
    expect(causeLines(null)).toEqual([]);
  });
});

// ---- 8. More of what the validator knows (#468) ----

describe("8. run time, flaky and removed tests (#468)", () => {
  it("run time reads in minutes and seconds, or Not recorded", () => {
    expect(runTimeText(125)).toBe("2 min 5 s");
    expect(runTimeText(45)).toBe("45 s");
    expect(runTimeText(0)).toBe("0 s");
    expect(runTimeText(3600)).toBe("60 min 0 s");
    expect(runTimeText(null)).toBe("Not recorded");
    expect(runTimeText(-1)).toBe("Not recorded");
  });

  it("run time sorts as a number, longest first, Not recorded last both ways", () => {
    const rows = [row({ id: "none" }), row({ id: "short", seconds: 45 }), row({ id: "long", seconds: 125 }), row({ id: "mid", seconds: 60 })];
    expect(nextTaskSort(null, "runTime")).toEqual({ key: "runTime", direction: "desc" });
    expect(sortTaskRows(rows, { key: "runTime", direction: "desc" }).map((item) => item.id)).toEqual(["long", "mid", "short", "none"]);
    expect(sortTaskRows(rows, { key: "runTime", direction: "asc" }).map((item) => item.id)).toEqual(["short", "mid", "long", "none"]);
  });

  it("the Status line adds flaky and removed tests when over 0, on a validated row only", () => {
    expect(statusCell(row({ validationStatus: "validated", provingTests: 2 })).detail).toBe("2 proving tests");
    expect(statusCell(row({ validationStatus: "validated", provingTests: 2, flaky: 1, removedTests: 3 })).detail).toBe("2 proving tests · 1 flaky · 3 removed by the test patch");
    expect(statusCell(row({ validationStatus: "validated", provingTests: 1, removedTests: 1 })).detail).toBe("1 proving test · 1 removed by the test patch");
    expect(statusCell(row({ flaky: 2 })).detail).toBeNull();
  });

  it("the Run time column follows Gold check (#470), with help; there is no Flaky column", () => {
    const ids = COLUMNS.map((column) => column.id);
    expect(ids.indexOf("runTime")).toBe(ids.indexOf("gold") + 1);
    expect(ids).not.toContain("flaky");
    expect(COLUMNS.find((column) => column.id === "runTime")).toMatchObject({ sort: "runTime", label: "Run time", help: TASK_TABLE_TEXT.runTimeHelp });
    const cell = renderToStaticMarkup(createElement("table", null, createElement("tbody", null, createElement("tr", null, createElement(TaskCells, { row: row({ seconds: 125 }) })))));
    expect(cell).toContain(">2 min 5 s</td>");
  });

  it("the list reads the three numbers from validation_detail; a detail written before #468 reads as not recorded", async () => {
    const tasks = state.tables.cse_benchmark_tasks!;
    const first = tasks.find((item) => item.instance_id === "kettle-co__kettle-app-US-1-T-1")!;
    first.validation_detail = { ...(first.validation_detail as object), seconds: 125, counts: { absent_to_pass: 0, flaky: 2, proof_outside_test_patch: 0, removed_by_test_patch: 1 } };
    const rows = await listRows();
    expect(rows.find((item) => item.id === "src-1")).toMatchObject({ seconds: 125, flaky: 2, removedTests: 1 });
    // src-4's detail has neither field.
    expect(rows.find((item) => item.id === "src-4")).toMatchObject({ seconds: null, flaky: 0, removedTests: 0 });
    const open = await detail("src-1");
    expect(open.removedTests).toBe(1);
    const markup = renderToStaticMarkup(createElement(TestsSection, { detail: open }));
    expect(markup).toContain("The test patch removed 1 test that passed before. They are not counted as broken.");
    expect(renderToStaticMarkup(createElement(TestsSection, { detail: { ...open, removedTests: 0 } }))).not.toContain("The test patch removed");
    expect(TASK_TABLE_TEXT.removedLine(2)).toBe("The test patch removed 2 tests that passed before. They are not counted as broken.");
  });
});

// ---- 9. Three small faults (#468) ----

describe("9. coverage that could not be measured, and the tiles (#468)", () => {
  const unavailable = { status: "unavailable" as const, covered: 0, executable: 0 };

  it("an unavailable run reads Not measured and sorts with the rows that have no value", () => {
    expect(coverageCell(row({ coverage: unavailable }))).toEqual({ main: "Not measured", detail: null, untested: null });
    const rows = [row({ id: "u", coverage: unavailable }), row({ id: "m", coverage: { status: "measured", covered: 0, executable: 4 } }), row({ id: "n" })];
    expect(sortTaskRows(rows, { key: "coverage", direction: "desc" }).map((item) => item.id)).toEqual(["m", "u", "n"]);
    expect(sortTaskRows(rows, { key: "coverage", direction: "asc" }).map((item) => item.id)).toEqual(["m", "u", "n"]);
  });

  it("its untested files show only when the import check found them, and say so", () => {
    expect(coverageCell(row({ coverage: unavailable, untestedFiles: 3, untestedSource: "imports" })).untested).toBe("3 untested files, from the import check");
    expect(coverageCell(row({ coverage: unavailable, untestedFiles: 1, untestedSource: null })).untested).toBe("1 untested file, from the import check");
    expect(coverageCell(row({ coverage: unavailable, untestedFiles: 2, untestedSource: "coverage" })).untested).toBeNull();
    // A measured run keeps its plain line.
    expect(coverageCell(row({ coverage: { status: "measured", covered: 1, executable: 2 }, untestedFiles: 2, untestedSource: "coverage" })).untested).toBe("2 untested files");
  });

  it("the opened row says the run could not measure the task, with its reason, and where the untested list came from", () => {
    const run: CoverageDetail = { status: "unavailable", reason: "no proving test file to run", files: [], filesChanged: 3, filesRun: 0, linesCovered: 0, linesExecutable: 0 };
    expect(coverageNotes(run)).toEqual(["The coverage run could not measure this task.", "The coverage run says: no proving test file to run"]);
    const validation = { validatedAt: null, repoSource: null, untestedFiles: ["src/a.ts"], untestedSource: "imports" as const };
    expect(untestedNote({ coverage: run, validation })).toBe(TASK_TABLE_TEXT.untestedFromImports);
    expect(untestedNote({ coverage: run, validation: { ...validation, untestedFiles: [] } })).toBeNull();
    expect(untestedNote({ coverage: { ...run, status: "measured" }, validation })).toBeNull();
  });

  it("the list reads where the untested files came from", async () => {
    const task = state.tables.cse_benchmark_tasks!.find((item) => item.instance_id === "kettle-co__kettle-app-US-1-T-1")!;
    task.validation_detail = { fix_coverage: { status: "unavailable", reason: "no report", files: [], files_changed: 2, files_run: 0, lines_covered: 0, lines_executable: 0 }, untested_files: ["src/timer.ts"], untested_files_source: "imports" };
    const one = (await listRows()).find((item) => item.id === "src-1")!;
    expect(one).toMatchObject({ coverage: { status: "unavailable" }, untestedFiles: 1, untestedSource: "imports" });
    expect(coverageCell(one).untested).toBe("1 untested file, from the import check");
    const open = await detail("src-1");
    expect(open.validation?.untestedSource).toBe("imports");
    expect(renderToStaticMarkup(createElement(TaskDetailView, { detail: open }))).toContain(TASK_TABLE_TEXT.untestedFromImports);
  });

  it("the tiles: students' current attempts only, Captured tasks and Unique instances kept, Validated and consented as the box's foot line", () => {
    const source = (id: string, submission: string, user: string, status: "candidate" | "validated" | "rejected", instance = id) =>
      ({ instance_id: instance, user_id: user, assignment_submission_id: submission, task_slot: 1, validation_status: status, flags: ["x"], created_at: "" });
    const sources = [
      source("a", "cur-1", "u-yes", "validated"), source("b", "cur-1", "u-no", "validated"), source("c", "cur-2", "u-yes", "rejected"),
      source("d", "cur-2", "u-yes", "candidate", "a"), source("old", "old-1", "u-yes", "validated"),
      // A staff member's validated, consented task: not counted (#470).
      source("ta", "cur-3", "u-ta", "validated"),
    ];
    expect(tileCounts(sources, new Set(["u-yes", "u-ta"]), new Set(["cur-1", "cur-2", "cur-3"]), new Set(["u-ta"]))).toEqual({ sources: 4, instances: 3, consented: 3, candidate: 1, validated: 2, rejected: 1, validatedConsented: 1 });
    expect(tileCounts(sources, new Set(["u-yes", "u-ta"]), new Set(["cur-1", "cur-2", "cur-3"]), new Set()).validatedConsented).toBe(2);
    const rows = [row({ validationStatus: "validated", consent: "yes" }), row({ validationStatus: "validated", consent: "no" }), row({ validationStatus: "rejected", consent: "yes" })];
    expect(consentCounts(rows).consented).toBe(1);
  });

  it("the staff rule is one function: a role's email in any case, never an empty email (#470)", () => {
    const isStaff = staffRule([{ email: "TA-One@ucsc.edu" }, { email: null }]);
    expect(isStaff("ta-one@UCSC.edu")).toBe(true);
    expect(isStaff("ann.example@ucsc.edu")).toBe(false);
    expect(isStaff("")).toBe(false);
    const loader = readFileSync(path.resolve(__dirname, "../lib/cse115a/benchmark/loadTaskTable.ts"), "utf8");
    expect(loader).toContain("staff: isStaff(email),");
  });

  it("the tiles and the box, built from the same course: staff are not counted, and Validated and consented equals the box's foot line (#470)", async () => {
    // A staff task and a student task, both validated and both consented.
    state.tables.cse_research_consent!.push({ course_id: "course-1", user_id: "u-ta", consented: true, consent_version: CONSENT_VERSION });
    state.tables.cse_benchmark_task_sources!.find((item) => item.id === "src-5")!.validation_status = "validated";
    const response = await tilesGet(new Request("http://localhost/api/cse115a/instructor/courses/CSE115A-EX/benchmark"), { params: Promise.resolve({ slug: "CSE115A-EX" }) });
    expect(response.status).toBe(200);
    const tiles = (await response.json() as { counts: ReturnType<typeof tileCounts> }).counts;
    const rows = await listRows();
    expect(rows.find((item) => item.id === "src-5")).toMatchObject({ staff: true, validationStatus: "validated", consent: "yes" });
    const students = rows.filter((item) => matchesPeople(item, "students"));
    const everyone = rows.filter((item) => matchesPeople(item, "everyone"));
    // Staff are not counted.
    expect(tiles.sources).toBe(students.length);
    expect(tiles.validated).toBe(students.filter((item) => item.validationStatus === "validated").length);
    expect(tiles.consented).toBe(students.filter((item) => item.consent === "yes").length);
    expect(consentCounts(everyone).consented).toBe(tiles.validatedConsented + 1);
    // "Validated and consented" is the box's foot line with People on "Students only", its default.
    expect(DEFAULT_FILTERS.people).toBe("students");
    expect(tiles.validatedConsented).toBe(consentCounts(students).consented);
    const box = renderToStaticMarkup(createElement(SummaryBoxView, { rows: students, people: "students", selected: "all", open: null, onToggle: () => {}, idBase: "b", onPick: () => {} }));
    expect(box).toContain(`<p>${TASK_TABLE_TEXT.validatedConsented(tiles.validatedConsented)}</p>`);
    expect(tiles.validatedConsented).toBe(1);
  });
});

// ---- 9b. A narrower table (#470) ----

describe("9b. narrower Team and Sprint columns (#470)", () => {
  const teamCell = (team: string) => renderToStaticMarkup(createElement("table", null, createElement("tbody", null, createElement("tr", null, createElement(TaskCells, { row: row({ team }) })))));

  it("Team shows at most 14 characters, then …; the title holds the full name", () => {
    expect(TEAM_NAME_MAX).toBe(14);
    const fourteen = "abcdefghijklmn";
    expect(shortTeamName(fourteen)).toBe(fourteen);
    expect(shortTeamName("abcdefghijklmno")).toBe("abcdefghijklmn…");
    expect(shortTeamName("abcdefghijklmnopqrstuvwxyz1234")).toBe("abcdefghijklmn…");
    expect(teamCell(`kettle-co/${fourteen}`)).toContain(`title="kettle-co/${fourteen}" class="text-primary underline">${fourteen}</a>`);
    expect(teamCell("kettle-co/abcdefghijklmno")).toContain("title=\"kettle-co/abcdefghijklmno\" class=\"text-primary underline\">abcdefghijklmn…</a>");
    const thirty = teamCell("kettle-co/abcdefghijklmnopqrstuvwxyz1234");
    expect(thirty).toContain("title=\"kettle-co/abcdefghijklmnopqrstuvwxyz1234\" class=\"text-primary underline\">abcdefghijklmn…</a>");
    expect(thirty).toMatch(/<td class="whitespace-nowrap px-3 py-3"><a href="https:\/\/github.com\/kettle-co\/abcdefghijklmnopqrstuvwxyz1234"/);
  });

  it("sorting and the Team filter use the full name", () => {
    // Two names that are the same in their first 14 characters.
    const rows = [row({ id: "z", team: "kettle-co/abcdefghijklmn-zeta" }), row({ id: "a", team: "kettle-co/abcdefghijklmn-alpha" })];
    expect(sortTaskRows(rows, { key: "team", direction: "asc" }).map((item) => item.id)).toEqual(["a", "z"]);
    expect(visibleRows(rows, { ...DEFAULT_FILTERS, team: "kettle-co/abcdefghijklmn-zeta" }, null).map((item) => item.id)).toEqual(["z"]);
    expect(teamOptions(rows)).toEqual(["kettle-co/abcdefghijklmn-alpha", "kettle-co/abcdefghijklmn-zeta"]);
    const filters = renderToStaticMarkup(createElement(TaskFilters, { rows, filters: DEFAULT_FILTERS, onChange: () => {}, causeReady: true }));
    expect(filters).toContain(">abcdefghijklmn-alpha</option>");
    expect(filters).toContain(">abcdefghijklmn-zeta</option>");
  });

  it("the Sprint heading reads Spr, titled Sprint, and says Sprint to a screen reader; the cell and the filter are unchanged", () => {
    const header = renderToStaticMarkup(createElement("table", null, createElement(Header, { sort: null, onSort: () => {} })));
    expect(header).toContain("<button type=\"button\" title=\"Sprint\" class=\"inline-flex items-center gap-1 whitespace-nowrap uppercase tracking-wide hover:text-foreground\"><span aria-hidden=\"true\">Spr</span><span class=\"sr-only\">Sprint</span><span aria-hidden=\"true\">↕</span></button>");
    expect(COLUMNS[0]).toMatchObject({ id: "assignment", label: "Sprint", short: "Spr" });
    expect(COLUMNS.filter((column) => column.short).map((column) => column.id)).toEqual(["assignment"]);
    const cells = renderToStaticMarkup(createElement("table", null, createElement("tbody", null, createElement("tr", null, createElement(TaskCells, { row: row({ assignment: 3 }) })))));
    expect(cells.startsWith("<table><tbody><tr><td class=\"px-3 py-3 tabular-nums\">3</td>")).toBe(true);
    expect(TASK_TABLE_TEXT.assignmentLabel).toBe("Sprint");
    expect(renderToStaticMarkup(createElement(TaskFilters, { rows: [row()], filters: DEFAULT_FILTERS, onChange: () => {} }))).toContain(">Sprint</span>");
  });

  it("the table is 1640 pixels at least, down from 1800", () => {
    const component = readFileSync(path.resolve(__dirname, "../components/cse115a/instructor/BenchmarkTaskTable.tsx"), "utf8");
    expect(component).toContain("<table className=\"w-full min-w-[1640px] text-left text-sm\">");
    expect(component).not.toContain("min-w-[1800px]");
  });
});

// ---- 10. Task file size (#468) ----

describe("10. task file size (#468)", () => {
  it("counts top-level list items, not nested ones", () => {
    expect(sectionItems("- one\n- two\n  - nested\n    - deeper\n- three")).toBe(3);
    expect(sectionItems("1. one\n2) two\n   1. nested\n* star\n+ plus\n - one space in")).toBe(5);
    expect(sectionItems("- [ ] a checkbox\n- [x] done")).toBe(2);
  });

  it("counts table body rows, not the header or the separator", () => {
    expect(sectionItems("| # | Criterion |\n|---|---|\n| 1 | Beeps |\n| 2 | Stops |\n| 3 | Quiet |")).toBe(3);
    expect(sectionItems("Criterion | Check\n:-- | --:\nBeeps | yes\nStops | yes")).toBe(2);
    expect(sectionItems("Intro line.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- and a list item")).toBe(2);
  });

  it("a section of plain paragraphs is prose; an empty one is 0; nothing inside a code fence counts", () => {
    expect(sectionItems("The kettle should beep.\n\nIt should stop after ten seconds.")).toBe("prose");
    expect(sectionItems("   ")).toBe(0);
    expect(sectionItems("```\n- not an item\n| a | b |\n|---|---|\n| 1 | 2 |\n```\nText.")).toBe("prose");
  });

  it("words are pieces holding a letter or digit, across all four sections", () => {
    expect(wordCount("| # | Criterion |\n|---|---|\n| 1 | It beeps |")).toBe(4);
    expect(taskFileCounts({ description: "Two words", specs: "- one spec", requirements: "", acceptanceCriteria: "Prose here." })).toEqual({ words: 6, criteria: "prose", specs: 1 });
    expect(taskFileText({ words: 412, criteria: 6, specs: 4 })).toBe("412 words · 6 criteria · 4 specs");
    expect(taskFileText({ words: 1, criteria: 1, specs: "prose" })).toBe("1 word · 1 criterion · specs in prose");
    expect(taskFileText(null)).toBe("Not recorded");
  });

  it("the Task file column follows Task, sorts by words, longest first, none last", () => {
    const ids = COLUMNS.map((column) => column.id);
    expect(ids.indexOf("taskFile")).toBe(ids.indexOf("task") + 1);
    expect(COLUMNS.find((column) => column.id === "taskFile")).toMatchObject({ sort: "taskFile", label: "Task file", help: "How long the task file is. A look-here number, not a quality score." });
    const rows = [row({ id: "none" }), row({ id: "short", taskFile: { words: 5, criteria: 1, specs: 1 } }), row({ id: "long", taskFile: { words: 900, criteria: "prose", specs: 8 } })];
    expect(nextTaskSort(null, "taskFile")).toEqual({ key: "taskFile", direction: "desc" });
    expect(sortTaskRows(rows, { key: "taskFile", direction: "desc" }).map((item) => item.id)).toEqual(["long", "short", "none"]);
    expect(sortTaskRows(rows, { key: "taskFile", direction: "asc" }).map((item) => item.id)).toEqual(["short", "long", "none"]);
  });

  it("the list and the opened row send the three numbers, never the task file's text", async () => {
    const sub = state.tables.cse_assignment_submissions!.find((item) => item.id === "sub-ann-1")!;
    const first = (sub.snapshot as { tasks: Array<Record<string, unknown>> }).tasks[0]!;
    first.spec = { title: "Kettle alarm", description: "SECRET_DESCRIPTION the kettle beeps", specs: "- SECRET_SPEC one\n- two\n  - nested", requirements: "SECRET_REQUIREMENT", acceptanceCriteria: "| # | c |\n|---|---|\n| 1 | SECRET_CRITERION |" };
    const response = await listRequest();
    const raw = await response.text();
    const one = (JSON.parse(raw) as { rows: TaskTableRow[] }).rows.find((item) => item.id === "src-1")!;
    expect(one.taskFile).toEqual({ words: 12, criteria: 1, specs: 2 });
    for (const text of ["SECRET_DESCRIPTION", "SECRET_SPEC", "SECRET_REQUIREMENT", "SECRET_CRITERION"]) expect(raw).not.toContain(text);
    // A snapshot task with no stored sections (the fixture's others) reads as not recorded.
    expect((JSON.parse(raw) as { rows: TaskTableRow[] }).rows.find((item) => item.id === "src-2")!.taskFile).toBeNull();
    const detailResponse = await detailRequest("src-1");
    const detailRaw = await detailResponse.text();
    const open = (JSON.parse(detailRaw) as { task: TaskDetail }).task;
    expect(open.taskFile).toEqual(one.taskFile);
    for (const text of ["SECRET_DESCRIPTION", "SECRET_SPEC", "SECRET_REQUIREMENT", "SECRET_CRITERION"]) expect(detailRaw).not.toContain(text);
    expect(renderToStaticMarkup(createElement(TaskDetailView, { detail: open }))).toContain("12 words · 1 criterion · 2 specs");
  });
});
