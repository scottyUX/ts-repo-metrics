import "server-only";
import { causeColumnsReady, storedCause, STAFF_CAUSE_COLUMNS, type TaskTableQuery } from "./loadTaskTable";
import { CAUSE_NOTE_MAX, isCauseKey, TASK_TABLE_TEXT, type CauseDetail } from "./taskTable";

// The cause staff set on a benchmark task that cannot be used (#468). It writes the four cause columns of one source
// row and nothing else: not the status, not a flag, not the benchmark row, not a grade, not `updated_at`. No download
// reads these columns. A validated task takes no cause. Who and when are kept, as the code-PR chooser keeps them.

/** The part of the Supabase client the write uses: the loaders' reads, plus one update by id and course. */
export type CauseDb = {
  from(table: string): {
    select(columns: string): TaskTableQuery;
    update(values: Record<string, unknown>): { eq(column: string, value: unknown): { eq(column: string, value: unknown): PromiseLike<{ error: unknown }> } };
  };
};

/** What the route sends back: a status and a JSON body. */
export type CauseOutcome = { status: number; body: { cause: CauseDetail | null } | { error: string } };

/** What the route says when it refuses or fails; the opened row shows it after "This could not be saved:", so it says "reason", never "cause" (#470). */
export const CAUSE_ERRORS = {
  notReady: "The reason columns are not in the database yet. Apply the migration first.",
  notFound: "This task is not in this course.",
  validated: "A validated task takes no reason.",
  unknownKey: "That is not one of the reasons.",
  badNote: "The note must be text.",
  noteTooLong: TASK_TABLE_TEXT.causeNoteTooLong(CAUSE_NOTE_MAX),
  failed: "Could not save the reason.",
} as const;

/**
 * Sets, changes or clears (`cause: null`, "Not set") one task's cause. `by` is the staff email, `now` the time.
 * Clearing sets all four columns to null. The note is trimmed; an empty note is stored as null.
 */
export async function saveCause(db: CauseDb, courseId: string, sourceId: string, body: { cause?: unknown; note?: unknown }, by: string, now: string): Promise<CauseOutcome> {
  const key = body.cause ?? null;
  if (key !== null && !isCauseKey(key)) return { status: 400, body: { error: CAUSE_ERRORS.unknownKey } };
  if (body.note !== undefined && body.note !== null && typeof body.note !== "string") return { status: 400, body: { error: CAUSE_ERRORS.badNote } };
  const note = typeof body.note === "string" ? body.note.trim() : "";
  if (note.length > CAUSE_NOTE_MAX) return { status: 400, body: { error: CAUSE_ERRORS.noteTooLong } };
  try {
    if (!(await causeColumnsReady(db))) return { status: 503, body: { error: CAUSE_ERRORS.notReady } };
    const { data, error } = await db.from("cse_benchmark_task_sources").select("id,validation_status").eq("course_id", courseId).eq("id", sourceId).range(0, 0);
    if (error) throw new Error("read failed");
    const source = (data ?? [])[0] as Record<string, unknown> | undefined;
    if (!source) return { status: 404, body: { error: CAUSE_ERRORS.notFound } };
    if (source.validation_status === "validated") return { status: 409, body: { error: CAUSE_ERRORS.validated } };
    const values = key === null
      ? { staff_cause: null, staff_cause_note: null, staff_cause_by: null, staff_cause_at: null }
      : { staff_cause: key, staff_cause_note: note || null, staff_cause_by: by, staff_cause_at: now };
    const written = await db.from("cse_benchmark_task_sources").update(values).eq("id", sourceId).eq("course_id", courseId);
    if (written.error) throw new Error("write failed");
    return { status: 200, body: { cause: storedCause({ validation_status: source.validation_status, ...values }) } };
  } catch {
    return { status: 500, body: { error: CAUSE_ERRORS.failed } };
  }
}

/** The columns this module writes: the four cause columns, nothing else. A test checks. */
export const CAUSE_WRITE_COLUMNS = STAFF_CAUSE_COLUMNS.split(",");
