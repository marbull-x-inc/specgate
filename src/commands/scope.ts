import { execFileSync } from "node:child_process";
import type { Unit } from "../ir/schema.ts";
import type { ValueMutant } from "../mutants/index.ts";

/**
 * `specgate scope --since <ref>` (design 0005, phase 7): the units a change touches and the lines
 * they own, in the forms a mutation run takes.
 *
 * @remarks
 * A unit is in scope when a line it owns changed since `ref`: its own lines, the helpers it
 * reaches, the module-level constants it reads. A pull request mutates that scope; a scheduled
 * run mutates everything and refreshes the baseline the gate compares against.
 */
export interface Scope {
  units: Array<{ id: string; file: string; line: number; endLine: number }>;
  /** Owned line ranges per file, merged, sorted: `file:start-end` (Stryker's `--mutate`). */
  ranges: string[];
  /** Ids of the value mutants on those units (`specgate mutate run --only`). */
  valueMutants: string[];
}

/** Changed lines per file since a ref; `"all"` for a file that is new. */
export type ChangedLines = Map<string, Set<number> | "all">;

/** The lines each unit owns, per file. */
function ownedRanges(unit: Unit): Array<{ file: string; line: number; endLine: number }> {
  return [
    { file: unit.file, line: unit.line, endLine: unit.endLine },
    ...(unit.helperRanges ?? []).map((r) => ({ file: unit.file, ...r })),
    ...(unit.constantRanges ?? []).map((r) => ({ file: r.file, line: r.line, endLine: r.endLine })),
  ];
}

function merge(ranges: ReadonlyArray<{ line: number; endLine: number }>): Array<{ line: number; endLine: number }> {
  const sorted = [...ranges].sort((a, b) => a.line - b.line || a.endLine - b.endLine);
  const out: Array<{ line: number; endLine: number }> = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && r.line <= last.endLine + 1) last.endLine = Math.max(last.endLine, r.endLine);
    else out.push({ ...r });
  }
  return out;
}

export function scopeOf(
  units: readonly Unit[],
  changed: ChangedLines,
  valueMutants: readonly ValueMutant[] = [],
): Scope {
  const touched = (r: { file: string; line: number; endLine: number }): boolean => {
    const lines = changed.get(r.file);
    if (lines === undefined) return false;
    if (lines === "all") return true;
    for (let l = r.line; l <= r.endLine; l++) if (lines.has(l)) return true;
    return false;
  };
  const inScope = units.filter((u) => (u.kind === "function" || u.kind === "method") && ownedRanges(u).some(touched));
  const byFile = new Map<string, Array<{ line: number; endLine: number }>>();
  for (const u of inScope) for (const r of ownedRanges(u)) byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]);
  const ids = new Set(inScope.map((u) => u.id));
  return {
    units: inScope
      .map((u) => ({ id: u.id, file: u.file, line: u.line, endLine: u.endLine }))
      .sort((a, b) => a.file.localeCompare(b.file, "en") || a.line - b.line),
    ranges: [...byFile]
      .sort(([a], [b]) => a.localeCompare(b, "en"))
      .flatMap(([file, rs]) => merge(rs).map((r) => `${file}:${r.line}-${r.endLine}`)),
    valueMutants: valueMutants.filter((m) => ids.has(m.unit)).map((m) => m.id),
  };
}

/**
 * Lines changed since `ref` in the working tree, from `git diff --unified=0` (new-side line
 * numbers), plus untracked files as wholly new. Paths relative to the repository root.
 *
 * @throws {@link Error} when git fails (not a repository, unknown ref)
 */
export function changedLinesSince(root: string, ref: string): ChangedLines {
  const git = (args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const prefix = git(["rev-parse", "--show-prefix"]).trim();
  const relative = (path: string): string | undefined =>
    path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
  const out: ChangedLines = new Map();
  let file: string | undefined;
  for (const line of git(["diff", "--unified=0", "--no-color", "--no-renames", ref, "--", "."]).split("\n")) {
    if (line.startsWith("+++ ")) {
      const path = line.slice(4);
      file = path === "/dev/null" ? undefined : relative(path.replace(/^b\//, ""));
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk === undefined || hunk === null || file === undefined) continue;
    const start = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    const known = out.get(file);
    if (known === "all") continue;
    const lines = known ?? new Set<number>();
    // A pure deletion (count 0) touches the line it sat after.
    if (count === 0) lines.add(Math.max(start, 1));
    for (let l = start; l < start + count; l++) lines.add(l);
    out.set(file, lines);
  }
  for (const path of git(["ls-files", "--others", "--exclude-standard", "--full-name", "--", "."]).split("\n")) {
    const rel = path === "" ? undefined : relative(path);
    if (rel !== undefined) out.set(rel, "all");
  }
  return out;
}

/** The scope as text for people: the units, then the two command-line forms. */
export function renderScope(scope: Scope, ref: string): string {
  if (scope.units.length === 0) return `scope: no function or method changed since ${ref}\n`;
  const lines = [
    `scope: ${scope.units.length} unit(s) changed since ${ref}`,
    ...scope.units.map((u) => `  ${u.id}  ${u.file}:${u.line}-${u.endLine}`),
    "",
    `stryker: --mutate ${scope.ranges.join(",")}`,
    ...(scope.valueMutants.length > 0 ? [`specgate mutate run: --only ${scope.valueMutants.join(",")}`] : []),
  ];
  return `${lines.join("\n")}\n`;
}
