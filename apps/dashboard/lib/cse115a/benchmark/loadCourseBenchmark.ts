import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { BenchmarkInstance } from "./buildInstance";
import type { ExportCandidate } from "./exportJsonl";
import { countsAsConsent } from "@/lib/cse115a/consent";

const PAGE = 500;

export type SourceRow = {
  instance_id: string;
  user_id: string;
  assignment_submission_id: string;
  task_slot: number;
  validation_status: "candidate" | "validated" | "rejected";
  flags: string[];
  created_at: string;
};

export async function allRows<T>(query: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return rows;
  }
}

/** A course's benchmark sources with each student's current consent. */
export async function loadCourseSources(db: SupabaseClient, courseId: string) {
  const [sources, consent] = await Promise.all([
    allRows<SourceRow>((from, to) => db.from("cse_benchmark_task_sources")
      .select("instance_id,user_id,assignment_submission_id,task_slot,validation_status,flags,created_at")
      .eq("course_id", courseId).order("created_at").range(from, to)),
    allRows<{ user_id: string; consented: boolean; consent_version: string }>((from, to) => db.from("cse_research_consent")
      .select("user_id,consented,consent_version").eq("course_id", courseId).range(from, to)),
  ]);
  // Only a yes to the current, approved wording counts.
  const consented = new Set(consent.filter(countsAsConsent).map((row) => row.user_id));
  return { sources, consented };
}

/** The ids of a course's current attempts: submissions not superseded by a later one (`superseded_at is null`). */
export async function loadCurrentSubmissionIds(db: SupabaseClient, courseId: string): Promise<Set<string>> {
  const rows = await allRows<{ id: string }>((from, to) => db.from("cse_assignment_submissions")
    .select("id").eq("course_id", courseId).is("superseded_at", null).order("id").range(from, to));
  return new Set(rows.map((row) => String(row.id)));
}

/**
 * Whether a course member is staff, by the task table's rule (#445): their UCSC email is in `cse_course_roles`, any
 * case. A member with no email is not staff. The table's `staff` and the tiles (#470) both use this.
 */
export function staffRule(roles: ReadonlyArray<{ email?: unknown }>): (email: string) => boolean {
  const staffEmails = new Set(roles.map((row) => String(row.email ?? "").toLowerCase()));
  return (email) => email !== "" && staffEmails.has(email.toLowerCase());
}

/** The user ids of a course's staff members, by `staffRule`. */
export async function loadStaffUserIds(db: SupabaseClient, courseId: string): Promise<Set<string>> {
  const [members, roles] = await Promise.all([
    allRows<{ user_id: string; ucsc_email: string | null }>((from, to) => db.from("cse_course_memberships").select("user_id,ucsc_email").eq("course_id", courseId).order("user_id").range(from, to)),
    allRows<{ email: string | null }>((from, to) => db.from("cse_course_roles").select("email").eq("course_id", courseId).order("email").range(from, to)),
  ]);
  const isStaff = staffRule(roles);
  return new Set(members.filter((row) => isStaff(String(row.ucsc_email ?? ""))).map((row) => String(row.user_id)));
}

/** The Benchmark page's tiles. */
export type TileCounts = { sources: number; instances: number; consented: number; candidate: number; validated: number; rejected: number; validatedConsented: number };

/**
 * The tiles (#468): current attempts only, as the "Validation results" box and the task table count them. Since #470
 * students' only (`staff`: the staff's user ids, by `staffRule`), as the box shows by default, so "Validated and
 * consented" is the box's foot line's number when People is "Students only". "Captured tasks" and "Unique instances"
 * keep their meaning (sources, and distinct instance ids among them).
 */
export function tileCounts(sources: readonly SourceRow[], consented: ReadonlySet<string>, current: ReadonlySet<string>, staff: ReadonlySet<string>): TileCounts {
  const listed = sources.filter((row) => current.has(String(row.assignment_submission_id)) && !staff.has(String(row.user_id)));
  const counts: TileCounts = { sources: listed.length, instances: new Set(listed.map((row) => row.instance_id)).size, consented: 0, candidate: 0, validated: 0, rejected: 0, validatedConsented: 0 };
  for (const row of listed) {
    counts[row.validation_status] += 1;
    if (consented.has(row.user_id)) counts.consented += 1;
    if (row.validation_status === "validated" && consented.has(row.user_id)) counts.validatedConsented += 1;
  }
  return counts;
}

/** Candidates for JSONL export: every instance with its sources in this course. */
export async function loadExportCandidates(db: SupabaseClient, courseId: string): Promise<ExportCandidate[]> {
  const { sources, consented } = await loadCourseSources(db, courseId);
  const ids = [...new Set(sources.map((row) => row.instance_id))];
  const instances: BenchmarkInstance[] = [];
  for (let index = 0; index < ids.length; index += 100) {
    const { data, error } = await db.from("cse_benchmark_tasks").select("*").in("instance_id", ids.slice(index, index + 100));
    if (error) throw new Error(error.message);
    instances.push(...(data as BenchmarkInstance[]));
  }
  return instances.map((instance) => ({
    instance,
    sources: sources.filter((row) => row.instance_id === instance.instance_id)
      .map((row) => ({ consented: consented.has(row.user_id), validationStatus: row.validation_status, flags: row.flags ?? [] })),
  }));
}

/**
 * Every benchmark task of a course with its stored repo and base commit (what the validator uses), for
 * the repo copies (#298): one per instance, every source counted whatever its consent, newest first,
 * each with its newest source's submission (the one a repo_copy job is attached to).
 */
export async function loadCourseCopyTasks(db: SupabaseClient, courseId: string): Promise<Array<{ instance_id: string; repo: string; base_commit: string; assignment_submission_id: string }>> {
  const { sources } = await loadCourseSources(db, courseId);
  const newest = new Map<string, string>();
  for (const row of [...sources].reverse()) if (!newest.has(row.instance_id)) newest.set(row.instance_id, row.assignment_submission_id);
  const ids = [...newest.keys()];
  const tasks: Array<{ instance_id: string; repo: string; base_commit: string }> = [];
  for (let index = 0; index < ids.length; index += 100) {
    const { data, error } = await db.from("cse_benchmark_tasks").select("instance_id,repo,base_commit").in("instance_id", ids.slice(index, index + 100));
    if (error) throw new Error(error.message);
    tasks.push(...((data ?? []) as typeof tasks));
  }
  const order = new Map(ids.map((id, index) => [id, index]));
  return tasks
    .sort((a, b) => order.get(a.instance_id)! - order.get(b.instance_id)!)
    .map((task) => ({ ...task, assignment_submission_id: newest.get(task.instance_id)! }));
}
