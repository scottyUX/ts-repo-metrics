import { NextResponse } from "next/server";
import { getSupabase } from "@/lib/supabase/server";
import { guardCourse } from "@/lib/cse115a/instructorApi";
import { saveCause, type CauseDb } from "@/lib/cse115a/benchmark/staffCause";

export const runtime = "nodejs";

type Params = { params: Promise<{ slug: string; id: string }> };

/**
 * Course staff: set, change or clear the cause on one task of this course that is not validated (#468). Body:
 * `{ cause: <key> | null, note?: string }`; null is "Not set" and clears all four cause columns. Writes those columns
 * only: never the status, a flag, the benchmark row or a grade, and no download carries them.
 */
export async function POST(request: Request, { params }: Params) {
  const { slug, id } = await params;
  const guard = await guardCourse(slug);
  if ("response" in guard) return guard.response;
  const body = await request.json().catch(() => null) as { cause?: unknown; note?: unknown } | null;
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Send the reason as JSON." }, { status: 400 });
  const outcome = await saveCause(getSupabase() as unknown as CauseDb, guard.course.id, id, body, guard.identity.email, new Date().toISOString());
  return NextResponse.json(outcome.body, { status: outcome.status });
}
