import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { analyze } from "../../src/analyze.ts";
import { type ConfigInput, defineConfig, parseConfig } from "../../src/config/schema.ts";
import { packageName } from "../../src/extract/structure.ts";
import type { Report } from "../../src/ir/schema.ts";
import { workDir } from "../helpers/paths.ts";

const STRUCTURE_RULES = ["pure-imports-io", "imports-composition", "pure-package", "pure-io-module"];

function project(files: Record<string, string>, compilerOptions: Record<string, unknown> = {}): string {
  const dir = workDir("structure");
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        module: "ESNext",
        moduleResolution: "Bundler",
        target: "ES2022",
        types: [],
        ...compilerOptions,
      },
      include: ["src/**/*.ts"],
    }),
  );
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

async function reportOf(dir: string, overrides: ConfigInput = {}): Promise<Report> {
  const config = defineConfig({
    root: dir,
    surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported" },
    tests: { include: ["tests/**/*.test.ts"] },
    files: { io: ["src/infra/**"], composition: ["src/main.ts"] },
    pure: {},
    ...overrides,
  });
  return (await analyze({ ...config, root: dir }, { provenance: false, baseline: null })).report;
}

function structureFindings(report: Report): Array<[string, string, number | undefined]> {
  return report.findings.filter((f) => STRUCTURE_RULES.includes(f.rule)).map((f) => [f.rule, f.file ?? "", f.line]);
}

const DB = `export interface Row { id: string }
export const db = { rows: [] as Row[] };
export function connect(): void {}
`;

describe("file classes", () => {
  test("io and composition come from files globs, every other surface file is pure; io wins", async () => {
    const dir = project({
      "src/domain/order.ts": "export const a = 1;\n",
      "src/infra/db.ts": DB,
      "src/main.ts": "export const b = 2;\n",
    });
    const report = await reportOf(dir, {
      files: { io: ["src/infra/**", "src/main.ts"], composition: ["src/main.ts"] },
    });
    expect(report.files).toEqual([
      { path: "src/domain/order.ts", class: "pure" },
      { path: "src/infra/db.ts", class: "io" },
      { path: "src/main.ts", class: "io" },
    ]);
  });

  test("without pure or files in the config every surface file is pure and the structure rules run", async () => {
    const dir = project({
      "src/domain/order.ts": 'import { readFileSync } from "node:fs";\nexport const a = readFileSync;\n',
    });
    const config = defineConfig({ root: dir, surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported" } });
    const report = (await analyze({ ...config, root: dir }, { provenance: false, baseline: null })).report;
    expect(report.files).toEqual([{ path: "src/domain/order.ts", class: "pure" }]);
    expect(structureFindings(report).map(([rule]) => rule)).toEqual(["pure-io-module"]);
  });
});

describe("pure-imports-io", () => {
  test("a value import from an io file is reported; type-only forms are not", async () => {
    const dir = project({
      "src/infra/db.ts": DB,
      "src/domain/value.ts": 'import { db } from "../infra/db";\nexport const n = db.rows.length;\n',
      "src/domain/mixed.ts":
        'import { type Row, connect } from "../infra/db";\nexport const f = (r: Row) => connect;\n',
      "src/domain/type-clause.ts": 'import type { Row } from "../infra/db";\nexport const g = (r: Row) => r.id;\n',
      "src/domain/type-specifiers.ts": 'import { type Row } from "../infra/db";\nexport const h = (r: Row) => r.id;\n',
      "src/domain/namespace.ts": 'import * as infra from "../infra/db";\nexport const i = infra;\n',
      "src/domain/side-effect.ts": 'import "../infra/db";\nexport const j = 1;\n',
      "src/domain/dynamic.ts": 'export const k = () => import("../infra/db");\n',
      "src/domain/reexport.ts": 'export { connect } from "../infra/db";\n',
      "src/domain/reexport-type.ts": 'export type { Row } from "../infra/db";\n',
      "src/domain/star.ts": 'export * from "../infra/db";\n',
    });
    const report = await reportOf(dir);
    expect(structureFindings(report)).toEqual([
      ["pure-imports-io", "src/domain/dynamic.ts", 1],
      ["pure-imports-io", "src/domain/mixed.ts", 1],
      ["pure-imports-io", "src/domain/namespace.ts", 1],
      ["pure-imports-io", "src/domain/reexport.ts", 1],
      ["pure-imports-io", "src/domain/side-effect.ts", 1],
      ["pure-imports-io", "src/domain/star.ts", 1],
      ["pure-imports-io", "src/domain/value.ts", 1],
    ]);
    expect(report.findings.find((f) => f.file === "src/domain/value.ts")?.message).toBe(
      "src/domain/value.ts imports a value from src/infra/db.ts, an io file; a pure file imports only types from io files (`import type`) and receives the implementation as a parameter",
    );
  });

  test("an import through a paths alias resolves to the io file", async () => {
    const dir = project(
      {
        "src/infra/db.ts": DB,
        "src/domain/alias.ts": 'import { db } from "@infra/db";\nexport const n = db;\n',
      },
      { baseUrl: ".", paths: { "@infra/*": ["src/infra/*"] } },
    );
    expect(structureFindings(await reportOf(dir))).toEqual([["pure-imports-io", "src/domain/alias.ts", 1]]);
  });

  test("an io file imports io and pure files freely", async () => {
    const dir = project({
      "src/infra/db.ts": DB,
      "src/infra/repo.ts":
        'import { db } from "./db";\nimport { rule } from "../domain/rule";\nexport const r = [db, rule];\n',
      "src/domain/rule.ts": "export const rule = 1;\n",
    });
    expect(structureFindings(await reportOf(dir))).toEqual([]);
  });
});

describe("imports-composition", () => {
  test("pure and io files import nothing from a composition file, not even types; composition imports anything", async () => {
    const dir = project({
      "src/main.ts":
        'import { db } from "./infra/db";\nimport { rule } from "./domain/rule";\nexport type App = { n: number };\nexport const app = [db, rule];\n',
      "src/infra/db.ts": DB,
      "src/infra/uses-main.ts": 'import { app } from "../main";\nexport const u = app;\n',
      "src/domain/rule.ts": "export const rule = 1;\n",
      "src/domain/typed.ts": 'import type { App } from "../main";\nexport const t = (a: App) => a.n;\n',
    });
    expect(structureFindings(await reportOf(dir))).toEqual([
      ["imports-composition", "src/domain/typed.ts", 1],
      ["imports-composition", "src/infra/uses-main.ts", 1],
    ]);
  });
});

describe("pure-io-module and pure-package", () => {
  test("I/O built-ins are reported in every form, type-only imports are not", async () => {
    const dir = project({
      "src/domain/fs.ts": 'import { readFileSync } from "node:fs";\nexport const a = readFileSync;\n',
      "src/domain/promises.ts": 'import { readFile } from "fs/promises";\nexport const b = readFile;\n',
      "src/domain/net.ts": 'export const c = () => import("node:net");\n',
      "src/domain/require.ts":
        'declare const require: (m: string) => unknown;\nexport const d = require("child_process");\n',
      "src/domain/typed.ts": 'import type { Stats } from "node:fs";\nexport const e = (s: Stats) => s.size;\n',
    });
    expect(structureFindings(await reportOf(dir))).toEqual([
      ["pure-io-module", "src/domain/fs.ts", 1],
      ["pure-io-module", "src/domain/net.ts", 1],
      ["pure-io-module", "src/domain/promises.ts", 1],
      ["pure-io-module", "src/domain/require.ts", 2],
    ]);
  });

  test("a package or other built-in is reported unless pure.allow lists it; io files import any package", async () => {
    const dir = project({
      "src/domain/schema.ts": 'import { z } from "zod";\nexport const S = z.string();\n',
      "src/domain/path.ts": 'import { join } from "node:path";\nexport const p = join;\n',
      "src/domain/sub.ts": 'import { z } from "zod/v4";\nexport const T = z.number();\n',
      "src/infra/http.ts": 'import { z } from "zod";\nexport const U = z;\n',
    });
    expect(structureFindings(await reportOf(dir))).toEqual([
      ["pure-package", "src/domain/path.ts", 1],
      ["pure-package", "src/domain/schema.ts", 1],
      ["pure-package", "src/domain/sub.ts", 1],
    ]);
    expect(structureFindings(await reportOf(dir, { pure: { allow: { zod: {}, path: {} } } }))).toEqual([]);
    expect(structureFindings(await reportOf(dir, { pure: { allow: { zod: {}, "node:path": {} } } }))).toEqual([]);
  });

  test("packageName keeps the scope and drops the subpath", () => {
    expect(packageName("@scope/name/sub/path")).toBe("@scope/name");
    expect(packageName("name/sub")).toBe("name");
    expect(packageName("name")).toBe("name");
  });
});

describe("config", () => {
  test("pure.allow reads throws declarations and merges across presets", () => {
    const config = parseConfig({
      presets: [{ name: "base", pure: { allow: { zod: { throws: { "ZodType.parse": "ZodError" } } } } }],
      pure: { allow: { "date-fns": {} } },
    });
    expect(config.pure).toEqual({
      allow: { zod: { throws: { "ZodType.parse": "ZodError" } }, "date-fns": { throws: {} } },
      random: [],
      log: [],
      locators: [],
    });
    expect(config.files).toEqual({ io: [], composition: [] });
  });

  test("a malformed pure.allow names the path", () => {
    expect(() => parseConfig({ pure: { allow: { zod: true } } })).toThrow(/pure\.allow\.zod must be an object/);
    expect(() => parseConfig({ pure: { allow: { zod: { throws: { parse: 1 } } } } })).toThrow(
      /pure\.allow\.zod\.throws\.parse must be a string/,
    );
  });
});
