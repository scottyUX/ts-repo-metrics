import { NextResponse } from "next/server";
import { getSupabase } from "@/lib/supabase/server";
import { guardCourse } from "@/lib/cse115a/instructorApi";
import { loadCourseSources, loadCurrentSubmissionIds, loadStaffUserIds, tileCounts } from "@/lib/cse115a/benchmark/loadCourseBenchmark";
import { CONSENT_APPROVED } from "@/lib/cse115a/consent";

export const runtime = "nodejs";

type Params = { params: Promise<{ slug: string }> };

/**
 * The Benchmark page's tiles: counts by validation status and consent. Since #468 over current attempts only, as the
 * summary box and the task table count them, and "Validated and consented" in place of "Flagged". Since #470 students'
 * only, by the table's staff rule, as the box shows by default. The per-row table is the tasks route (#445).
 */
export async function GET(_request: Request, { params }: Params) {
  const { slug } = await params;
  const guard = await guardCourse(slug);
  if ("response" in guard) return guard.response;
  const db = getSupabase();
  try {
    const [{ sources, consented }, current, staff] = await Promise.all([loadCourseSources(db, guard.course.id), loadCurrentSubmissionIds(db, guard.course.id), loadStaffUserIds(db, guard.course.id)]);
    return NextResponse.json({ course: guard.course, counts: tileCounts(sources, consented, current, staff), exportEnabled: CONSENT_APPROVED });
  } catch {
    return NextResponse.json({ error: "Could not load benchmark rows." }, { status: 500 });
  }
}
