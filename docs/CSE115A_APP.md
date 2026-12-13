# CSE 115A student app

The branded student app is served by the dashboard with `CSE115A_SITE=true` on
its own Railway service. Its root URL opens `/cse115a`. The existing dashboard
service keeps its normal home page.

## Student flow

1. Sign up or sign in with a verified `@ucsc.edu` Google account.
2. Enter the quarter's course code once. The code selects the course; students
   do not choose a section.
3. Connect GitHub so the site knows their username. One teammate installs the course
   GitHub App on the team repository. That install is what lets the site read the
   repository. See [CSE115A_GITHUB_APP.md](CSE115A_GITHUB_APP.md).
4. Open Assignment 1, 2, 3, and so on. Submit two merged task PR URLs, or one big task. The app
   imports `docs/tasks/sprint-N/<task-id>.md` from each PR's merge commit,
   records process checks, and analyzes the PR's changed source files. Once
   every added task is analyzed, submit the assignment in the app. A sprint is
   two tasks or one big task (estimate 4 hours or more). One big task is scored
   out of 10 on its own; two tasks are averaged. A big task under 4 hours shows
   a warning but can still be submitted; graders decide. With two tasks, their
   task IDs must differ, and so must their PRs, unless one merged PR adds both
   task files (see Submission behavior). Extra tasks are optional: a student may
   submit up to 6 (`MAX_TASKS_PER_SPRINT` in `lib/cse115a/taskSlots.ts`), and the
   sprint score is then the average of all of them (see Extra tasks).

## Backend setup

- Apply `supabase/migrations/20260924000000_cse115a_course_submissions.sql`, then
  `20260925000000_cse115a_final_submissions.sql` (submit-once, snapshots, job queue),
  then `20260926000000_cse115a_grading.sql` (draft grades, job claim function),
  then `20260927000000_cse115a_benchmark.sql` (benchmark rows, research consent),
  then `20260928000000_cse115a_instructor.sql` (staff roles, release and regrade),
  then `20260930000000_cse115a_sprint_page.sql` (Scrum confirmation, check facts, due dates),
  then `20261117000000_cse115a_one_task_submit.sql` (submit and release with one
  task or two; replaces `submit_cse_assignment` and
  `release_cse_assignment_submission`, and its header names the old bodies to undo it),
  then `20261118000000_cse115a_two_tasks_one_pr.sql`, then
  `20261120010000_cse115a_extra_tasks.sql` (up to 6 tasks a sprint: the three
  `task_slot` checks become `between 1 and 6` and `submit_cse_assignment` accepts
  1 to 6 tasks; safe to apply before the app change; the undo is in its header).
  The repo copies need `20261116000000_cse115a_repo_copy_jobs.sql` (the
  `repo_copy` job kind) before `CSE115A_REPO_COPIES` is set to `on`; undo is in
  a comment in that file.
- Enable Google Auth in the Supabase project and configure its Google OAuth
  client ID and secret. In Google Cloud, add
  `https://walwexxczaibfojinkfi.supabase.co/auth/v1/callback` as an authorized
  redirect URI. In Supabase Auth > URL Configuration, allow
  `http://localhost:3015/auth/callback` for the local preview. Add the Railway
  `/auth/callback` URL only when deployment is ready. The Google hosted-domain
  hint improves the chooser, while the server checks the verified Google
  identity's email.
- Enable **manual identity linking** in Supabase Auth settings. Students sign
  in with Google, then link GitHub to the same Supabase account so the site
  knows their GitHub username. Repository reads use the course GitHub App, not
  a stored user token. See [CSE115A_GITHUB_APP.md](CSE115A_GITHUB_APP.md).
- Set `CSE115A_SITE=true` on the separate Railway service, plus `GITHUB_APP_ID`,
  `GITHUB_APP_SLUG`, and `GITHUB_APP_PRIVATE_KEY`. Copy the dashboard's Supabase
  settings. Do not put secrets in this repository. With `CSE115A_SITE=true` the
  service ignores `user_github_tokens`, so those rows can stay when this
  Supabase project also serves the main dashboard.
- Create a code for each quarter after adding that quarter to `cse_courses`:

  ```sh
  SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
    node apps/dashboard/scripts/createCourseCode.mjs CSE115A-Fall26 2026-12-31T23:59:59Z
  ```

  The script prints the code once; the database stores only its SHA-256 hash.
  Revoke a code by setting `revoked_at` on its `cse_course_codes` row.

## Submission behavior

Each assignment has two task slots, and up to 6 with extra tasks (see Extra tasks). Import requires a merged PR that adds
exactly one task file under the matching `docs/tasks/sprint-N/` directory. Only
a task file the PR adds can be its own: one it only modifies or removes (say, a
teammate's file changed by a merge from `main`) never is. The task ID in its
front matter must match the filename. Missing process evidence is shown as
checks for the student; the app does not assign a grade.

The task card's checklist has four checks: task file committed alone, first;
opened from the student's GitHub account; task ID in the PR title and branch;
estimate at least 2 hours. Below them are the CI and test-file facts, which are
not checks. A task is Ready when all four pass. Students push no tags (#392):
the app finds the PR's first commit (GitHub's list of the PR's commits) and its
merge commit (stored on the PR) itself, and any `-base` or `-done` tags in the
repository are ignored. "Task file committed alone, first" passes when the PR's
first commit holds only task files the PR adds, this task's among them, and
the task is not paired with a separate task-file PR. When it fails it can't be
fixed on that PR. Rows saved before #392 stored it as false whenever the base
tag was missing; the card and Ready use `facts_json.firstCommitTaskOnly` when it
is recorded, so such a task shows the line as passed without a Re-check. Those
rows also still carry `baseTagPushed` and `doneTagOnMergeCommit` in
`validation_json`; nothing reads or shows them.

A PR that is still open is not imported, but its task file is checked at the
PR's head commit and the student is told every problem at once, so the file can
be fixed before the merge. If the PR has no file named after a task ID but adds
exactly one other `.md` file in the sprint folder, that file is checked and the
message names what is wrong with it (for example, its name against its ID).
An open PR that adds several task files is refused and told to move each one
to its own PR before merging.

As a backup for PRs already merged, a merged PR that adds two of the student's
own task files counts as two tasks. Add PR answers `choose_task_file` with the
files it adds; the student picks one per slot (a file used in the other slot is
shown as taken), and the server re-checks the choice against the PR's added
task files. Only the PR's author can do this, each file must pass every check
on its own, and at most two of its task files can be used. Each slot keeps its
own task file, ID and grade; the captured diff is the same for both, and
the grader is told to judge each task only against its own task file. The same
applies when the student uses only one file of such a PR: the task card, the
review page and the grader say the PR adds another task file. "Task
file committed first" counts when the PR's first commit holds only task files
it adds, this task's among them. This needs
`20261118000000_cse115a_two_tasks_one_pr.sql` (unique per PR and task file
instead of per PR): apply it, then merge. Without it, PRs with one task file
work as before and a second task from the same PR is refused with a message.

### Extra tasks (#412)

A student may submit up to 6 tasks in a sprint (`MAX_TASKS_PER_SPRINT`, one
constant in `lib/cse115a/taskSlots.ts`; the migration's `between 1 and 6` is the
same number). Two tasks, or one big task, stay the normal sprint; more are
optional.

- **Scoring.** Each task is graded on its own, as before, out of 10. The sprint
  score is the average of every submitted task (`sprintScore` in
  `lib/cse115a/gradeReview.ts`): one task is the score, two are averaged, three
  to six are all averaged. Nothing drops the lowest, so an extra task can lower
  the score as well as raise it. Every place that shows a sprint score uses that
  one function: the student's released score and the sprint tab label
  (`/api/cse115a/me`), the instructor table's Sprint column, and the Review
  page's sprint score (both through `submittedSprintScore`).
- **Student page.** Task 1 and Task 2 always show. Under them, **Add another
  task** opens the next slot until the sprint has 6 slots or is submitted; an
  extra slot works like the first two (Add PR, Re-check, Change PR, choosing a
  task file, the task-file PR pairing). Every task card has **Remove** (asks
  once more) before the sprint is submitted, so a student can drop an extra task
  or leave a gap (Task 1 and Task 3 without Task 2). Next to the button, and in
  the submit dialog when there are three or more tasks, the page says: "Every
  task you submit is graded, and your sprint score is the average of all of
  them. An extra task can raise your score or lower it."
- **Submit rules** (`submitTasksError`): 1 to 6 tasks, each analyzed; every pair
  must differ in task ID; no two may use the same task file from the same PR;
  and at most two tasks may come from one PR (also checked when a task is
  added). Two tasks keep their old messages; three or more name the tasks.
- **Staff.** The instructor table keeps the Task 1 and Task 2 columns and adds a
  Task 3 to Task 6 column only when a listed submission has that slot; each
  sorts like the others. The list reads each snapshot task's slot as a JSON path
  (`SNAPSHOT_SLOT_PATHS`), never the diffs. The Review page shows every task,
  each with its rubric, notes, Get the code and repo-copy download, and for three
  or more tasks the line "N tasks: the sprint score is the average of all N."
  Release needs a grade for every submitted task, as before.
- **Jobs.** The grade, benchmark and repo-copy jobs already work per snapshot
  task. A repo-copy job starts no task after 8 minutes; with six large
  repositories it can end "not finished, will retry", and the retry skips the
  copies already stored.
- **Migration.** `20261120010000_cse115a_extra_tasks.sql`. Apply it before or
  after the app change (old code only writes slots 1 and 2). Until it is
  applied, a third task is refused by the database's slot check, and the add
  fails with "Could not save the task submission."

Only the student's own task files count in a PR that adds several: a file
whose adding commit was made from another GitHub account (say, a teammate's
branch merged in) is not offered, cannot be chosen, and with one file left is
imported without a choice. A commit with no GitHub account, or a lookup that
fails, leaves the file offered; the review page then says who committed each
file (`facts_json.prTaskFileCommitters`, no logins). An open PR is told which
files are someone else's. PRs with one task file make no such lookup.

Also a backup for PRs already merged: a merged PR that adds no task file (the
work PR) can be paired with a second merged PR that adds only the task file
(the task-file PR). Add PR answers `need_task_file_pr`, and the form asks for
the second link. Only the work PR's author can pair. The task-file PR is
checked in order: same repository, not the work PR, merged, opened by the
student, its only file an added, modified or renamed task file for this sprint (a renamed
file is checked at its new path; a removed one is refused), and that file passes
every task-file check at the task-file PR's merge commit. The task file, ID and
spec come from it; the PR number, first commit, CI, test count, title and
branch checks, diff and analysis come from the work PR. "Task file committed
first" fails (the work PR has none). The task-file PR is saved in
`facts_json.taskFilePr` (`url`, `number`, `mergeSha`); Re-check re-imports the
pair. Neither PR can already be another student's, and the task-file PR can't
be one of the student's other tasks. A PR that adds two or more wrongly named
`.md` files in the sprint folder is not paired; an open PR with no task file is told to add it
before merging. The card, the review page and the snapshot say the task file
came from a separate PR.

A merged PR whose task file has format problems (the only one it adds, or the
one chosen from several) is paired the same way (#420). Add PR answers
`need_task_file_pr` with `reason: "task_file_problems"` and the `problems`, and
the second box says the task file has problems and lists them. The task-file PR
may correct that file, rename it, or add a correctly named one; its file becomes the task's,
and `facts_json.taskFilePr.fixesTaskPath` records the work PR's file (Re-check
sends it as the chosen file). `prTaskFiles` lists the corrected file in place of
the malformed one. The card and review page say the task file was corrected. The
work PR's diff still holds the old file: the benchmark row drops it
(`task_files_dropped`), the grader reads it last, and the review page's Source
tab shows it in diff order. A single `.md` not named after a task ID (the #388
fallback) counts as a task file with problems and is paired the same way; a
task-file PR that renames it to its task ID is taken. Someone else's PR and an open PR are refused with the problems.

Submissions are tied to the signed-in UCSC account and course membership. A
task is marked analyzed only after its Repo Metrics result is saved and linked
to that exact PR. The student's task description comes from the committed file,
not text re-entered in the browser.

## Grading worker

Submitting queues a `grade` job. A worker claims it, grades every task in the
submit-time snapshot (one or two), and saves a draft in `cse_task_grades`. Students see a
grade only after an instructor releases it.

- **Tests pass** and **Process** come from recorded evidence: CI conclusions on
  the merge commit and the import checks. No finished CI marks Tests pass for
  instructor review.
- **Process** has two steps, PR merged and task file first. The task file came
  first when `specCommittedFirst` is true or the snapshot's diff starts at the
  PR's first commit (`baseCommitSource` `first_commit`, which also covers a
  snapshot taken before #392 whose task file was first but untagged). A
  `merge_base` snapshot (#382) never starts at the first commit; instead the
  task file also came first when capture's own check of the PR's first commit
  says so (`taskFileFirstCommit`, saved on snapshots since #382), which covers
  a stale `specCommittedFirst` saved before #392. Both:
  full. Task file not first: none, always marked for instructor review. Not
  merged: partial. Tags play no part.
- The other five criteria come from one Claude API call per task with a strict JSON
  schema. Each must quote the submission; a quote that is missing or not found
  in the spec or diff marks it for review. The model and prompt version are
  stored with the grade. The grader reads test and source files that the task
  file names first, then the rest; images, lockfiles and `docs/tasks/` files
  come last. Nothing is dropped, and the benchmark row keeps the diff's order.
- Failed jobs retry after 1 and 4 minutes. After the third failure the job is
  `failed` and the submission is `grading_failed`.
- **Every AI grade is kept** (#429). `cse_task_grades` holds the newest AI
  grade of each task and the staff's numbers, as before. Each grade the job
  saves is first added to `cse_task_ai_grades` (one row per AI grade:
  submission, slot, `rubric`, `agent_total`, `needs_review`, `model`,
  `prompt_version`, `graded_at`; unique on submission, slot and `graded_at`),
  then written to `cse_task_grades` with the same `graded_at`. A Regrade adds a
  row and never replaces one. If the history write fails, the job fails before
  `cse_task_grades` changes and retries as usual; the retry grades again, so
  its grade has a new `graded_at` and is a new row. The same row written twice
  is kept once. The migration copied every grade that existed then as the
  first entries; run its backfill insert again to add grades saved by older
  code after it was applied. Row level security is on with no policy and no
  client grant: students cannot read it, staff read it through API routes.

Environment on the service that runs the worker:

| Variable | Purpose |
|---|---|
| `CSE115A_WORKER=true` | Start the 15-second poller from `instrumentation.ts`. Run it on one service only. |
| `ANTHROPIC_API_KEY` | Grader calls (Claude API). |
| `CSE115A_GRADER_MODEL` | Optional; a Claude model ID, defaults to `claude-opus-5-5`. |
| `CSE115A_WORKER_SECRET` | Optional; enables `POST /api/cse115a/internal/jobs/tick` with header `x-cse115a-worker-secret`, which runs queued jobs on demand (`?limit=1..10`). |
| `CSE115A_REPO_COPIES` | Optional; only `on` turns on the repo copies (a git bundle of each task's repository in the bucket `benchmark-snapshots`, in `repo_copy` jobs queued at Submit and from the Benchmark page). Needs the `repo_copy` migration first, `SUPABASE_SERVICE_ROLE_KEY` and the GitHub App variables. |

## Benchmark capture

Each submission also queues a `benchmark` job, which turns both tasks into
SWE-bench instances in `cse_benchmark_tasks` (the SWE-bench columns plus
`repo_metrics`, the task's Repo Metrics report). Every task is captured,
including superseded attempts; `cse_benchmark_task_sources` records who
submitted it, a `validation_status`, and flags such as
`base_commit_from_pr_base` or `no_test_patch` (and `recaptured_same_patch`, set only by the
staff re-capture below on a kept row; it does not change `task_file_first`). A task whose PR adds more than
one task file (counted at import, in `facts_json.prTaskFiles`) is flagged
`pr_holds_two_tasks`, even when the student uses only one of the files: its
`patch` also holds the other file's work, so export leaves it out (as it does
rejected rows) until a later rebuild splits the diff by task. Two tasks from
one PR still get a row each. A task whose task file came from a separate
task-file PR is flagged `task_file_from_other_pr` and still exported: its task
text and its diff are each complete, but the spec was written after the code.
A task whose code PR staff chose (#431, see "Choosing the PR that holds a
task's code" below) is built the same way from the chosen PR and also gets
`work_pr_chosen_by_staff`; it is exported like any paired task. A task with
extra PRs for its code (#437, see "Extra PRs for a task's code" below) is built
from its main PR and its extra PRs, in merge order (#466), and gets
`extra_code_prs`; the flag does not keep it out of export.

The diff is the PR's own, the way GitHub's "Files changed" tab computes it
(#382): from the merge base of the PR's base and its head, to the PR's head.
Capture asks GitHub for `compare/{base.sha}...{head.sha}` (JSON), reads
`merge_base_commit.sha`, then fetches the diff of
`compare/{mergeBase}...{head.sha}`. The snapshot saves `baseCommit` (the merge
base), `baseCommitSource` `merge_base`, `headCommit` (the PR's head) and
`diffEnd` `head`; the row gets the flag `base_commit_from_merge_base`. Why:
the earlier rule ended at the merge commit, so anything a teammate merged into
`main` while the task was open was in the diff (10 of 24 merged task PRs on
Nov 14), and ending at the PR's head instead is not enough when the branch
merged `main` in part-way. The merge base keeps teammates' work out either
way, and works for stacked PRs and squash or rebase merges. The task file is
part of the diff, as on GitHub. CI checks are still read on the merge commit.
The import's test-file count (Add PR, Re-check) uses the same range.

Whether the task file came first is no longer told by where the diff starts.
Capture still reads the PR's first commit and saves its answer as
`taskFileFirstCommit` (true when that commit holds only task files the PR adds
and the task is not paired). A `merge_base` row gets the flag
`task_file_not_first` when neither `validation.specCommittedFirst` nor
`taskFileFirstCommit` is `true`, the same rule as grading. The first commit
also gives the fallback's start.

Fallback: when the JSON compare fails or has no merge base, capture uses the
rule before #382 and Submit goes on. The diff ends at the merge commit
(`diffEnd` `merge_commit`, flag `diff_from_merge_commit`) and starts after the
PR's first commit when the task file came first (that commit holds only task
files the PR adds and the task is not paired): `baseCommitSource`
`first_commit`, flag `base_commit_from_first_commit`; otherwise at the PR base
(`pr_base`, flag `base_commit_from_pr_base`). No tag is read (#392).

Saved submissions are unchanged: snapshots taken before #382 have no
`headCommit`, `diffEnd` or `taskFileFirstCommit`, end at the merge commit, and keep their
`first_commit` or `pr_base` start and flags. Snapshots taken before #392 may
say `base_tag`, for a base tag on that same task-file-only first commit; the
range was the same as `first_commit`, and those rows get neither flag.
Staff can re-capture those saved diffs on today's rule; see "Re-capturing old
diffs" under Instructor tools.

- `patch` and `test_patch` split the diff by test path
  (`lib/cse115a/diff.ts`).
- Every file under `docs/tasks/` is left out of both (#382): the task text is
  already `problem_statement`. Rows that had such files get the
  `task_files_dropped` flag. Grading still sees them, last (see above).
- Files that AI coding tools keep in a repo are left out of both: anything
  under `.agents/`, `.claude/`, `.cursor/` or `.windsurf/`, and
  `skills-lock.json`, in any folder (`isAiToolPath`). Rows that had such
  files get the `ai_tool_files_dropped` flag. Grading still sees them,
  because the graders read the submission's own diff, not the benchmark row.
- `FAIL_TO_PASS` holds test IDs added in `test_patch`, found statically
  (`file::describe > it` for Jest/Vitest, `file::Class::test` for pytest).
  They are unverified. `PASS_TO_PASS`, `image`, `eval_script`, and
  `log_parser` stay empty until a Docker validation pass.
- Personal information is removed before a row is stored
  (`lib/cse115a/benchmark/scrubPii.ts`). The spec's `assignee`, the PR and
  comment authors, and the student's email are collected for each task. They
  are replaced in `problem_statement`, `hints_text`, and `repo_metrics`, along
  with any email address or @mention. Per-author data is dropped from
  `repo_metrics`. In `patch` and `test_patch` only added lines are changed,
  so the patch still applies. Known names become `student`, logins become
  `anon`, and UCSC or known emails become `student@example.com`. Rows changed
  this way get the `pii_scrubbed_from_patch` flag, because a test's meaning
  may have changed. `repo` and `instance_id` still name the team's
  repository.
- Export (`lib/cse115a/benchmark/exportJsonl.ts`) includes an instance only
  when a student who submitted it said yes to the current, approved consent
  wording and no source is rejected.
- Each JSONL line has the SWE-bench fields, unchanged and in the same order,
  then one more key, `task_file_first` (boolean). It is `false` when any
  source of the instance is flagged `base_commit_from_pr_base`,
  `task_file_not_first` (a `merge_base` row) or
  `task_file_from_other_pr`: the task file was not committed alone as the
  PR's first commit, or came from a separate PR after the code was merged,
  so the spec may have been written after the code. `false` also covers the
  rare case where the PR's first commit could not be read. Otherwise it is
  `true`. Rows are not filtered on it; readers that ignore unknown keys, as
  the SWE-bench harness does, see no change. The Harbor export writes the same
  value as `task_file_first = true|false` in each task's `task.toml`, in the
  `[metadata]` table next to `difficulty`; the instruction text does not
  mention it. Known gap: a row captured before
  the base-tag fix, from a base tag a student had put on a first commit that
  holds code, has no flag and reads `task_file_first: true`. The fix stops new
  ones; staff find the old ones with a read-only query on the saved snapshots
  for tasks whose `baseCommitSource` is `base_tag` while `specCommittedFirst`
  is false.

With `CSE115A_REPO_COPIES=on`, the `benchmark` job also queues a `repo_copy`
job, which saves a copy of each task's repository at its base commit (a git
bundle) in the private Storage bucket `benchmark-snapshots`, using the course
GitHub App's token. The copy also holds the PR's own commits (its head, its
merge commit, and a paired task's task-file PR head) and is named
`<instance_id>.<first 12 of base_commit>.full.bundle`; a ref GitHub no longer
has is left out and named in the log line. Only such a complete copy counts as
stored, so "Save missing repo copies" re-copies a task that has only an older
copy (which is kept). The validator needs the copy for a private repository,
because the App's private key stays on this site. Copies run in their own
line: a second poller loop claims only `repo_copy` jobs and the grading loop
never does, so grading never waits on a copy. Each step of a copy has 30
seconds and each task 90; a job starts no new task after 8 minutes. Every task
is copied, whatever the consent answer: consent governs export, not
validation. The instructor Benchmark page shows each task's copy as stored,
queued, running or failed and can queue the missing ones. The site never
serves a copy. Rollout: merge, apply the `repo_copy` migration, set the switch
to `on`, then run "Save missing repo copies".
See "Copies made by the website" in `docs/CSE115A_BENCHMARK_VALIDATION.md`.

## Instructor tools

Staff open `/cse115a/instructor` (the header shows **Instructor** only to
staff). Seed the first instructor, then add others from the Staff page:

```sh
SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
  node apps/dashboard/scripts/addCourseStaff.mjs CSE115A-Fall26 staff@example.edu instructor
```

- **Submissions**: every enrolled student for an assignment, with status, agent
  and instructor totals, and a needs-review flag. Filter by status. The team
  and the "no code in PR" marker are described under #440 below.
- **Review**: the submitted tasks side by side with the spec, `patch`/`test_patch`
  diffs, CI results, the Repo Metrics report, and the agent's rationale and
  quotes. Staff can override points (half steps) and add notes, then
  **Release**. Release is blocked while a submitted task has no grade or a
  criterion has no points. A one-task submission shows "One-task sprint: this
  task is the sprint score" with its estimate (amber when under 4 hours) and
  releases with one grade. Three or more tasks show "N tasks: the sprint score
  is the average of all N." Edits saved
  after release are visible to the student right away. A save with points
  records `instructor_saved_at` (when) and `instructor_saw_graded_at` (the
  `graded_at` of the AI grade on the task then; the save only lands while that
  is still the task's grade, and reads again if a Regrade finished in
  between). **Use agent grade** sets both back to null. Saves made before #429
  have both null ("not recorded"). Under a task's rubric, a task the AI graded
  more than once shows a closed line, "Graded N times by the AI", opening a
  read-only table of every AI grade, newest first: date, model, prompt
  version, total and the six boxes.
- **Get the code** (a closed section in each task on the Review page), for
  running a team's tests or checking a diff: the commands to clone the repo
  from GitHub and check out the PR's merge commit (works when the repo is
  public or the grader's GitHub account can read it), and, when the task has a
  repo copy in `benchmark-snapshots`, a **Download repo copy** link with the
  commands to open it. A complete (`.full`) copy also fetches `refs/hecate/*`
  and checks out `refs/hecate/merge` (`hecate-snapshot` is where the task
  started, `refs/hecate/pr-head` the PR's last commit); an older copy holds
  only the starting point. When the task's benchmark row has a run recipe
  (`harbor_env`), the section also shows the validator's image, installs and
  test commands. It always warns that this is student code, to be run in a
  container or a throwaway VM. The link is
  `GET /api/cse115a/instructor/submissions/<id>/repo-copy?slot=<n>`: staff of
  that course only (instructors and TAs); it answers with a redirect to a
  Storage link that lasts 60 seconds and saves as `<instance_id>.bundle` (the
  file never passes through the site), `404 No repo copy is stored for this
  task.` when there is none, and logs one line per download:
  `Repo copy download: user <staff user id> submission <id> slot <n> instance <instance_id>`
  (no link or token). Students never see the section or the route.
- **Regrade** requeues the grade job and keeps instructor edits. **Unlock**
  (instructors only, reason required) supersedes the attempt so the student can
  change tasks and submit again; the old attempt stays as history.
- **Benchmark**: counts by status and consent, one line of research consent
  totals (see Research consent below), JSONL download, the repo copies (each
  task stored, queued, running or failed; "Save missing repo copies" and
  per-task "Retry" queue copy jobs when `CSE115A_REPO_COPIES=on`), and the
  task table (#444, #445; below). Since #468 the tiles count current attempts
  only, as the summary box and the table do; since #470 students' current
  attempts only, leaving out staff by the table's own rule (`staffRule` in
  `lib/cse115a/benchmark/loadCourseBenchmark.ts`: the member's email is in
  `cse_course_roles`), as the box shows by default. The tiles are Captured tasks
  (source rows), Unique instances (distinct instance ids among them), Consented,
  Candidate, Validated, Rejected, and Validated and consented (in place of the
  old Flagged tile), which always equals the box's foot line with People on
  "Students only". One short line under them reads "Counts students' current
  attempts only."

### The Benchmark page's task table (#444, #445, #449, #452, #454, #468, #470)

A "Validation results" box and a table of every current task (one row per
benchmark source whose submission has `superseded_at is null`, every
assignment).

**The box** (compact again since #454, as before #452) lists one line per
result in small text: the count, the label and its one-line meaning. Clicking a
line sets the table's Status filter (the line shows as pressed while it is the
filter). Every task is in exactly one line and the lines add up to the total.
Lines, in order (`RESULTS` in `lib/cse115a/benchmark/taskTable.ts`):

| Result | Rule |
|---|---|
| Validated | status `validated` |
| No tests in the PR | reason or attempt `no_test_patch`, or a candidate with flag `no_test_patch` |
| No test proves the change | reason or attempt `no_fail_to_pass` |
| The change breaks other tests | reason or attempt `regressions` |
| The change turns tests off | reason or attempt `regression_skip` |
| No code in the submitted PR | reason or attempt `no_source_patch`, or the "no code" marker (`noCodePr.ts`) |
| A test file never loaded | attempt `test_file_never_loaded` |
| Repository type not supported | reason or attempt `env_unsupported` |
| Our run failed | attempt `env_error` |
| Not tried yet | a candidate with none of the above |
| Another result | a reason or attempt this page does not know |

"Reason" is a rejected row's `validation_reason:` flag; "attempt" is a
candidate's `validation_attempt:` flag, which `writebackValidation.ts
--attempts` writes (see docs/CSE115A_BENCHMARK_VALIDATION.md). First match
wins: validated, then a rejection by its reason, then a candidate's attempt,
then the "no code" marker, then `no_test_patch`, so a decision or a run counts
before the capture's flags. A line with 0 tasks is hidden, except Validated and
Not tried yet. Under a count that holds both, small text says "3 decided, 6
from the last run" (decided: rejected; last run: a candidate with an attempt
flag). A small "Show tasks" button on every line with tasks opens a list under
it, built like the Grader tab's (#432): `aria-expanded`, `aria-controls`, a
name, a list that scrolls in a fixed height; each line reads "Sprint 3 · Task 2
· <team> · <email>", with "(decided)" after a rejected one, and links to the
review page. "Show in the table" in the list sets the table's Status filter too.
The box follows the table's People filter (default Students only), and the
total, under a single rule, says which: "Total: 131 tasks (students only)". Its
foot keeps "Validated and consented: N" and "Validated, not consented: N",
counting Yes only. (#452's "Who can fix it" column is gone.)

Columns (#452 order, #470 moves Run time): Sprint (the assignment number; only
this table says "Sprint", the Submissions page keeps "Assignment"; since #470 the
heading reads "Spr", with "Sprint" as its title and for a screen reader), Team
(one line; since #470 at most 14 characters of the name, then "…", with the full
`owner/repo` as the link's title; sorting and the filter use the full name), Who
(with a "Staff" tag for an email in `cse_course_roles`), Consent, Task, Task file
(#468, below), Status (with the reason staff recorded as a second line, #470,
below), Coverage
(`validation_detail.fix_coverage`; its help says the numbers are
experimental; "Coverage (experimental)" until #454), Final grade (display only;
hovering or focusing it shows the six rubric boxes' points), Score, Gold check
(`harbor_env.gold`), Run time (#468: `validation_detail.seconds` as "2 min 5 s",
sorts as a number, "Not recorded" last when absent; after Gold check since #470),
Include, Repo ("Report" with the stored report's own date, or "No report") and
Staff changes (#431, #437). The table is at least 1640 pixels wide (1800 until
#470): the narrowest width at which no cell wraps onto more lines than it did at
1800, measured in Chrome. Filters: sprint, team, status, why (#470, below),
consent (Any / Yes / No / Not yet), changed by staff, people (default Students
only) and a search over email, team and task. Every column but Score and
Include sorts like the Submissions table. A line under the "Tasks" heading says
the grade, coverage and gold check are shown there only and are not in the
downloads.

- **Status** uses the box's labels: a rejected row reads "Not accepted: <label>",
  a candidate with an attempt flag "No result yet · last run: <label>", any
  other row the box's label. The Status filter lists the box's results with
  their counts, and the Status help lists each result's sentence and what the
  two prefixes mean (`statusHelpLines`).
- **Flaky and removed tests** (#468): no column of their own, since the table
  was already wider than the page at 1280 pixels. Under a Validated status the
  line reads "2 proving tests · 1 flaky · 3 removed by the test patch", each
  part only when over 0 (`validation_detail.counts.flaky` and
  `counts.removed_by_test_patch`); the Status help says what both mean. The
  opened row's Tests and criteria says "The test patch removed N tests that
  passed before. They are not counted as broken." when N is over 0.
- **Consent** (#449, three values since #452): "Yes" when the student's consent
  counts by the downloads' rule, `countsAsConsent` in `lib/cse115a/consent.ts`
  (a yes to the current, approved wording); "No" for a no to the current
  wording; "Not yet" for no answer or an answer to an older wording. Who counts
  as consented and the downloads did not change.
- **Help (?)** beside Status, Coverage, Score, Gold check, Include and Repo opens
  a short panel on hover and keyboard focus, closes on Esc and on moving away,
  and is named by the button's `aria-describedby` (`HelpTip.tsx`). The Repo
  heading's former tagline is now its help.
- **Score** and **Include** (formerly Benchmark grade and Benchmark include)
  are placeholders: every cell reads "Not set". No data, route field or
  migration exists for them yet.

Clicking a row opens it in place: links to the review page and the Repo Metrics
report; the **Grade** (each rubric box's final points, the instructor's where
edited, else the AI's, the total, and "not released" as the table marks it);
the **Repo Metrics scores** (Commit Habits, Testing, Code Quality, Code
Complexity, worked out on the server from the stored `repo_metrics` with the
metrics page's own `buildOverviewScoreStrip`, shown with the report's date; a
stored report that cannot be scored says so, and the link stays); the spec
(Formatted / Raw); **Tests and criteria** (#452) directly under it; both
patches whole with Copy, each with **Full screen** (#448) and **Collapse**
(#454; see the review page); the flags in plain
words (`FLAG_TEXT` in `lib/cse115a/benchmark/taskTable.ts`), the validation
detail, and a "Changed by staff" block read from the snapshot.

**Tests and criteria** shows the proving tests (as before), then Coverage
(headed "Coverage (experimental)" until #454) from the stored coverage run when there is one: each changed
code file with "run by the proving tests", "not run", "not measured" or "no
runnable changed lines", its "N of M changed lines" where the run holds them,
and the run's own totals. Without a stored run it says "Not measured yet."; a
run that measured no executable lines says so. A run that could not measure
the task (`unavailable`, #468) reads "Not measured" in the Coverage cell, sorts
with the rows that have no value, and the opened row gives the run's reason. Its
untested files are shown only when the import check found them
(`untested_files_source` is `imports`), as "N untested files, from the import
check", with a note under the opened row's list; the write-back line says
"detail: coverage unavailable" in place of "0/N files, 0/0 lines". A line at the foot says which
acceptance criteria each test checks is not shown yet. Nothing is computed on
the page.

Routes (course staff, read only): `GET .../courses/<slug>/benchmark/tasks`
returns the rows without `problem_statement`, `patch`, `test_patch` or the diff.
It reads `cse_research_consent` (`user_id, consented, consent_version`) and
sends each row's `consent` (`yes`, `no` or `not_yet`); never the wording version
or a date. It reads each rubric box's name and points as JSON paths, never the
rationales, quotes or notes. `GET .../courses/<slug>/benchmark/tasks/<source
id>` returns one task for the opened row, with its grade by box, the four
scores and the stored coverage run's files and totals; it reads the stored
report to score it and never sends the report.

**Task file** (#468): "412 words · 6 criteria · 4 specs", sorted by words,
longest first; the opened row shows the same line beside the Spec heading. Its
help: "How long the task file is. A look-here number, not a quality score." The
list route reads the four stored sections of the snapshot's task file
(`spec.description`, `specs`, `requirements`, `acceptanceCriteria`) on the server
and sends three numbers, never the text (`taskFileCounts` in `taskTable.ts`).
Words: whitespace-separated pieces holding a letter or digit, over all four
sections. Criteria and specs, by one rule (`sectionItems`): a top-level list
item ("-", "*", "+", "1." or "1)" at the left margin, at most one space in; a
checkbox item counts) is one, and a table body row (after a header row and its
"---" row) is one; nested items, the header row and anything in a code fence do
not count. A section with text but no item reads "criteria in prose" or "specs
in prose"; a task with no stored sections reads "Not recorded".

**Why** (#468, #470). A task that is not validated can carry a reason staff found
(called a cause in the code: `CAUSES`, `staff_cause`, the `/cause` route; since #470
the page says "Why" and never "cause", and so do the route's messages, such as
"Could not save the reason."),
one of six (`CAUSES` in `lib/cse115a/benchmark/taskTable.ts`, next to
`RESULTS`, each with its label, a short form for the Status cell, and what it
would take): tested by hand, pushed
with no pull request, code from an earlier sprint, tests need files in none of
the task's PRs, waiting on the student, other. It is set in the opened row under
the heading "Why", with the line "Why this task cannot be used. For the benchmark
only; it does not change a grade or a download." (a select labelled by that
heading, with "Not set" and the six reasons, a one-line note of at most 200
characters, Save; under it what it would take, the note, and "Set by {who} on
{date}.") through `POST .../benchmark/tasks/<source id>/cause` with
`{ cause: <key> | null, note }` (`lib/cse115a/benchmark/staffCause.ts`). Only a
task of this course that is not validated (404, 409); an unknown key or a long
note is a 400. "Not set" clears all four columns. It writes
`cse_benchmark_task_sources.staff_cause`, `staff_cause_note`, `staff_cause_by`
and `staff_cause_at` (migration `20261129000000_cse115a_benchmark_staff_cause.sql`)
and nothing else: not the status, a flag, the benchmark row, `updated_at` or a
grade, and neither download reads them. A validated row shows no control and
no cause, even when one is still stored from before it was validated. The reason
belongs to that attempt's source row, so a new attempt starts with none. Since
#470 there is no Cause column: a row that is not validated and has a reason shows
its short form as a second line in the Status cell ("No tests in the PR", then
"Tested by hand"), in the cell's small muted style, and the Status help ends with
"A second line under a status is the reason staff recorded for it." Sorting by
Status keeps its order; within one status, rows with a reason come first, in the
reasons' order. The Why filter has Any, Not set and each reason; "Not set" is a
row that is not validated and has no reason, the rows still to look at. In the
box, a line with at least one cause shows the split under its count: "5 tested
by hand, 2 with no pull request, 1 not set". The list sends the key only; the
note, who and when are in the opened row only. Before the migration is applied
(`causeColumnsReady`, one select of the four columns, finds an error naming
them), the page loads as before: no reason line, filter, split or control.

### Re-capturing old diffs (#418)

Since #422 the panel is no longer on the Benchmark page: every old-rule
submission has been re-captured and the count stays 0, since new submissions
are saved under the PR-own-diff rule. The route, the library, the component
(`components/cse115a/instructor/OldDiffRecapture.tsx`) and their tests remain,
and `snapshot_before_recapture` is kept. To bring the panel back, put
`import { OldDiffRecapture } from "./OldDiffRecapture";` back in
`components/cse115a/instructor/BenchmarkPanel.tsx` and
`<OldDiffRecapture slug={slug} />` between `<RepoCopies slug={slug} />` and
the task table's section. What follows describes the panel as it worked.

"Diffs saved before the PR-own-diff rule", formerly on the Benchmark page, re-runs
today's diff capture (#382) on submissions already saved, for every task whose
snapshot has no `diffEnd` (an old-rule task), in every submission of the course
that is not superseded. It runs on the site, because private repos need the
course GitHub App; no student does anything. It reads GitHub only with what the
snapshot holds (repo, PR number, task path, `taskFilePr`, `prTaskFiles`).

- **Check all (dry run)** asks for each submission in turn and writes nothing.
  The table shows each task's old and new file lists, whether a file outside
  `docs/tasks/` changed, the benchmark row's status and what would happen to
  it, and "consider Regrade" for an unreleased submission whose code files
  changed. "Copy totals" is a line of counts only, for a status update.
- **Re-capture all** is enabled only after a dry run finished in that page
  load, asks once more ("Yes, re-capture N submissions"), and stops at the
  first failure.
- Only the diff fields of a task change (`baseCommit`, `baseCommitSource`,
  `taskFileFirstCommit`, `headCommit`, `diffEnd`, `diff`, `diffBytes`,
  `diffTruncated`, `diffError`). The spec, validation, comments, checks and PR
  details saved at Submit stay. The snapshot gets a top-level `recapturedAt`.
  A task whose PR can't be read, is no longer merged, has another merge commit
  than the saved one, or whose new diff fails to load is an error and keeps its
  saved diff; the submission's other tasks still go ahead. When the merge base
  can't be read, the task is re-captured on the old range (`diffEnd`
  `merge_commit`) and the table says so.
- The snapshot as it was is kept, whole, in
  `cse_assignment_submissions.snapshot_before_recapture`, written once (the
  first apply) and never overwritten. The write is guarded: the row must not be
  superseded and must still hold the snapshot that was read. Needs migration
  `20261120000000_cse115a_snapshot_before_recapture.sql`; the tool refuses to
  write without it.
- Benchmark rows: a candidate row (or none) is replaced. A validated or
  rejected row is kept untouched when the new `patch` and `test_patch` are
  byte-for-byte the stored ones (its source gains `recaptured_same_patch`);
  otherwise it is replaced and goes back to candidate. When a row's
  `base_commit` changes and `CSE115A_REPO_COPIES=on`, the submission's
  `repo_copy` job is set back to queued, so a copy is made under the new base's
  name; the old copy is kept.
- Apply order, stopping at the first failure: the column check; the backup,
  under the guard (also the guard check before any other write); the
  benchmark rows (source rows of instances already stored, then task rows,
  then source rows of new instances, so a validated or rejected source is
  sent back to candidate before its row is replaced); the new snapshot, under
  the guard, last; the `repo_copy` job. Until the snapshot is written the
  submission still holds its old-rule tasks and stays in the list, so after a
  failure staff run the tool again and it redoes the submission: rows already
  written are seen as candidate rows with the new patch and written the same
  again, a kept row does not gain its flag twice, and the end state is the one
  a clean apply gives. A rerun that finds the row already on the new base
  still requeues the copy job, since the failed apply never got that far.
- Grades, grade status and grading jobs are not touched; nothing is regraded.
  Staff press Regrade themselves where the dry run suggests it.

Routes: `GET /api/cse115a/instructor/courses/<slug>/recapture` (the list and
counts) and `POST` the same with `{ submissionId, apply }` (`apply` defaults to
false, the dry run). Staff of that course only.

### Choosing the PR that holds a task's code (#431)

Some submitted tasks point at a PR that only adds or moves the task file, while
the student's code was merged in one or two earlier PRs. The saved diff is then
right for that PR and useless for grading. On the staff review page, each task
has **Fix the code PR** under "Get the code" (#454; "Use a different PR for the
code" before), then **The code is in a different PR**. The site suggests;
it never chooses on its own. Nothing a student sees changes.

- **The list** (`GET /api/cse115a/instructor/submissions/<id>/work-pr?slot=N`):
  the merged PRs in the task's repository that the task's student opened (the
  author saved in the snapshot, `pr.author`), newest merged first, at most 30,
  without the task's own PR and task-file PR. Each shows its number, title,
  branch, merged date and files changed. A PR is marked **Likely**, and listed
  first, when its title, branch or description names the task ID, or it changes
  a file the task file names (the grader's own `namedInSpec` rule); the page says
  why. A PR another task already uses is shown but can't be picked. When the
  author is not saved, every merged PR is listed and the page says so. GitHub
  calls: up to three pages of 100 closed PRs (stopping at a short page), then
  one file list per candidate, so at most 33.
- Staff can also type a PR number (or paste its link). Every PR, listed or
  typed, must be in the task's repository, merged, opened by the task's student,
  not the task's current PR or task-file PR, and not used by another task: this
  submission's other tasks, any current submission in the course, or any saved
  task row (anyone's), compared as the students' duplicate check does (same
  repository ignoring case, same PR number, as the PR or the task-file PR). A
  reason is required.
- **Preview** (`POST …/work-pr` with `{ slot, pr, reason, apply: false }`) writes
  nothing. It shows the chosen PR's own file list (the merge-base rule, as
  Submit captures it), test and source files counted, whether the diff was cut
  at 1 MB, and what will happen to the task's benchmark row. **Use this PR** is
  enabled only after a preview of the same PR, and asks once more ("Yes, take
  the code from PR #X"); there is no browser confirm.
- **Apply** (`apply: true`) captures the task again as a paired task (#403): the
  chosen PR is the work PR (its diff, PR details, comments and checks) and the PR
  the student submitted becomes `taskFilePr`. A task the student had already
  paired keeps its own task-file PR. The spec, task path, task ID and validation
  saved at Submit stay exactly as they are; `prTaskFiles` is saved as `[]` for
  the chosen PR (the submitted PR's list is kept in the record). The task
  snapshot gets `workPrChoice`: the chosen PR, who (staff email), when, the
  reason, the PR it replaced, and `before`, what the task pointed at before the
  first choice (PR number and URL, its own task-file PR if any, `prTaskFiles`,
  merge commit, base and head commits, base source, `diffEnd`, the old file list,
  the old diff's size). The old diff text is not kept a second time; the whole
  first snapshot is also in `snapshot_before_recapture` when that was still
  empty.
- The writes go through the re-capture's apply path (#418, above), for this one
  task only: the column check, the backup (only where empty, guarded), the
  benchmark rows, the new snapshot under the guard last, and the `repo_copy` job
  when the base commit changed and copies are on. A failed apply leaves the old
  snapshot, and the same request again repairs it. Every request also carries
  what the page saw (the task's PR and the snapshot's `recapturedAt`); a page
  that is out of date is refused before anything is read.
- **Undo** (`POST …/work-pr` with `{ slot, undo: true }`, two steps on the page)
  captures the task again from the PR it pointed at before, through the same
  path, removes `workPrChoice` and keeps one line, `workPrUndone` (who undid
  which PR, when). It is refused when there is nothing to undo, or when the
  original PR no longer has the saved merge commit. An undo captures on today's
  rule.
- **Grades:** nothing is regraded and no grade row, grade status or grade job is
  written, on a released submission too. After a switch or an undo, until the
  task is graded again, the page shows above the rubric "This AI grade was made
  on PR #Y, before the code was switched to PR #X. Press Regrade." (worked out
  from the grade's `graded_at` against the choice's or undo's time). Staff
  numbers already saved stay.
- The grader's input for such a task says the code is from the chosen PR and the
  task file from the submitted one. This is a per-task note, like "The diff has
  no test files.", so the prompt version stays `cse115a-grader-v5`. Process
  follows the paired rule: not "task file first", flagged for review, with a
  rationale that says staff chose the code PR.
- **Repo copy at the same base commit** (fixed in #437): a stored copy is named
  by instance and base commit and never overwritten, so when the chosen PR has
  the same base commit as the old one, the copy job would find it "already
  stored". The apply now asks Storage first. A complete copy is there: the task
  records `repoCopyFrom` (the PR the copy was made for), and "Get the code"
  says above the stored-copy steps: "This stored copy was made for PR #A, before
  staff chose PR #B for this task's code. Both start at the same commit, so the
  copy was not made again: its refs/hecate/merge is PR #A's merge commit. For
  PR #B, use From GitHub above." No copy yet (or Storage can't be asked): the
  copy job is queued, so it is made for the chosen PR. An undo back to that PR
  clears `repoCopyFrom`.
- **Two tasks from one submitted PR** (fixed in #437): when staff switch one of
  them, the other task's staff-only note says "This PR also adds US-3-T-1.md, the
  task file of US-3-T-1 (Task 1), whose code is in PR #16, which staff chose." instead of
  calling it "not one of this student's tasks". The student's card and the
  grader's notes are unchanged.

### Extra PRs for a task's code (#437)

Students split one task over several PRs: most of the code in one PR and a
smaller part in a later one, or the code in one PR and its tests in later ones.
#431 picks one PR; the AI then grades part of the work (no tests, Test quality
0). Staff can now attach **extra code PRs** to a task. The task keeps one
**main PR** (`prNumber`, the student's or staff's choice). Extra PRs add to what
staff and the AI see; they never change the benchmark row's patch.

- **Data.** `TaskSnapshot.extraCodePrs`, in merge order (oldest first), at most
  3 (`MAX_EXTRA_CODE_PRS`). Each entry: `prNumber`, `prUrl`, `title`,
  `mergedAt`, `mergeCommitSha`, `baseCommit`, `headCommit`, `diffEnd`, `diff`,
  `diffBytes`, `diffTruncated` (its own diff on the PR-own-diff rule, as Submit
  captures it), `checks` (CI on its merge commit), `addedBy` (staff email),
  `addedAt`, `reason`. `extraCodePrChange` keeps the last add or remove (who,
  which PR, when). Missing on every other snapshot, which behaves as before. No
  migration.
- **Rules.** Same repository, merged, opened by the task's student (or a
  warning when the author is not saved), not the task's main PR, not its
  task-file PR, not already one of its extra PRs, and not used by another task.
  An extra PR counts as a code PR everywhere `usedPrs` is used, so it can't be a
  main PR or an extra PR of another task; #435's exception (a sibling's
  task-file-only PR) holds. A reason is required. Allowed on any task of a
  current attempt, whether or not staff chose its main PR. While a task has
  extra PRs, changing or undoing its main PR is refused: "This task has extra
  PRs for its code (PR #12 and PR #14). Remove them first, then change or undo
  the main PR."
- **Routes** (`/api/cse115a/instructor/submissions/<id>/work-pr`, staff of the
  course): `POST { slot, extra, reason, apply, seen }` previews (`apply` not
  true, writes nothing) or adds; `POST { slot, removeExtra, seen }` removes. The
  stale-page check compares the task's PR, `recapturedAt` and the extra PR
  numbers (`seen.extraPrs`). GET marks the task's extra PRs `attached` and lists
  the rest. GitHub calls: an add (preview or apply) makes 5 (the PR, its merge
  base, its diff, its check runs, its commit status); a remove makes none; the
  list makes at most 33, as before.
- **Writes**, in order: this submission's benchmark source row for the slot
  gains or loses `extra_code_prs` (only when there is a row and the flag
  changes; its status, patches and other flags stay), then the snapshot under
  the re-capture's guard, with only this task's extra PRs changed and
  `recapturedAt` set. The main PR's diff, the task row, the repo copy and every
  grade row, grade status and grade job are untouched; staff press Regrade.
- **Grading.** The AI is given the main PR's diff followed by each extra PR's,
  in merge order, then the usual split into test and source files and the usual
  size limits, with the note "This task's code is in PR #A plus PRs #B and #C,
  as course staff recorded. …". A file changed in two of the PRs appears as two
  sections, the main PR's first. Prompt version stays `cse115a-grader-v5`; a
  task without extra PRs gets byte-for-byte the same input as before (pinned by
  a test). **Tests pass** reads the checks of the last merged of the main and
  extra PRs, and says so: "All 2 CI checks passed on the merge commit of PR
  #14, the last merged of this task's PRs." with the quote "checks read on the
  merge commit of PR #14". Process is unchanged. Above the rubric, after an add
  or a remove: "This AI grade was made before PR #B was added to this task's
  code. Press Regrade." (or "removed from").
- **Review page** (staff only): the extra PRs are listed under the main PR
  ("PR #12 Title · merged Oct 12, 2026 · added by … on Nov 23, 2026", "Reason:
  …", **Remove** then "Yes, remove PR #12"). **Fix the code PR**, then **The
  code is spread over more PRs** (#454; "Add another PR for the code" before)
  opens the same candidate list ("Already added to this task" on attached
  ones), a typed number or link, a reason, **Preview** (files, test and source
  counts, warnings, including a file the main PR also changes) and **Add this
  PR** then "Yes, add PR #12 to this task's code". The diff tabs show the main
  PR's diff, then each extra PR's under "PR #12: Title (extra PR for this
  task's code)"; CI shows each extra PR's checks. "Get the code" says: "The
  stored copy and these commands hold PR #10 only. This task's code is also in
  PR #12 and PR #14, which they do not include." Student pages show nothing new.
- **Benchmark** (#466). The row is built from the main PR and its extra PRs,
  in merge order: `patch` is the main PR's code files, then each extra PR's;
  `test_patch` the same for test files; each PR's task files and AI-tool files
  are left out, as the main PR's are. A file two PRs change appears once per
  PR, in order (a later PR's diff of it is relative to the earlier one's
  result; the hunks are not merged). `base_commit` stays the main PR's base.
  Flags (`no_test_patch`, `no_source_patch`, `no_tests_found`,
  `pii_scrubbed_from_patch`) and `FAIL_TO_PASS` are decided on the combined
  patches; an extra PR whose own diff was cut off sets `diff_truncated`. The
  source gets `extra_code_prs` while the task has any. A task without extra
  PRs gets exactly the row it got before.
  Adding or removing an extra PR rebuilds a task's row when it has one, through
  the same plan and apply as choosing the main PR (#431): a `validated` or
  `rejected` row goes back to `candidate` (Harbor recipe and validation detail
  cleared), a `candidate` stays one, and an extra PR that leaves the combined
  patches as they were (one that holds only a task file, say) keeps the row and
  its status. The preview says which, for example "Its benchmark row will be
  rebuilt from the main PR and 1 extra PR and go back to candidate (it is
  validated now)."; a remove says it after the change. A task with no row gets
  only the snapshot, and its row is built from all its PRs when the benchmark
  job first saves it. A later save of the same submission keeps the combined
  row; a save whose task's extra PRs differ from those of the settled source
  (by their merge commits, in merge order, read from that source's snapshot)
  captures the row again as a candidate, so a new attempt, which carries no
  extra PRs over, gets a main-only row. The extra PRs (number, merge, base and
  head commit) are read from the source's submission snapshot, where the row's
  other provenance lives (`snapshotExtraCodePrs` in `jobs/benchmarkSave.ts`).
  Rows of tasks that had extra PRs before #466 were built from the main PR
  only; to rebuild one, remove one extra PR and add it again.
- **A new attempt** (unlock, resubmit) carries over neither a staff choice nor
  extra PRs. The old attempt stays readable (Attempts list): its page shows the
  choice, the extra PRs and their reasons, read-only, without Remove. Its extra
  PRs no longer count as used (only current attempts do).

TAs can do everything except unlock and manage staff.

### A readable review page, teams and "no code in PR" (#440)

Staff only; nothing a student sees changes.

- **Task spec** on the Review page is shown formatted (front matter as a small
  list, then headings, lists, code, tables, quotes, bold, italic and links) with
  a **Formatted / Raw** switch; Raw is the stored text as before. The renderer is
  our own (`lib/cse115a/markdownView.ts` and `MarkdownView.tsx`): it builds React
  elements and never inserts HTML, so HTML in a spec shows as text; only `http`,
  `https` and `mailto` links are clickable and open in a new tab
  (`rel="noopener noreferrer"`); images are never loaded (the alt text and the
  address are shown). Nesting deeper than 16 levels is shown as written.
- Each diff box and the spec box have **Show full height / Show less** (not
  saved) and, since #448, **Full screen**: that one box in a modal dialog over
  the whole window (a heading naming the box, focus kept inside, the page behind
  not scrolling, closed by **Close** or Esc, focus back on the button), at full
  width and scrolling, with Formatted / Raw (spec) and Copy working as on the
  page. Copy still copies the stored text. Nothing is saved by opening or
  closing it, and no score field is inside (`FullScreenBox.tsx`). **Copy all** on `patch` and `test_patch` copies the tab's stored text,
  including anything past the 200,000-character display limit; with extra PRs
  (#437) each section has its own **Copy**, and Copy all puts every section in
  page order under its one-line PR heading. A refused copy says "Could not copy.
  Select the text and copy it by hand."
- **Collapse** (#454) sits at the right end of each `patch` and `test_patch`
  box's toolbar, after Show full height and Full screen (one per section when
  the task has extra PRs), and on the Benchmark task table's opened row's Code
  patch and Test patch. Collapsed, the box shows only its header line and
  toolbar and the button reads **Expand**; it has `aria-expanded` and
  `aria-controls`, starts expanded and is not saved. Copy and Copy all still
  copy the whole stored diff while a box is collapsed.
- **Fix the code PR** (#454) replaces the two buttons "Use a different PR for
  the code" and "Add another PR for the code" (`FixCodePr.tsx`). It opens two
  labelled choices: **The code is in a different PR** ("Use when the submitted
  PR holds only the task file, or is not where the work is. Replaces the code
  PR; the submitted PR is kept as the task-file PR.") opens the #431 chooser,
  and **The code is spread over more PRs** ("Use when this PR is right but
  incomplete. Adds up to three more PRs; nothing is replaced.") opens the #437
  adder. Each flow is unchanged (rules, routes, reason, preview, Undo, Remove).
  While the task has extra PRs the first choice is disabled and shows "This task
  has extra PRs for its code (…). Remove them first, then change or undo the
  main PR." The button steps aside while a flow is open; read-only attempts do
  not show it.
- **Team** is the repository of the student's tasks (`repoFullName`); there is
  no team table and no roster. The Submissions table has a sortable **Team**
  column (repository name linked to GitHub, `owner/repo` as its title, "—" with
  no submission) and a **Team** filter. The list reads it as JSON paths
  (`SNAPSHOT_REPO_PATHS`), never the diffs. The Review page header says
  "Team: …" and "GitHub: …" (the PR author), each linked, leaving out a part
  with no value.
- **No code in PR**: a task whose submitted PR changes only task files
  (`docs/tasks/...`) is marked "Task N: no code in PR" on the Submissions table;
  a task with a staff-chosen code PR (#431) says "Task N: code PR chosen by
  staff" instead, and a task with extra PRs (#437) is not marked. The **Needs a
  code PR** filter shows rows with a marked task. The table asks
  `GET /api/cse115a/instructor/courses/<slug>/no-code-prs?assignment=<n>` (same
  staff guard as the list) after it loads; it answers submission ids and slot
  numbers only and writes nothing. It reads small JSON paths of each active
  submission and the `flags` of its benchmark source rows
  (`task_files_dropped`, `no_source_patch` and `no_test_patch`, without
  `ai_tool_files_dropped` or `diff_missing`); only a task with no source row yet
  has its own diff read. If the route fails, the table still works and says
  the marker could not be loaded.

### Grader page (#423)

`/cse115a/instructor/courses/<slug>/grader`, linked as **Grader** between
Benchmark and Staff, shows how the AI grader is doing. Course staff
(instructors and TAs). It reads only what is already stored: no
model call, no change to grading, saving or release. No student names,
emails, repos, PR numbers or task IDs. Since #429 it also reads the two save
columns and, where needed, the AI grade history. Since #432 it is no longer
counts only: it holds links to the staff review pages of the tasks staff
changed (below).

The **AI score** is what the grade job saved (`rubric`, `agent_total`). The
**final score** is what staff saved (`instructor_rubric`, `instructor_total`),
or the AI score when staff saved nothing. A **box** is one rubric row. Only
current attempts count. Agreement is counted on released tasks.

Which AI grade a task is compared with (#429): when staff's save is recorded
(`instructor_saved_at` and `instructor_saw_graded_at` set), the grade staff
saw. That is the newest when `instructor_saw_graded_at` equals `graded_at`;
otherwise it is the `cse_task_ai_grades` entry with that `graded_at`, whose
rubric, total, model and prompt version are used, and the task is grouped
under that entry's version. With no recorded save (no save, or one made before
#429), or when that entry is not found, the newest grade is used and tasks
**regraded after release** (`graded_at` later than `released_at`: staff never
saw that AI score) are left out and counted on their own line, as before. A
second line counts the compared tasks that have staff points but no recorded
save time. **What the AI gave** always uses the newest grade, and Progress's
regraded-after-release column counts every such task.

**By assignment or whole quarter (#432).** A toggle at the top, **By
assignment** (the default) or **Whole quarter**, applies to every table. A
course is one quarter (next quarter is a new course with its own Grader page),
so the course's `term` is in the page heading ("Grader · Fall 2026"), in a line
saying the numbers are for that quarter only, and at the start of every group
label: "Fall 2026 · Assignment 2", "Fall 2026 · all assignments". The route
returns the course's title and term with the numbers; `graderStats` returns
every table both ways (`byAssignment`, one per assignment, and `quarter`).

- **Totals**, a row per grader version (model and prompt version), then the
  assignment's row, or, for the whole quarter, a row per grader version and
  the quarter's row: tasks released, same (final total equals AI total), final
  higher, final lower, points added (final minus AI, summed), the share that
  were the same, and **accepted as it stood** (the final equals the AI on all
  six boxes and the AI left none blank; a staff save with no number changed
  counts, a blank box filled by staff does not) as a count and a share.
- **By rubric box**, all six boxes, one row per box per assignment (or one
  per box for the quarter), with no grader version (versions are compared in
  Totals): tasks, AI left blank (no AI score, or the box is missing from an
  older rubric; in neither same, higher nor lower), same, final higher, final lower, Needs review flags, points added
  (a blank AI box counts as 0), and agreed (same, out of the tasks the AI
  scored). Above it, per assignment or for the quarter (following the
  toggle), the box agreed with most and least, or, with fewer than 10 released
  tasks in that group, a line saying none is named; and which boxes the model
  scores (Scope, Specs, Acceptance criteria, Test quality) and which come from
  recorded evidence (Tests pass, Process), read from each item's `source`.
- **What the AI gave**: per box and per assignment (or for the quarter), how
  many current graded tasks (released or not) got full, half, zero or blank,
  from the newest AI grade. Since #442 each count that is not 0 opens its tasks
  (below).
- **Progress**, per assignment or for the quarter: tasks submitted (from each
  current submission's snapshot slots), graded by the AI, saved by staff but not
  released, released (including regraded after release), regraded after
  release.
- **Time**: per assignment, the median from submitted to the submission's
  first release (for the quarter, the median over every released submission),
  labelled "waiting time, not grading time". The site does not record time
  spent grading.

**The changed tasks (#432).** In the box table, the Final higher, Final lower
and AI left blank cells, and in Totals the Final higher and Final lower cells,
are buttons when not 0. Each opens a list under the row, one line per task,
"Assignment 3 · Task 2: AI 1, final 2" ("AI blank" for a blank box; totals in
Totals), linking to `/cse115a/instructor/submissions/<id>`, the submission's
staff review page. That page shows every task of the submission and cannot be
addressed to one task, so the link opens the submission and the task is the
one with that number. Tasks kept as the AI scored them are not listed; tasks
left out of the numbers (regraded after release with no recorded save,
superseded, unreleased) are in no list. A line shows only the assignment and
task number, never a name, email, repo or task ID; the review page is
staff-only. The lists are built from the same compared tasks as the counts
(the loader now passes `task_slot`), so each count equals its list's length.

**What the AI gave, opened (#442).** In What the AI gave, the Full, Half, Zero
and Blank cells are buttons when not 0, with the same markup and accessibility
attributes as the changed-task lists. Each opens a list under the row headed,
for example, "AI gave half: Specs, Fall 2026 · Assignment 3" ("AI gave no
score: …" for Blank), one line per task, "Assignment 3 · Task 2: AI 1 of 2"
(the AI's points for the box out of the box's points) or "Assignment 3 · Task
2: AI blank", linking to the submission's staff review page. A long list
scrolls inside a fixed height. The lists follow the toggle and are built from
the same tasks as the counts (every current graded task, released or not,
newest AI grade), so each count equals its list's length and the assignments'
lists together are the quarter's. Other (a score that is not full, half or
zero) stays a plain number. No number on the page changed.

Limits, shown on the page: staff see the AI's score before deciding, so this
measures how often staff changed it, not how often two independent graders
agree; every AI grade is now kept, but a score a Regrade replaced before the
history began is gone, and the page does not yet compare two grader versions on
the same task; saves made before save times were kept have none, so a task
regraded after one of them may compare staff's numbers with an AI score they
did not see; the AI grade recorded is the one on the task when Save was
pressed, so a Regrade that finished while the review page was open is not
noticed; the reason for a change is not stored.

Route: `GET /api/cse115a/instructor/courses/<slug>/grader-stats` (course
staff) returns the course's `title` and `term`, and from `graderStats` the
counts plus, for each changed task, its submission id, task slot, assignment
and the AI and final points, and for each task behind a What the AI gave count
(#442) its submission id, task slot, assignment and the AI's points for the
box, nothing else about the submission
(`lib/cse115a/graderStats.ts`, pure, shared with the page and tests), read by
`lib/cse115a/loadGraderStats.ts` page by page.

## Student grade view

While an assignment is submitted but not released, the dashboard shows
**Submitted → Grading → Awaiting instructor review → Grade released** and
polls `/api/cse115a/me` every 20 seconds. After release it shows each task's
score and the sprint score, and the task's Results tab shows points, the
grader's rationale, and instructor notes per criterion. `/me` returns only
released grades of the current attempt.
Preview states: `/cse115a/preview?state=draft|ready|submitted|grading|released`
and `/cse115a/preview/results?state=released`.

### Research consent

The wording and its version live only in `apps/dashboard/lib/cse115a/consent.ts`
(`CONSENT_TEXT`, `CONSENT_VERSION`, the two choices, `CONSENT_APPROVED`). The
approved wording went in on Nov 20 as version `2026-11-20`, replacing the
placeholder, so every student is asked again. Answers are saved with the version
shown; an answer to an older version counts as no answer everywhere (course page,
consent page, staff totals, export). If the wording changes, bump
`CONSENT_VERSION`. Export stays off while `CONSENT_APPROVED` is false.

The question is one component, `components/cse115a/ResearchConsentQuestion.tsx`,
used in two places, both saving through `PUT /api/cse115a/consent` and both
reading the answer from `GET /api/cse115a/me`, so an answer given in one place
shows in the other:

- **Course page.** The card appears once setup is done (joined, GitHub linked)
  until the student answers the current version; after that a "Research use:"
  line with **Change** stays below the assignments. A **Research consent** link
  in the student bar at the top of the course page is always there.
- **`/cse115a/consent`.** Its own address, so staff can email one link. Signed
  in and enrolled: per course, the question, the current answer ("You said yes
  on …", "You said no on …", "You have not answered yet."), the two choices, and
  after saving "Your answer is saved." Signed in but in no course: a line saying
  so with a link to the course page to join. Signed out: the UCSC Google button.
  The site sends no email; staff send the link.

**Return after sign-in.** Sign-in normally lands on `/cse115a/dashboard`. The
Google button on the consent page passes `returnTo="/cse115a/consent"`;
`signInReturnPath` (`lib/cse115a/signInReturn.ts`) returns that path only when
the value equals it exactly, and the dashboard for anything else. The result is
stored in the existing `repo_metrics_oauth_next` cookie, which `/auth/callback`
reads. This return takes no URL parameter, and the UCSC Google button only ever
stores one of those two constants.

**Staff totals.** `GET /api/cse115a/instructor/courses/<slug>/consent-totals`
(course staff) returns `{ enrolled, yes, no, notAnswered }` for the current
version: counts only, no ids, emails or names. The Benchmark page shows them as
one line. Since #449 the staff Benchmark task table shows, per task, whether the
student's consent counts ("Yes"), or not ("No": a no, no answer, or an older
wording), by `countsAsConsent`; it does not show which of those a "No" is. No
student page or route shows consent beyond the student's own answer.

## Before enabling student access

Verify the Google and GitHub OAuth round trips, review the privacy statement,
and run the migration against the intended Supabase project.
