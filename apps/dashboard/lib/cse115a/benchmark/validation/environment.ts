// Decides how to install and test a student repository: which package holds the tests (students
// often keep them in `server/` or `apps/api/` inside a workspace), which package manager, which
// Node, and what the package's own `test` script does. Supported runners are Vitest, Jest, and
// Node's built-in `node --test`; a row whose test files are all Python runs pytest instead (see
// detectPythonEnvironment). Anything else is `env_unsupported` with a one-line detail so the batch
// lists it instead of guessing. A Postgres service in the CI job that runs the tests is started
// next to every run (see services.ts). Test files in more than one language or package form several
// suites, each detected the same way (detectSuites). Pure: reads files through the `read` callback,
// touches nothing.
// Rules are in docs/CSE115A_BENCHMARK_VALIDATION.md, "Environment".

import { posix } from "node:path";
import { ciTestJob, databaseUrlFromJob, installStepsFromJob, jobHasServices, jobRunsSuite, nodeMajorFromJob, pipInstallStepsFromJob, serviceProvenance, servicesFromJob, type InstallStep, type Service } from "@/lib/cse115a/benchmark/validation/services";

export type Runner = "vitest" | "node-test" | "jest" | "pytest";

/** One line of the test phase, run from the package directory. Reports land in $REPORT_DIR. */
export type TestStep = { kind: Runner | "prep"; command: string };

export type Environment = {
  supported: true;
  runners: Runner[];
  packageManager: "npm" | "pnpm" | "yarn" | "pip" | "uv" | "poetry";
  /** Directory of the package.json (Python: the manifest) nearest the test files, "" for the repository root. */
  packageDir: string;
  /** Where `installCommand` runs: the workspace root when there is one, else `packageDir`. */
  installDir: string;
  installCommand: string;
  testSteps: TestStep[];
  /** Environment variables set in the container; placeholders so install hooks and configs load. */
  env: Record<string, string>;
  /** Dockerfile text that reproduces the environment, stored on the row as `image` provenance. */
  dockerfile: string;
  image: string;
  /** Python only: whether the repository's own manifests name pytest (the validator installs it either way). */
  pytestDeclared?: boolean;
  /**
   * Python only: Debian packages installed with apt-get before the install, set only when there are
   * some (OPENCV_SYSTEM_PACKAGES for a package that names `opencv-python`); absent otherwise.
   */
  systemPackages?: string[];
  /** Database containers to start next to every run, from the repository's CI; [] (or unset) for none. */
  services?: Service[];
  /**
   * The installs CI runs before its tests, in order, run instead of `installCommand` in
   * `installDir`; [] (or unset) when CI has none the validator recognises. JavaScript: npm, pnpm
   * and yarn installs. Python (pip suites only): CI's pip installs, then `pip install pytest`;
   * unset when CI has none.
   */
  installSteps?: InstallStep[];
  /** Where the Node major came from: `.nvmrc`, `.node-version`, `engines.node`, `CI`, or `default`. JavaScript only. */
  nodeSource?: NodeSource;
  /**
   * Set only when the test files form more than one suite (one per language and package; see
   * detectSuites): every suite's environment, in order, the first of which this object's own fields
   * repeat. Absent for a single suite, whose environment is exactly what it was before suites.
   */
  suites?: Environment[];
};

export type NodeSource = ".nvmrc" | ".node-version" | "engines.node" | "CI" | "default";

/**
 * Placeholder variables for every run. CI makes tools non-interactive. DATABASE_URL lets a Prisma
 * or Drizzle config file load (they throw when it is unset); nothing listens there, so a test that
 * really needs a database still fails, honestly. A row with a CI Postgres service gets the real
 * URL instead (see withServices), and a row whose CI test job sets its own DATABASE_URL gets that
 * one (see withCi).
 */
export const CONTAINER_ENV: Record<string, string> = {
  CI: "true",
  DATABASE_URL: "postgresql://hecate:hecate@localhost:5432/hecate",
};

export type Unsupported = { supported: false; reason: "env_unsupported"; detail: string };

/** Reads a file at the base commit; null when it does not exist. */
export type FileReader = (path: string) => Promise<string | null>;

export type RepoProbe = {
  /** Repository-relative paths of the files the test patch writes. */
  testFiles: string[];
  read: FileReader;
  /** Repository-relative paths of the GitHub workflow files (`.github/workflows/*.yml`); none when unset. */
  workflowFiles?: string[];
  /**
   * Repository-relative paths of every package.json in the tree (untracked ones included, since the
   * patches are applied but not staged; node_modules excluded). Read only by the no-package fallback
   * (looseNodeTest); when unset that fallback is not tried.
   */
  packageJsonFiles?: string[];
};

export const DEFAULT_NODE_MAJOR = 22;
/** Written into /patches by the runner; records `file::describe > test` → status for node --test. */
export const NODE_TEST_REPORTER_PATH = "/patches/reporter.mjs";

const LOCKFILES = ["bun.lockb", "bun.lock", "pnpm-lock.yaml", "yarn.lock", "package-lock.json"] as const;

type Pkg = Record<string, unknown>;

function parsePkg(text: string | null): Pkg | null | "invalid" {
  if (text == null) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" ? (value as Pkg) : "invalid";
  } catch {
    return "invalid";
  }
}

function hasDependency(pkg: Pkg, name: string): boolean {
  for (const key of ["dependencies", "devDependencies"]) {
    const deps = pkg[key];
    if (deps && typeof deps === "object" && name in (deps as Record<string, unknown>)) return true;
  }
  return false;
}

function unsupported(detail: string): Unsupported {
  return { supported: false, reason: "env_unsupported", detail };
}

function parentDirs(file: string): string[] {
  const parts = file.split("/").slice(0, -1);
  const dirs: string[] = [];
  for (let i = parts.length; i >= 0; i--) dirs.push(parts.slice(0, i).join("/"));
  return dirs;
}

const joinPath = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

/** The nearest directory above `file` that has a package.json, or null. */
async function nearestPackageDir(file: string, read: FileReader): Promise<{ dir: string; pkg: Pkg } | null | Unsupported> {
  for (const dir of parentDirs(file)) {
    const pkg = parsePkg(await read(joinPath(dir, "package.json")));
    if (pkg === "invalid") return unsupported(`${joinPath(dir, "package.json")} is not valid JSON`);
    if (pkg) return { dir, pkg };
  }
  return null;
}

/** Node major from .nvmrc ("24", "v24.1.0") or engines.node (">=20", "^22.0.0"); null if unreadable. */
export function nodeMajorFrom(nvmrc: string | null, engines: unknown): number | null {
  const candidates = [nvmrc, typeof engines === "string" ? engines : null];
  for (const text of candidates) {
    const match = text?.match(/(\d{2})/);
    if (match) return Number(match[1]);
  }
  return null;
}

/** Jest flags we drop from a script: watchers never exit, coverage and silence change nothing we read, and the rest are ours. */
const JEST_DROPPED_FLAG = /^--(watch|watchAll|coverage|silent|ci|json|outputFile|passWithNoTests)(=.*)?$/;
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * A `jest` segment as our Jest JSON command, or null when the segment does not run Jest. Keeps
 * leading `NAME=value` assignments (ESM projects need `NODE_OPTIONS=--experimental-vm-modules`)
 * and the arguments after `jest` (`--config`, test paths), minus the flags in JEST_DROPPED_FLAG.
 */
function jestCommand(segment: string, i: number): string | null {
  const tokens = segment.split(/\s+/);
  const at = tokens.findIndex((t) => t === "jest" || t.endsWith("/jest") || t.endsWith("/jest.js"));
  if (at < 0) return null;
  const env = tokens.slice(0, at).filter((t) => ENV_ASSIGNMENT.test(t));
  const args = tokens.slice(at + 1).filter((t) => !JEST_DROPPED_FLAG.test(t));
  return [...env, `npx jest --ci --json --outputFile=$REPORT_DIR/jest-${i}.json --passWithNoTests`, ...args].join(" ");
}

const DEFAULT_COMMANDS: Record<"vitest" | "jest", TestStep> = {
  vitest: { kind: "vitest", command: "npx vitest run --reporter=json --outputFile=$REPORT_DIR/vitest-0.json --passWithNoTests" },
  jest: { kind: "jest", command: "npx jest --ci --json --outputFile=$REPORT_DIR/jest-0.json --passWithNoTests" },
};

/** How many `npm run` levels a test script is followed through; a run step deeper than this stays opaque. */
export const RUN_STEP_DEPTH = 3;

/**
 * Put in front of a preparation segment that came from inside an expanded script. `npm run` puts
 * `node_modules/.bin` of the package and of every folder above it on PATH; a segment we lift out
 * of the script and run ourselves (`tsc -p .`) needs the same to find its binary.
 */
export const NPM_BIN_PATH = `PATH="$(d=$PWD; while :; do printf '%s:' "$d/node_modules/.bin"; [ "$d" = / ] && break; d=$(dirname "$d"); done)$PATH"`;

/** Options a run step may carry and still be followed: they change only what npm prints. */
const QUIET_RUN_OPTIONS = new Set(["--silent", "-s", "--if-present"]);
/** pnpm and yarn commands that win over a script of the same name in `pnpm x` and `yarn x`. */
const MANAGER_COMMANDS = new Set([
  "add", "audit", "bin", "cache", "config", "create", "dedupe", "dlx", "env", "exec", "global", "i", "import", "info", "init",
  "install", "link", "list", "ls", "outdated", "pack", "patch", "prune", "publish", "rebuild", "remove", "rm", "run", "setup",
  "store", "unlink", "up", "update", "upgrade", "version", "why", "workspace", "workspaces",
]);
/** Shell syntax that makes a segment more than one plain command; such a run step stays opaque. */
const SHELL_SYNTAX = /[|;<>()`&$\\'"*?{}]/;

/** A segment that runs another script of the same package.json, and what to pass it. */
type RunTarget = { manager: "npm" | "pnpm" | "yarn"; name: string; args: string[] };

/**
 * `npm run x`, `npm run-script x`, `pnpm run x`, `pnpm x`, `yarn run x`, `yarn x`, when `x` is a
 * script in `scripts`; null otherwise. npm passes the words after `--` on; a pnpm or yarn segment
 * with words after the name, any workspace or other option (`-w`, `--workspaces`, `--filter`), or
 * any shell syntax is null, so it runs as written, as before.
 */
function runTarget(segment: string, scripts: Record<string, string>): RunTarget | null {
  const dash = segment.search(/\s--(\s|$)/);
  const head = dash < 0 ? segment : segment.slice(0, dash);
  const tail = dash < 0 ? "" : segment.slice(dash).replace(/^\s--/, "").trim();
  if (SHELL_SYNTAX.test(head) || /[|;<>()`&]/.test(tail)) return null;
  const tokens = head.trim().split(/\s+/);
  const manager = tokens[0];
  if (manager !== "npm" && manager !== "pnpm" && manager !== "yarn") return null;
  let rest = tokens.slice(1);
  if (rest[0] === "run" || (manager === "npm" && rest[0] === "run-script")) rest = rest.slice(1);
  else if (manager === "npm" || MANAGER_COMMANDS.has(rest[0] ?? "")) return null;
  const words = rest.filter((t) => !QUIET_RUN_OPTIONS.has(t));
  if (words.length !== 1 || words[0].startsWith("-")) return null;
  const name = words[0];
  if (typeof scripts[name] !== "string") return null;
  if (tail && manager !== "npm") return null;
  return { manager, name, args: tail ? tail.split(/\s+/) : [] };
}

/** A segment of the test script after run steps are expanded; `inner` when it came from inside one. */
type Segment = { text: string; inner: boolean; lifecycle?: boolean };

const splitScript = (script: string) => script.split(/\s*&&\s*/).map((s) => s.trim()).filter(Boolean);

/**
 * A segment that changes the shell itself (`cd`, `export`, a bare `NAME=value`). Every step runs as
 * a line of one shell script, so lifted out of an `npm run` (its own shell) it would carry over
 * into every later step.
 */
const CHANGES_SHELL = /^(?:(?:cd|pushd|popd|export|unset|set|source|\.|alias|umask|ulimit|shopt|trap)(?:\s|$)|[A-Za-z_][A-Za-z0-9_]*=\S*$)/;
/** A segment that changes directory: a later run step would read another folder's package.json. */
const CHANGES_DIR = /^(?:cd|pushd|popd)(?:\s|$)/;

/**
 * Replaces each run step by the named script's own segments, recursively, at most RUN_STEP_DEPTH
 * levels deep; a script already being expanded (one that calls itself) stays opaque, and so does
 * one with no runner in it, even after expanding (a build step), and one with a segment that
 * changes the shell (CHANGES_SHELL). After a `cd`, no later run step is followed. Words after
 * npm's `--` go on the end of the expanded script's last segment, as npm appends them to the
 * script. For npm, `prex` and `postx` run around `x` as `npm run prex` and `npm run postx`.
 */
function expandRunSteps(segments: string[], scripts: Record<string, string>, stack: string[], depth: number): Segment[] {
  const out: Segment[] = [];
  let moved = false;
  for (const segment of segments) {
    if (CHANGES_DIR.test(segment)) moved = true;
    const target = moved ? null : runTarget(segment, scripts);
    if (!target || depth >= RUN_STEP_DEPTH || stack.includes(target.name)) {
      out.push({ text: segment, inner: depth > 0 });
      continue;
    }
    const body = splitScript(scripts[target.name]);
    if (body.some((s) => CHANGES_SHELL.test(s))) {
      out.push({ text: segment, inner: depth > 0 });
      continue;
    }
    if (target.args.length && body.length) body[body.length - 1] += ` ${target.args.join(" ")}`;
    const inner = expandRunSteps(body, scripts, [...stack, target.name], depth + 1);
    // A script with no runner in it (a build) gains nothing from expanding: it runs as written.
    if (!inner.some((s) => !s.lifecycle && runsTests(s.text))) {
      out.push({ text: segment, inner: depth > 0 });
      continue;
    }
    const lifecycle = (prefix: "pre" | "post") =>
      target.manager === "npm" && typeof scripts[prefix + target.name] === "string"
        ? [{ text: `npm run ${prefix}${target.name}`, inner: depth > 0, lifecycle: true }]
        : [];
    out.push(...lifecycle("pre"), ...inner, ...lifecycle("post"));
  }
  return out;
}

/** `tsx --test` or `npx tsx --test`: node's test runner started through tsx, which our reporter works under. */
const TSX_TEST = /(^|\s)(npx\s+)?tsx\s(?:[^|;]*\s)?--test(\s|$)/;
const VITEST = (segment: string) => /\bvitest\b/.test(segment) && !/\bwatch\b/.test(segment);
const NODE_TEST = /\bnode\b[^|;]*\s--test(\s|$)/;

/** Whether stepsFromTestScript turns this segment into a runner step (one whose results we read). */
function runsTests(segment: string): boolean {
  return VITEST(segment) || jestCommand(segment, 0) != null || NODE_TEST.test(segment) || TSX_TEST.test(segment);
}

/**
 * Turns the package's `test` script into steps. `a && b && c` runs as three lines: a `vitest` or
 * `jest` segment becomes our JSON-reporting command, a `node --test` or `tsx --test` segment gets
 * our reporter, and anything else (a build, a typecheck) runs as written so the tests see what they
 * expect. With `scripts` (the package's scripts), a segment that runs another of them (`npm run
 * test:unit`) is first replaced by that script's segments (expandRunSteps). `defaultRunner` (the
 * package's vitest or jest dependency) runs when the script names no runner.
 */
export function stepsFromTestScript(script: string | null, defaultRunner: "vitest" | "jest" | null, scripts?: Record<string, string>): TestStep[] {
  const isDefault = !script || /no test specified/.test(script);
  const top = isDefault ? [] : splitScript(script!);
  const segments: Segment[] = scripts ? expandRunSteps(top, scripts, ["test"], 0) : top.map((text) => ({ text, inner: false }));
  const steps: TestStep[] = [];
  segments.forEach(({ text: segment, inner, lifecycle }, i) => {
    const jest = jestCommand(segment, i);
    if (lifecycle) {
      steps.push({ kind: "prep", command: segment });
    } else if (VITEST(segment)) {
      steps.push({ kind: "vitest", command: `npx vitest run --reporter=json --outputFile=$REPORT_DIR/vitest-${i}.json --passWithNoTests` });
    } else if (jest) {
      steps.push({ kind: "jest", command: jest });
    } else if (NODE_TEST.test(segment)) {
      const command = segment.replace(/\s--test(?=\s|$)/, ` --test --test-reporter=${NODE_TEST_REPORTER_PATH}`);
      steps.push({ kind: "node-test", command: `REPORT=$REPORT_DIR/node-${i}.json ${command}` });
    } else if (TSX_TEST.test(segment)) {
      // tsx is in node_modules/.bin, which is on PATH only inside npm run: start it through npx.
      const command = segment
        .replace(/(^|\s)(?:npx\s+)?tsx(?=\s)/, "$1npx tsx")
        .replace(/\s--test(?=\s|$)/, ` --test --test-reporter=${NODE_TEST_REPORTER_PATH}`);
      steps.push({ kind: "node-test", command: `REPORT=$REPORT_DIR/node-${i}.json ${command}` });
    } else {
      steps.push({ kind: "prep", command: inner ? `${NPM_BIN_PATH} ${segment}` : segment });
    }
  });
  if (!steps.some((s) => s.kind !== "prep") && defaultRunner) steps.push({ ...DEFAULT_COMMANDS[defaultRunner] });
  return steps;
}

/**
 * Works out the environment for the package that holds the test files. Looks at the nearest
 * package.json above each test file, the workspace root, the lockfiles, and the Node version.
 */
export async function detectEnvironment(probe: RepoProbe): Promise<Environment | Unsupported> {
  const groups = await suiteGroups(probe);
  if ("supported" in groups) return groups;
  // One suite: the single-package detection, on every test file, exactly as before suites existed.
  if (groups.length <= 1) return detectOne(probe, testLanguage(probe.testFiles) === "python" ? "python" : "javascript");
  if (groups.length > MAX_SUITES) {
    return unsupported(`test files form ${groups.length} suites, more than ${MAX_SUITES}: ${groups.map(suiteLabel).join("; ")}`);
  }
  const suites: Environment[] = [];
  for (const group of groups) {
    const env = await detectOne({ ...probe, testFiles: group.files }, group.language);
    if (!env.supported) return unsupported(`suite ${suiteLabel(group)}: ${env.detail}`);
    suites.push(env);
  }
  return { ...suites[0], suites };
}

/** One suite's environment: the language's detector, then what CI says. */
async function detectOne(probe: RepoProbe, language: SuiteLanguage): Promise<Environment | Unsupported> {
  const env = language === "python" ? await detectPythonEnvironment(probe) : await detectNodeEnvironment(probe);
  return env.supported ? withCi(env, probe) : env;
}

/** The most suites a row may have; more is env_unsupported. */
export const MAX_SUITES = 4;

export type SuiteLanguage = "javascript" | "python";

/** A group of test files that run together: one language, one package. */
export type SuiteGroup = { language: SuiteLanguage; packageDir: string; files: string[] };

/** `python in backend`, `javascript in .` */
export function suiteLabel(suite: { language: SuiteLanguage; packageDir: string }): string {
  return `${suite.language} in ${suite.packageDir || "."}`;
}

/** The language of an Environment's suite. */
export function envLanguage(env: Environment): SuiteLanguage {
  return env.runners.includes("pytest") ? "python" : "javascript";
}

/**
 * Splits the test files into suites, one per (language, package), sorted by package directory and
 * then language. The package is what the single-suite detection finds for a file: the nearest
 * package.json for JavaScript and TypeScript, the nearest Python manifest for Python. A file with no
 * package above it joins the language's only package when there is exactly one, else the root
 * (as the single detection treats it). When the row has no Python test file, every test file counts
 * as JavaScript, fixtures included (as before); when it has both languages, files that are neither
 * (fixtures, snapshots) join no suite. An invalid package.json on the way is env_unsupported.
 */
export async function suiteGroups(probe: RepoProbe): Promise<SuiteGroup[] | Unsupported> {
  const { read } = probe;
  const python = probe.testFiles.filter((f) => PY_FILE.test(f));
  const js = python.length ? probe.testFiles.filter((f) => JS_FILE.test(f)) : probe.testFiles;
  const exists = async (dir: string, name: string) => (await read(joinPath(dir, name))) != null;
  const groups: SuiteGroup[] = [];

  const place = (language: SuiteLanguage, placed: Array<{ file: string; dir: string | null }>) => {
    const dirs = [...new Set(placed.map((p) => p.dir).filter((d): d is string => d != null))];
    const fallback = dirs.length === 1 ? dirs[0] : "";
    for (const { file, dir } of placed) {
      const packageDir = dir ?? fallback;
      let group = groups.find((g) => g.language === language && g.packageDir === packageDir);
      if (!group) groups.push((group = { language, packageDir, files: [] }));
      group.files.push(file);
    }
  };

  const jsPlaced: Array<{ file: string; dir: string | null }> = [];
  for (const file of js) {
    const nearest = await nearestPackageDir(file, read);
    if (nearest && "supported" in nearest) return nearest;
    jsPlaced.push({ file, dir: nearest ? nearest.dir : null });
  }
  place("javascript", jsPlaced);

  const pyPlaced: Array<{ file: string; dir: string | null }> = [];
  for (const file of python) {
    let dir: string | null = null;
    for (const candidate of parentDirs(file)) {
      if (await anyExists(candidate, PY_MANIFESTS, exists)) { dir = candidate; break; }
    }
    pyPlaced.push({ file, dir });
  }
  place("python", pyPlaced);

  return groups.sort((a, b) => a.packageDir.localeCompare(b.packageDir) || a.language.localeCompare(b.language));
}

/**
 * Applies what the CI job that runs the tests says. Its Postgres service, only when one of the
 * job's test steps runs this suite (jobRunsSuite): `services`, the real DATABASE_URL in place of
 * the placeholder, the service in the Dockerfile provenance. When the job has no service container
 * at all, the DATABASE_URL it sets for its tests (step, job or workflow `env`), when it is a plain
 * value, replaces the placeholder the same way, for the same suites. For JavaScript, its install steps
 * (every directory it installs in, in order) and, when no repository file names a Node version, its
 * setup-node version. For a pip suite the job runs, its pip installs, then `pip install pytest`.
 * Without CI, `services: []`, `installSteps: []` (JavaScript) and nothing else changes.
 */
export async function withCi(env: Environment, probe: RepoProbe): Promise<Environment> {
  const files = [];
  for (const path of probe.workflowFiles ?? []) {
    const text = await probe.read(path);
    if (text != null) files.push({ path, text });
  }
  const ci = ciTestJob(files, env.packageDir);
  const js = !env.runners.includes("pytest");
  const runs = ci != null && jobRunsSuite(ci, env.packageDir, js ? "javascript" : "python");
  const services = ci && runs ? servicesFromJob(ci) : [];
  const installSteps = js ? (ci ? installStepsFromJob(ci) : []) : ci && runs && env.packageManager === "pip" ? pythonInstallSteps(pipInstallStepsFromJob(ci)) : [];
  const ciNode = ci && js && env.nodeSource === "default" ? nodeMajorFromJob(ci) : null;
  let out: Environment = { ...env, services, ...(js || installSteps.length ? { installSteps } : {}) };
  if (ciNode != null) {
    const image = `node:${ciNode}-bookworm`;
    out = { ...out, image, nodeSource: "CI", dockerfile: out.dockerfile.replace(/^FROM .*$/m, `FROM ${image}`) };
  }
  if (installSteps.length) {
    const lines = installSteps.map((step) => `# cd ${step.cwd || "."} && ${step.command}`);
    out.dockerfile = out.dockerfile.replace(/^# cd .*\n/m, lines.join("\n") + "\n");
  }
  if (services.length) {
    out.env = { ...env.env, DATABASE_URL: services[0].containerDatabaseUrl };
    out.dockerfile = out.dockerfile.replace(/^ENV DATABASE_URL=.*$/m, `ENV DATABASE_URL=${out.env.DATABASE_URL}`)
      .replace(/^WORKDIR \/work$/m, (line) => [line, ...serviceProvenance(services)].join("\n"));
  } else {
    // A job with no service containers at all: its own DATABASE_URL (a SQLite file, `sqlite:///:memory:`)
    // replaces the placeholder, which would otherwise override it and send the code to a Postgres
    // nobody runs. A job with a service the validator does not start (MySQL) keeps the placeholder.
    const ciUrl = ci && runs && !jobHasServices(ci) ? databaseUrlFromJob(ci) : null;
    if (ciUrl != null) {
      out.env = { ...env.env, DATABASE_URL: ciUrl };
      out.dockerfile = out.dockerfile.replace(/^ENV DATABASE_URL=.*$/m, `# DATABASE_URL from CI\nENV DATABASE_URL=${ciUrl}`);
    }
  }
  return out;
}

/** CI's pip installs, then pytest (in the last one's directory); [] when CI has none. */
function pythonInstallSteps(pip: InstallStep[]): InstallStep[] {
  if (!pip.length) return [];
  const last = pip[pip.length - 1];
  return [...pip, { dir: last.cwd, cwd: last.cwd, command: "pip install pytest" }];
}

/**
 * What a run installs with: CI's install steps, else the detected single install. `cwd` is where
 * each command runs, `dir` the package it installs.
 */
export function installPlan(env: Environment): InstallStep[] {
  if (!env.installSteps?.length) return [{ dir: env.installDir, cwd: env.installDir, command: env.installCommand }];
  // The image has no pnpm or yarn until corepack provides them, as the single install does.
  const corepack = (command: string) => (/^(pnpm|yarn)\b/.test(command) ? `corepack enable && ${command}` : command);
  return env.installSteps.map((step) => ({ ...step, command: corepack(step.command) }));
}

/** The JavaScript half of detectEnvironment. */
async function detectNodeEnvironment(probe: RepoProbe): Promise<Environment | Unsupported> {
  const { read } = probe;
  const rootPkg = parsePkg(await read("package.json"));
  if (rootPkg === "invalid") return unsupported("package.json is not valid JSON");
  if (probe.testFiles.length === 0 && !rootPkg) return unsupported("no package.json at the repository root");

  // Which package do the tests belong to?
  let found: { dir: string; pkg: Pkg } | null = null;
  for (const file of probe.testFiles) {
    const nearest = await nearestPackageDir(file, read);
    if (nearest && "supported" in nearest) return nearest;
    if (!nearest) continue;
    if (found && found.dir !== nearest.dir) return unsupported(`test files span two packages: ${found.dir || "."} and ${nearest.dir || "."}`);
    found = nearest;
  }
  let loose: LooseNodeTest | null = null;
  if (!found) {
    if (!rootPkg) {
      const fallback = await looseNodeTest(probe);
      if ("supported" in fallback) return fallback;
      loose = fallback;
      found = { dir: "", pkg: fallback.pkg };
    } else {
      found = { dir: "", pkg: rootPkg };
    }
  }
  const { dir: packageDir, pkg } = found;

  // Workspace root or single package?
  const workspaceRoot = Boolean(rootPkg && (rootPkg.workspaces || (await read("pnpm-workspace.yaml")) != null));
  const installDir = loose ? loose.installDir : workspaceRoot ? "" : packageDir;

  // Package manager, from the lockfile at the install dir (falling back to the root).
  const lockfiles = new Set<string>();
  for (const dir of [...new Set([installDir, ""])]) {
    for (const name of LOCKFILES) if ((await read(joinPath(dir, name))) != null) lockfiles.add(name);
  }
  let packageManager: Environment["packageManager"];
  let installCommand: string;
  let enable = "";
  if (lockfiles.has("bun.lockb") || lockfiles.has("bun.lock")) return unsupported("bun lockfile; bun is not installed in the image");
  if (lockfiles.has("pnpm-lock.yaml")) { packageManager = "pnpm"; installCommand = "corepack enable && pnpm install --frozen-lockfile"; enable = "RUN corepack enable"; }
  else if (lockfiles.has("yarn.lock")) { packageManager = "yarn"; installCommand = "corepack enable && yarn install --immutable"; enable = "RUN corepack enable"; }
  else if (lockfiles.has("package-lock.json")) { packageManager = "npm"; installCommand = "npm ci"; }
  else { packageManager = "npm"; installCommand = "npm install"; }

  // Test steps from the package's own script.
  const scripts = (pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {}) as Record<string, unknown>;
  const testScript = typeof scripts.test === "string" ? scripts.test : null;
  const defaultRunner = hasDependency(pkg, "vitest") ? "vitest" : hasDependency(pkg, "jest") ? "jest" : null;
  const scriptTexts = Object.fromEntries(Object.entries(scripts).filter((e): e is [string, string] => typeof e[1] === "string"));
  const testSteps = loose ? loose.testSteps : stepsFromTestScript(testScript, defaultRunner, scriptTexts);
  const runners = [...new Set(testSteps.map((s) => s.kind).filter((k): k is Runner => k !== "prep"))];
  if (runners.length === 0) {
    const where = packageDir || "the repository root";
    if (testScript && !/no test specified/.test(testScript)) return unsupported(`test script in ${where} uses none of vitest, jest, or node --test: ${testScript}`);
    return unsupported(`no vitest or jest dependency and no test script in ${where}`);
  }

  // Node version.
  const engines = (pkg.engines ?? rootPkg?.engines) as Record<string, unknown> | undefined;
  // Repository files first; CI's setup-node version is applied later (withCi) only when none says.
  let nodeSource: NodeSource = "default";
  let major = DEFAULT_NODE_MAJOR;
  for (const [source, text] of [[".nvmrc", await read(".nvmrc")], [".node-version", await read(".node-version")], ["engines.node", null]] as const) {
    const found = nodeMajorFrom(text, source === "engines.node" ? engines?.node : undefined);
    if (found != null) { major = found; nodeSource = source; break; }
  }
  const image = `node:${major}-bookworm`;

  const dockerfile = [
    `FROM ${image}`, enable, "WORKDIR /work",
    ...Object.entries(CONTAINER_ENV).map(([k, v]) => `ENV ${k}=${v}`),
    loose ? `# no package.json above the test files: node --test from the repository root, install in ${installDir || "."}` : "",
    `# cd ${installDir || "."} && ${installCommand}`,
    `# cd ${packageDir || "."}`,
    ...testSteps.map((s) => `# ${s.command}`),
  ].filter(Boolean).join("\n") + "\n";

  return { supported: true, runners, packageManager, packageDir, installDir, installCommand, testSteps, env: CONTAINER_ENV, dockerfile, image, nodeSource };
}

/** The no-package fallback's choice: the one package.json to install, and the node --test step run from the root. */
type LooseNodeTest = { installDir: string; pkg: Pkg; testSteps: TestStep[] };

const NODE_TEST_IMPORT = /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*)(["'])node:test\1/;
/** `.test.mjs`, `.spec.ts`: an ending other test files in the same folder share. */
const COMPOUND_TEST_ENDING = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const NO_PACKAGE = "no package.json above the test files or at the repository root";

/**
 * Test files with no package.json above them and none at the root (jjacobhw/roomie: `tests/*.test.mjs`
 * at the root, importing `node:test` and `../backend/expenses.ts`, with the only package.json in
 * `backend/`). When a test file imports `node:test` and the repository has exactly one package.json,
 * the tests run with `node --test` from the root and the install happens in that package's folder.
 * The paths are one unquoted glob per folder and compound ending (`tests/*.test.mjs`), so the folder's
 * older tests run too and the shell expands it (node --test reads globs itself only from Node 21),
 * and a plain-ending file's own path. Otherwise env_unsupported, saying which condition failed.
 */
async function looseNodeTest(probe: RepoProbe): Promise<LooseNodeTest | Unsupported> {
  if (!probe.packageJsonFiles) return unsupported(NO_PACKAGE);
  const code: string[] = [];
  let importsNodeTest = false;
  for (const file of probe.testFiles.filter((f) => JS_FILE.test(f))) {
    const text = await probe.read(file);
    if (text == null) continue;
    code.push(file);
    if (NODE_TEST_IMPORT.test(text)) importsNodeTest = true;
  }
  if (!importsNodeTest) return unsupported(NO_PACKAGE);

  const manifests = [...new Set(probe.packageJsonFiles)].sort();
  if (manifests.length === 0) return unsupported("no package.json in the repository");
  let manifest = manifests[0];
  if (manifests.length > 1) {
    const reached = await packagesReached(code, manifests, probe.read);
    const choices = `${manifests.length} packages to choose from: ${manifests.join(", ")}`;
    if (reached.length === 0) return unsupported(`no package.json above the test files, and ${choices}; the test files' imports reach none of them`);
    if (reached.length > 1) return unsupported(`no package.json above the test files, and ${choices}; the test files' imports reach ${reached.length}: ${reached.join(", ")}`);
    manifest = reached[0];
  }
  const pkg = parsePkg(await probe.read(manifest));
  if (pkg === "invalid") return unsupported(`${manifest} is not valid JSON`);
  if (pkg == null) return unsupported("no package.json in the repository");

  const paths: string[] = [];
  for (const file of code) {
    const slash = file.lastIndexOf("/");
    const ending = file.slice(slash + 1).match(COMPOUND_TEST_ENDING)?.[0];
    const path = ending ? `${slash < 0 ? "" : file.slice(0, slash + 1)}*${ending}` : file;
    if (!paths.includes(path)) paths.push(path);
  }
  const command = `REPORT=$REPORT_DIR/node-0.json node --test --test-reporter=${NODE_TEST_REPORTER_PATH} ${paths.join(" ")}`;
  return { installDir: posix.dirname(manifest) === "." ? "" : posix.dirname(manifest), pkg, testSteps: [{ kind: "node-test", command }] };
}

/** `from "./x"`, `import "./x"`, `import("./x")`, `require("./x")`: relative specifiers only. */
const RELATIVE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(["'])(\.\.?\/[^"'\n]+)\1/g;
/** Most files read along one import chain, the test file included. */
export const IMPORT_CHAIN_DEPTH = 5;
const RESOLVE_SUFFIXES = ["", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", "/index.ts", "/index.js", "/index.mjs"];

/**
 * The package.json files whose folders the test files' relative imports reach (jjacobhw/roomie has
 * `backend/` and `frontend/`; its tests import `../backend/expenses.ts`, some through
 * `tests/expense_test_helpers.mjs`). A chain is followed through files that sit outside every package
 * folder, read from the tree, until it reaches a path inside a package folder or ends, at most
 * IMPORT_CHAIN_DEPTH files long. Sorted.
 */
async function packagesReached(testFiles: string[], manifests: string[], read: FileReader): Promise<string[]> {
  const dirs = manifests.map((m) => ({ manifest: m, dir: posix.dirname(m) }));
  const owner = (path: string) => dirs.find((d) => d.dir !== "." && path.startsWith(`${d.dir}/`))?.manifest;
  const reached = new Set<string>();
  /** The shortest depth each file was followed at; a file met again at the same or a greater depth adds nothing. */
  const seen = new Map<string, number>();
  const follow = async (file: string, text: string, depth: number) => {
    for (const match of text.matchAll(RELATIVE_IMPORT)) {
      const target = posix.normalize(posix.join(posix.dirname(file), match[2]));
      if (target.startsWith("..")) continue;
      const pkg = owner(target);
      if (pkg) { reached.add(pkg); continue; }
      if (depth >= IMPORT_CHAIN_DEPTH) continue;
      for (const suffix of RESOLVE_SUFFIXES) {
        const path = target + suffix;
        if (!JS_FILE.test(path)) continue;
        const next = await read(path);
        if (next == null) continue;
        if ((seen.get(path) ?? Infinity) > depth + 1) {
          seen.set(path, depth + 1);
          await follow(path, next, depth + 1);
        }
        break;
      }
    }
  };
  for (const file of testFiles) {
    const text = await read(file);
    if (text == null) continue;
    seen.set(file, 1);
    await follow(file, text, 1);
  }
  return [...reached].sort();
}

// ---------------------------------------------------------------------------------------------
// Python. Chosen when every test file the patch writes that is code is .py; the JS path above is
// unchanged. Rules are in docs/CSE115A_BENCHMARK_VALIDATION.md, "Environment".

const JS_FILE = /\.[cm]?[jt]sx?$/i;
const PY_FILE = /\.py$/i;

/** Which runner family the row's test files belong to. Non-code files (fixtures, snapshots) do not count. */
export function testLanguage(testFiles: string[]): "javascript" | "python" | "mixed" {
  const python = testFiles.some((f) => PY_FILE.test(f));
  const js = testFiles.some((f) => JS_FILE.test(f));
  if (python && js) return "mixed";
  return python ? "python" : "javascript";
}

/** Files that mark a Python package directory, nearest first. */
const PY_MANIFESTS = ["pyproject.toml", "requirements.txt", "setup.py", "setup.cfg"] as const;
/** Extra requirement files installed after requirements.txt when present. */
const PY_EXTRA_REQUIREMENTS = ["requirements-dev.txt", "requirements-test.txt", "dev-requirements.txt"] as const;

export const DEFAULT_PYTHON = "3.12";
/** Oldest Python the image is built from: pytest 8 needs 3.9, and `requires-python = ">=3.7"` templates are common. */
export const MIN_PYTHON_MINOR = 9;
/**
 * What `import cv2` from `opencv-python` loads that python:*-bookworm lacks: libGL.so.1 (libgl1) and
 * GLib (libglib2.0-0). The `-headless` builds need neither.
 */
export const OPENCV_SYSTEM_PACKAGES = ["libgl1", "libglib2.0-0"] as const;
/** `opencv-python` as a requirement; not `opencv-python-headless` or any other name that starts the same. */
const OPENCV_GUI = /(^|[^\w.-])opencv-python(?![\w-])/im;

/** The apt-get line that installs `packages`, as the run and the Harbor Dockerfile run it. */
export function aptInstallCommand(packages: readonly string[]): string {
  return `apt-get update && apt-get install -y --no-install-recommends ${packages.join(" ")}`;
}

/** Written into /patches by the runner and loaded with `-p`; records `file::Class::test` → status. */
export const PYTEST_REPORTER_FILE = "/patches/hecate_pytest_reporter.py";
/** Where uv puts the project's environment: outside the mounted checkout, so every run starts clean. */
const UV_ENVIRONMENT = "/opt/venv";

/**
 * Container variables for Python runs. Poetry installs into the image's Python instead of a venv,
 * and uv into /opt/venv, so nothing a run installs survives in the host checkout; no .pyc files
 * are written into it either.
 */
export const PYTHON_ENV: Record<string, string> = {
  PIP_DISABLE_PIP_VERSION_CHECK: "1",
  PIP_ROOT_USER_ACTION: "ignore",
  PYTHONDONTWRITEBYTECODE: "1",
  POETRY_VIRTUALENVS_CREATE: "false",
  UV_PROJECT_ENVIRONMENT: UV_ENVIRONMENT,
  UV_LINK_MODE: "copy",
};

/**
 * `major.minor` from .python-version ("3.11.4", "3.11"), else the lowest minor `requires-python`
 * allows (">=3.10,<4" → 3.10), raised to MIN_PYTHON_MINOR; null when neither says.
 */
export function pythonVersionFrom(pythonVersion: string | null, pyproject: string | null): string | null {
  const pinned = pythonVersion?.match(/^\s*(\d+)\.(\d+)/m);
  if (pinned) return `${pinned[1]}.${pinned[2]}`;
  const spec = pyproject?.match(/^\s*requires-python\s*=\s*["']([^"']+)["']/m)?.[1];
  if (!spec) return null;
  let lowest: [number, number] | null = null;
  for (const clause of spec.split(",")) {
    const m = clause.trim().match(/^(>=|>|~=|===?|\^|~)?\s*(\d+)(?:\.(\d+))?/);
    if (!m) continue; // `<4`, `!=3.9.*`: upper bounds and exclusions say nothing about the lowest
    const v: [number, number] = [Number(m[2]), Number(m[3] ?? 0)];
    if (!lowest || v[0] > lowest[0] || (v[0] === lowest[0] && v[1] > lowest[1])) lowest = v;
  }
  if (!lowest) return null;
  if (lowest[0] === 3 && lowest[1] < MIN_PYTHON_MINOR) lowest = [3, MIN_PYTHON_MINOR];
  return `${lowest[0]}.${lowest[1]}`;
}

/** The folder above the one pytest runs in, as the shell expands it at run time. */
export const PARENT_DIR = '$(dirname "$PWD")';

/**
 * The pytest command; `runPrefix` is `uv run --no-sync ` or `poetry run ` when the manager owns the
 * environment. `parentOnPath` adds the folder above the package directory to PYTHONPATH (see
 * detectPythonEnvironment).
 */
export function pytestCommand(runPrefix = "", parentOnPath = false): string {
  const plugin = PYTEST_REPORTER_FILE.split("/").pop()!.replace(/\.py$/, "");
  const dir = PYTEST_REPORTER_FILE.slice(0, PYTEST_REPORTER_FILE.lastIndexOf("/"));
  const path = parentOnPath ? `${dir}:${PARENT_DIR}` : dir;
  // --continue-on-collection-errors: without it one file that cannot import stops pytest before any
  // test runs, and every other test in the suite would be absent from that state.
  return `PYTHONPATH=${path} REPORT=$REPORT_DIR/pytest-0.json ${runPrefix}python -m pytest -p ${plugin} -p no:cacheprovider --continue-on-collection-errors`;
}

/**
 * Environment for a row whose test files are Python. The package directory is the nearest one above
 * the test files with a pyproject.toml, requirements.txt, setup.py or setup.cfg, else the root. The
 * install follows the first of uv.lock, poetry.lock, requirements files, an installable
 * pyproject.toml or setup.py, and always ends by installing pytest. The whole suite runs; no file selectors.
 */
export async function detectPythonEnvironment(probe: RepoProbe): Promise<Environment | Unsupported> {
  const { read } = probe;
  const exists = async (dir: string, name: string) => (await read(joinPath(dir, name))) != null;

  let packageDir: string | null = null;
  for (const file of probe.testFiles.filter((f) => PY_FILE.test(f))) {
    let nearest: string | null = null;
    for (const dir of parentDirs(file)) {
      if (await anyExists(dir, PY_MANIFESTS, exists)) { nearest = dir; break; }
    }
    if (nearest == null) continue;
    if (packageDir != null && packageDir !== nearest) return unsupported(`test files span two packages: ${packageDir || "."} and ${nearest || "."}`);
    packageDir = nearest;
  }
  packageDir ??= "";

  // Lockfiles are looked for in the package and then at the root (a uv or Poetry workspace).
  const lockDir = async (name: string) => ((await exists(packageDir!, name)) ? packageDir! : (await exists("", name)) ? "" : null);
  const uvDir = await lockDir("uv.lock");
  const poetryDir = uvDir == null ? await lockDir("poetry.lock") : null;
  const pyproject = await read(joinPath(packageDir, "pyproject.toml"));

  let packageManager: Environment["packageManager"] = "pip";
  let installDir = packageDir;
  let install: string[];
  let runPrefix = "";
  if (uvDir != null) {
    packageManager = "uv"; installDir = uvDir; runPrefix = "uv run --no-sync ";
    install = ["pip install uv", "uv sync --frozen", `uv pip install --python ${UV_ENVIRONMENT}/bin/python pytest`];
  } else if (poetryDir != null) {
    // --no-root: student projects are rarely laid out as an installable package, and Poetry 2 fails
    // the install when the root cannot be built; pytest runs from the package dir, which is on sys.path.
    packageManager = "poetry"; installDir = poetryDir; runPrefix = "poetry run ";
    install = ["pip install poetry", "poetry install --no-interaction --no-root", "pip install pytest"];
  } else {
    const requirements: string[] = [];
    if (await exists(packageDir, "requirements.txt")) {
      requirements.push("requirements.txt");
      for (const name of PY_EXTRA_REQUIREMENTS) if (await exists(packageDir, name)) requirements.push(name);
    }
    // A pyproject.toml that only configures tools (`[tool.pytest.ini_options]`) is not installable.
    const installable = (pyproject != null && /^\[(project|build-system)\]/m.test(pyproject)) || (await exists(packageDir, "setup.py"));
    if (requirements.length) install = [`pip install ${requirements.map((r) => `-r ${r}`).join(" ")}`];
    else if (installable) install = ["pip install -e ."];
    else install = [];
    install.push("pip install pytest");
  }
  const installCommand = install.join(" && ");

  const version = pythonVersionFrom(
    (await read(joinPath(packageDir, ".python-version"))) ?? (await read(".python-version")),
    pyproject,
  ) ?? DEFAULT_PYTHON;
  const image = `python:${version}-bookworm`;

  const manifests = await Promise.all([...PY_MANIFESTS, ...PY_EXTRA_REQUIREMENTS].map((n) => read(joinPath(packageDir!, n))));
  const pytestDeclared = manifests.some((text) => text != null && /\bpytest\b/i.test(text));
  // Comments are left out: a note saying not to install opencv-python is not a requirement.
  const uncommented = (text: string) => text.split("\n").map((line) => line.replace(/#.*$/, "")).join("\n");
  const systemPackages: string[] = manifests.some((text) => text != null && OPENCV_GUI.test(uncommented(text))) ? [...OPENCV_SYSTEM_PACKAGES] : [];

  // A package directory with an __init__.py is a Python package, and its code imports itself by its
  // own name (`from backend.models import Item`), as when the repository runs pytest from the folder
  // above it. pytest runs from the package directory, so that folder goes on PYTHONPATH too.
  const parentOnPath = packageDir !== "" && (await exists(packageDir, "__init__.py"));
  const testSteps: TestStep[] = [{ kind: "pytest", command: pytestCommand(runPrefix, parentOnPath) }];
  const env = { ...CONTAINER_ENV, ...PYTHON_ENV };
  const dockerfile = [
    `FROM ${image}`, "WORKDIR /work",
    ...Object.entries(env).map(([k, v]) => `ENV ${k}=${v}`),
    ...(systemPackages.length ? [`RUN ${aptInstallCommand(systemPackages)}`] : []),
    `# cd ${installDir || "."} && ${installCommand}`,
    `# cd ${packageDir || "."}`,
    ...testSteps.map((s) => `# ${s.command}`),
  ].join("\n") + "\n";

  return { supported: true, runners: ["pytest"], packageManager, packageDir, installDir, installCommand, testSteps, env, dockerfile, image, pytestDeclared, ...(systemPackages.length ? { systemPackages } : {}) };
}

/**
 * The files that make the suite's package directory a package: `package.json` for JavaScript, the
 * Python manifests for Python. [] for the repository root, which exists in every state.
 */
export function packageManifestPaths(env: Environment): string[] {
  if (!env.packageDir) return [];
  const names = env.runners.includes("pytest") ? PY_MANIFESTS : ["package.json"];
  return names.map((name) => joinPath(env.packageDir, name));
}

/** Whether the suite's package exists in a tree: one of packageManifestPaths is there (always, for the root). */
export async function packageExists(env: Environment, read: FileReader): Promise<boolean> {
  const paths = packageManifestPaths(env);
  if (!paths.length) return true;
  for (const path of paths) if ((await read(path)) != null) return true;
  return false;
}

async function anyExists(dir: string, names: readonly string[], exists: (dir: string, name: string) => Promise<boolean>): Promise<boolean> {
  for (const name of names) if (await exists(dir, name)) return true;
  return false;
}
