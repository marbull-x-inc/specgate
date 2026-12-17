import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { analyze } from "../../src/analyze.ts";
import { type ConfigInput, defineConfig } from "../../src/config/schema.ts";
import { extractTests } from "../../src/extract/tests/index.ts";
import { workDir } from "../helpers/paths.ts";

/** Writes `files` (path → content) under a fresh project with a tsconfig. */
function project(files: Record<string, string>): string {
  const dir = workDir("pinned");
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler", target: "ES2022", types: [] },
      include: ["src/**/*.ts", "tests/**/*.ts"],
    }),
  );
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

async function reportOf(dir: string, overrides: ConfigInput = {}) {
  const config = defineConfig({
    root: dir,
    surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported" },
    tests: { include: ["tests/**/*.test.ts"] },
    ...overrides,
  });
  return (await analyze({ ...config, root: dir }, { provenance: false, baseline: null })).report;
}

const PATHS = Array.from({ length: 26 }, (_, i) => `/denied/path-${String.fromCharCode(97 + i)}`);

const DENY = `
export const DENIED_PATHS: readonly string[] = [
${PATHS.map((p) => `  "${p}",`).join("\n")}
];

export const DENIED_PREFIXES = ["/two-factor/", "/passkey/"] as const;

/**
 * A \`path\` in \`DENIED_PATHS\` or starting with one of \`DENIED_PREFIXES\` is denied.
 */
export function isDenied(path: string): boolean {
  return DENIED_PATHS.includes(path) || DENIED_PREFIXES.some((prefix) => path.startsWith(prefix));
}
`;

describe("member decisions", () => {
  test("each literal element of a collection used for membership is a decision, prefixes probed as prefixes", async () => {
    const report = await reportOf(project({ "src/deny.ts": DENY }));
    const members = (report.units.find((u) => u.id === "isDenied")?.decisions ?? []).filter((d) => d.kind === "member");
    expect(members.filter((d) => d.collection?.name === "DENIED_PATHS")).toHaveLength(26);
    expect(members.filter((d) => d.collection?.name === "DENIED_PATHS").every((d) => d.probe === "exact")).toBe(true);
    expect(members.filter((d) => d.collection?.name === "DENIED_PREFIXES").map((d) => [d.values[0], d.probe])).toEqual([
      ["/two-factor/", "prefix"],
      ["/passkey/", "prefix"],
    ]);
    expect(members[0]?.collection?.file).toBe("src/deny.ts");
  });

  test("Set, Map keys, object keys through `in`, and spreads attributed to the constant they are written in", async () => {
    const source = `
const BASE = ["a1", "a2"] as const;
const ALL = [...BASE, "a3"];
const SET = new Set(["s1", "s2"]);
const MAP = new Map([["m1", 1], ["m2", 2]]);
const OBJ = { o1: true, "o-2": true };

/**
 * Membership.
 */
export function member(v: string): boolean {
  return ALL.indexOf(v) >= 0 || SET.has(v) || MAP.has(v) || v in OBJ || Object.hasOwn(OBJ, v);
}
`;
    const report = await reportOf(project({ "src/m.ts": source }));
    const members = (report.units.find((u) => u.id === "member")?.decisions ?? []).filter((d) => d.kind === "member");
    const summary = members.map((d) => `${d.collection?.name}:${d.values[0]}:${d.names.join(",")}`);
    expect(summary).toEqual(
      expect.arrayContaining([
        "BASE:a1:ALL,BASE",
        "BASE:a2:ALL,BASE",
        "ALL:a3:ALL",
        "SET:s1:SET",
        "SET:s2:SET",
        "MAP:m1:MAP",
        "MAP:m2:MAP",
        "OBJ:o1:OBJ",
        "OBJ:o-2:OBJ",
      ]),
    );
    expect(summary).toHaveLength(9);
  });

  test("a callback that is not a comparison with the element, or a local array, is not membership", async () => {
    const source = `
const WEIGHTS = [3, 5];

/**
 * Weighted.
 */
export function weighted(v: number): boolean {
  const local = ["x", "y"];
  return WEIGHTS.some((w) => w * 2 > v) || local.includes(String(v));
}
`;
    const report = await reportOf(project({ "src/w.ts": source }));
    const members = (report.units.find((u) => u.id === "weighted")?.decisions ?? []).filter((d) => d.kind === "member");
    expect(members).toEqual([]);
  });

  test("decisions.collectionLimit cuts a collection and says so once", async () => {
    const report = await reportOf(project({ "src/deny.ts": DENY }), { decisions: { collectionLimit: 3 } });
    const members = (report.units.find((u) => u.id === "isDenied")?.decisions ?? []).filter(
      (d) => d.collection?.name === "DENIED_PATHS",
    );
    expect(members).toHaveLength(3);
    const truncated = report.findings.filter((f) => f.rule === "decision-collection-truncated");
    expect(truncated).toHaveLength(1);
    expect(truncated[0]?.message).toContain("DENIED_PATHS holds 26 elements");
    expect(truncated[0]?.severity).toBe("info");
  });
});

describe("test-tautology", () => {
  test("B: a test of the unit that iterates the collection it checks membership in is reported", async () => {
    const testFile = `
import { expect, it } from "bun:test";
import { DENIED_PATHS, isDenied } from "../src/deny";

it.each(DENIED_PATHS)("isDenied denies %s", (path) => {
  expect(isDenied(path)).toBe(true);
});
`;
    const report = await reportOf(project({ "src/deny.ts": DENY, "tests/deny.test.ts": testFile }));
    const tautology = report.findings.filter((f) => f.rule === "test-tautology");
    expect(tautology).toHaveLength(1);
    expect(tautology[0]?.message).toContain("isDenied denies %s takes its cases from DENIED_PATHS itself");
    expect(tautology[0]?.file).toBe("tests/deny.test.ts");
    expect(tautology[0]?.unit).toBe("isDenied");
  });

  test("a for…of over the collection, or expectations derived with new Set, count in a linked test", async () => {
    const loop = `
import { expect, test } from "bun:test";
import { DENIED_PATHS, isDenied } from "../src/deny";

test("isDenied denies every listed path", () => {
  for (const path of DENIED_PATHS) expect(isDenied(path)).toBe(true);
});
`;
    const derived = `
import { expect, test } from "bun:test";
import { DENIED_PATHS, isDenied } from "../src/deny";

test("isDenied matches the list", () => {
  const listed = new Set<string>(DENIED_PATHS);
  for (const path of ["/a", "/b"]) expect(isDenied(path)).toBe(listed.has(path));
});
`;
    for (const testFile of [loop, derived]) {
      const report = await reportOf(project({ "src/deny.ts": DENY, "tests/deny.test.ts": testFile }));
      expect(report.findings.filter((f) => f.rule === "test-tautology")).toHaveLength(1);
    }
  });

  test("a test calling another unit may walk the list to check the list itself", async () => {
    const source = `${DENY}
/**
 * Every entry of \`DENIED_PATHS\` is an absolute path.
 */
export function isAbsolute(path: string): boolean {
  return path.startsWith("/");
}
`;
    const testFile = `
import { expect, test } from "bun:test";
import { DENIED_PATHS, isAbsolute } from "../src/deny";

test("every denied path is absolute", () => {
  for (const path of DENIED_PATHS) expect(isAbsolute(path)).toBe(true);
});
`;
    const report = await reportOf(project({ "src/deny.ts": source, "tests/deny.test.ts": testFile }));
    expect(report.findings.filter((f) => f.rule === "test-tautology")).toEqual([]);
  });
});

describe("test iterates", () => {
  function testsOf(files: Record<string, string>) {
    const dir = project(files);
    const config = defineConfig({ root: dir });
    return extractTests(
      { ...config, root: dir },
      Object.keys(files)
        .filter((f) => f.endsWith(".test.ts"))
        .map((f) => join(dir, f)),
    ).cases;
  }

  test("iterates records imported constants with the module they resolve to", () => {
    const [eachTest, loopTest, keysTest] = testsOf({
      "src/lists.ts": `export const LIST = ["a"]; export const MAP = { a: 1 };`,
      "tests/i.test.ts": `
import { test } from "vitest";
import { LIST, MAP as RENAMED } from "../src/lists";
import { ALIASED } from "@app/lists";

test.each(LIST)("each %s", () => {});
test("loop", () => { for (const x of ALIASED) void x; LIST.forEach(() => {}); });
test("keys", () => { for (const k of Object.keys(RENAMED)) void k; });
`,
    });
    expect(eachTest?.iterates).toEqual([{ name: "LIST", from: "src/lists.ts" }]);
    expect(loopTest?.iterates).toEqual([
      { name: "ALIASED", from: "@app/lists" },
      { name: "LIST", from: "src/lists.ts" },
    ]);
    expect(keysTest?.iterates).toEqual([{ name: "MAP", from: "src/lists.ts" }]);
  });
});
