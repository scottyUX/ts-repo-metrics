-- CSE 115A: a cause set by staff on a benchmark task that cannot be used (#468).
--
-- Changes: four nullable columns on public.cse_benchmark_task_sources, no backfill.
--   staff_cause       null, or one of the keys in apps/dashboard/lib/cse115a/benchmark/taskTable.ts (CAUSES).
--   staff_cause_note  null, or at most 200 characters.
--   staff_cause_by    the staff email that set it.
--   staff_cause_at    when it was set.
-- Staff set them on the Benchmark page (POST .../benchmark/tasks/[id]/cause). Nothing else reads or writes them:
-- not the validator, not the write-back, not a download, not a grade.
--
-- Who can read them: row level security is on for this table and it has no policy (20260927000000), so a signed-in
-- student reading it through the REST API gets no rows. Staff read and write it through API routes with the service
-- role, which bypasses row level security.
--
-- Rollout: safe to apply before or after the app change. Before it is applied, the page loads as it does today and
-- does not show the cause control (loadTaskTable.ts checks for the columns).
--
-- Undo:
--   alter table public.cse_benchmark_task_sources
--     drop column if exists staff_cause, drop column if exists staff_cause_note,
--     drop column if exists staff_cause_by, drop column if exists staff_cause_at;
--   notify pgrst, 'reload schema';

alter table public.cse_benchmark_task_sources
  add column if not exists staff_cause text,
  add column if not exists staff_cause_note text,
  add column if not exists staff_cause_by text,
  add column if not exists staff_cause_at timestamptz;

alter table public.cse_benchmark_task_sources
  add constraint cse_benchmark_task_sources_staff_cause_check check (
    staff_cause is null or staff_cause in ('manual_tests_only', 'outside_pr', 'earlier_sprint', 'needs_outside_files', 'waiting_on_student', 'other')
  );

alter table public.cse_benchmark_task_sources
  add constraint cse_benchmark_task_sources_staff_cause_note_check check (
    staff_cause_note is null or char_length(staff_cause_note) <= 200
  );

notify pgrst, 'reload schema';
