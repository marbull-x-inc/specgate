// Writes config/<project>/specgate.config.json for benchmark 0004 (protocol, Configuration).
//
//   node gen-config.mjs <work-dir>
//
// Scope, test globs, adapter and tsconfig come from the configs of benchmarks 0001 and 0003.
// `files.io` lists scope files whose import lines name an I/O built-in; `pure.allow` lists the
// package's dependencies and peerDependencies.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const benchmarks = dirname(dirname(here));
const work = process.argv[2];
if (!work) throw new Error("usage: node gen-config.mjs <work-dir>");

const FROM_0001 = ["ms", "scule", "ufo", "zustand", "mantine-hooks", "ahooks", "hono"];
const FROM_0003 = [
  "es-toolkit",
  "defu",
  "valibot",
  "cron-parser",
  "neverthrow",
  "jotai",
  "react-hook-form",
  "react-hotkeys-hook",
  "express-rate-limit",
  "cac",
];
/** The package.json whose dependencies the scope ships with (monorepos: the package's own). */
const PACKAGE_DIR = {
  "mantine-hooks": "packages/@mantine/hooks",
  ahooks: "packages/hooks",
  valibot: "library",
  "react-hotkeys-hook": "packages/react-hotkeys-hook",
};
const IO_BUILTINS = ["fs", "net", "http", "https", "child_process", "dgram", "tls", "worker_threads"];
const IO_IMPORT = new RegExp(
  String.raw`^\s*(?:import|export)\b[^'"]*from\s*['"](?:node:)?(?:${IO_BUILTINS.join("|")})(?:/[^'"]*)?['"]|require\(\s*['"](?:node:)?(?:${IO_BUILTINS.join("|")})['"]`,
);

for (const project of [...FROM_0001, ...FROM_0003]) {
  const bench = FROM_0001.includes(project) ? "0001-oss" : "0003-value-mutants";
  const old = JSON.parse(
    readFileSync(join(benchmarks, bench, "scripts/config", project, "specgate.config.json"), "utf8"),
  );
  const root = join(work, project);
  const pkgPath = join(root, PACKAGE_DIR[project] ?? ".", "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const allow = Object.fromEntries(
    [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})].sort().map((n) => [n, {}]),
  );
  const io = old.surface.include.filter((file) => {
    const path = join(root, file);
    return (
      existsSync(path) &&
      readFileSync(path, "utf8")
        .split("\n")
        .some((line) => IO_IMPORT.test(line))
    );
  });
  const config = {
    surface: { include: old.surface.include, mode: "exported" },
    tests: { include: old.tests.include, adapter: old.tests.adapter },
    ...(old.tsconfig ? { tsconfig: old.tsconfig } : {}),
    files: { io, composition: [] },
    pure: { allow },
    tsdoc: { jsdoc: true },
    provenance: { enabled: false },
    mode: "advisory",
    output: { dir: ".specgate-0004" },
  };
  const out = join(here, "config", project);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "specgate.config.json"), `${JSON.stringify(config, null, 2)}\n`);
  process.stdout.write(`${`${project}: io ${io.length}, allow ${Object.keys(allow).length}`}\n`);
}
