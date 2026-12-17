import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { analyze } from "../../src/analyze.ts";
import { type ConfigInput, defineConfig } from "../../src/config/schema.ts";
import type { Report } from "../../src/ir/schema.ts";
import { workDir } from "../helpers/paths.ts";

const SIDE_EFFECT_RULES = new Set(["side-effect-undeclared", "side-effect-extra", "side-effect-partial"]);

const PORTS = `export class NotifyError extends Error {}
export class EmptyError extends Error {}
/** @port */
export interface Orders {
  /**
   * Stores an order.
   * @command
   */
  save(id: string): void;
  /**
   * Finds an order.
   * @query
   */
  find(id: string): string | undefined;
}
/** @port */
export interface Notifier {
  /**
   * Queues a message.
   * @command
   * @throws {@link NotifyError} when the queue is full
   */
  send(text: string): void;
}
/** @port */
export interface Tx {
  /**
   * Runs work as one transaction.
   * @command
   */
  run(work: () => void): void;
}
`;

async function reportOf(files: Record<string, string>, overrides: ConfigInput = {}): Promise<Report> {
  const dir = workDir("side-effects");
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler", target: "ES2022", types: [] },
      include: ["src/**/*.ts"],
    }),
  );
  for (const [path, content] of Object.entries({ "src/ports.ts": PORTS, ...files })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const config = defineConfig({
    root: dir,
    surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported" },
    tests: { include: ["tests/**/*.test.ts"] },
    pure: {},
    ...overrides,
  });
  return (await analyze({ ...config, root: dir }, { provenance: false, baseline: null })).report;
}

/** `[rule, unit, first quoted value]` of every side effect finding outside ports.ts. */
async function sideEffects(files: Record<string, string>, overrides: ConfigInput = {}): Promise<string[][]> {
  const report = await reportOf(files, overrides);
  return report.findings
    .filter((f) => SIDE_EFFECT_RULES.has(f.rule) && f.file !== "src/ports.ts")
    .map((f) => [f.rule, f.unit ?? "", /"([^"]*)"/.exec(f.message)?.[1] ?? ""])
    .sort((a, b) => a.join(" ").localeCompare(b.join(" "), "en"));
}

describe("side-effect-undeclared and side-effect-extra", () => {
  test("direct and indirect commands, queries, fields and declared code spans", async () => {
    const found = await sideEffects({
      "src/use.ts": `import type { Notifier, Orders } from "./ports";
/**
 * Saves.
 * @sideEffect stores the order in \`orders\`
 */
export function declared(orders: Orders, id: string): void {
  orders.save(id);
}
export function undeclared(orders: Orders, id: string): void {
  orders.save(id);
}
/**
 * Reads.
 * @sideEffect nothing really, but names \`orders\`
 */
export function extra(orders: Orders, id: string): string | undefined {
  return orders.find(id);
}
function store(target: Orders, id: string): void {
  target.save(id);
}
export function indirect(repo: Orders, id: string): void {
  store(repo, id);
}
export function nested(deps: { orders: Orders }, ids: string[]): void {
  ids.forEach((id) => deps.orders.save(id));
}
export class Service {
  constructor(private readonly notifier: Notifier) {}
  /**
   * Notifies.
   * @sideEffect queues in \`notifier\`
   */
  notify(text: string): void {
    this.notifier.send(text);
  }
  shout(text: string): void {
    this.notify(text);
  }
}
`,
    });
    expect(found).toEqual([
      ["side-effect-extra", "extra", "orders"],
      ["side-effect-undeclared", "indirect", "repo"],
      ["side-effect-undeclared", "nested", "deps.orders"],
      ["side-effect-undeclared", "Service#shout", "notifier"],
      ["side-effect-undeclared", "undeclared", "orders"],
    ]);
  });
});

describe("side-effect-partial", () => {
  const DOC = (ports: string): string => `/**
 * Works.
 * @sideEffect changes ${ports}
 */`;

  test("a throw after a command is reported; before it, in a transaction or caught, it is not", async () => {
    const found = await sideEffects(
      {
        "src/flow.ts": `import { EmptyError, type Notifier, type Orders, type Tx } from "./ports";
${DOC("`orders` and `notifier`")}
export function saveThenNotify(orders: Orders, notifier: Notifier, id: string): void {
  orders.save(id);
  notifier.send(id);
}
${DOC("`orders` and `notifier`")}
export function notifyThenSave(orders: Orders, notifier: Notifier, id: string): void {
  notifier.send(id);
  orders.save(id);
}
${DOC("`orders`")}
export function checkFirst(orders: Orders, id: string): void {
  if (id === "") throw new EmptyError("empty");
  orders.save(id);
}
${DOC("`orders`")}
export function checkAfter(orders: Orders, id: string): void {
  orders.save(id);
  if (id === "") throw new EmptyError("empty");
}
${DOC("`orders`")}
export function onOtherBranch(orders: Orders, id: string): void {
  if (id === "") {
    throw new EmptyError("empty");
  } else {
    orders.save(id);
  }
}
${DOC("`tx`, `orders` and `notifier`")}
export function inTransaction(tx: Tx, orders: Orders, notifier: Notifier, id: string): void {
  tx.run(() => {
    orders.save(id);
    notifier.send(id);
  });
}
${DOC("`orders` and `notifier`")}
export function caught(orders: Orders, notifier: Notifier, id: string): void {
  orders.save(id);
  try {
    notifier.send(id);
  } catch {
    return;
  }
}
${DOC("`orders`")}
export function inFinally(orders: Orders, id: string): void {
  try {
    orders.save(id);
  } finally {
    JSON.parse(id);
  }
}
${DOC("`orders`")}
export function inLoop(orders: Orders, ids: string[]): void {
  for (const id of ids) {
    if (id === "") throw new EmptyError("empty");
    orders.save(id);
  }
}
`,
      },
      { sideEffects: { transactions: ["Tx.run"] } },
    );
    expect(found.filter((f) => f[0] === "side-effect-partial")).toEqual([
      ["side-effect-partial", "checkAfter", "throw new EmptyError("],
      ["side-effect-partial", "inFinally", "JSON.parse(id)"],
      ["side-effect-partial", "inLoop", "throw new EmptyError("],
      ["side-effect-partial", "saveThenNotify", "notifier.send(id)"],
    ]);
    expect(found.filter((f) => f[0] !== "side-effect-partial")).toEqual([]);
  });

  test("without the transaction listed, the transaction callback counts like any code", async () => {
    const found = await sideEffects({
      "src/flow.ts": `import type { Notifier, Orders, Tx } from "./ports";
${DOC("`tx`, `orders` and `notifier`")}
export function inTransaction(tx: Tx, orders: Orders, notifier: Notifier, id: string): void {
  tx.run(() => {
    orders.save(id);
    notifier.send(id);
  });
}
`,
    });
    expect(found).toEqual([["side-effect-partial", "inTransaction", "notifier.send(id)"]]);
  });
});

test("the side effect rules run without pure in the config", async () => {
  const dir = workDir("side-effects-off");
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { strict: true }, include: ["src/**/*.ts"] }),
  );
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src/ports.ts"), PORTS);
  writeFileSync(
    join(dir, "src/use.ts"),
    'import type { Orders } from "./ports";\nexport function f(o: Orders): void {\n  o.save("x");\n}\n',
  );
  const config = defineConfig({ root: dir, surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported" } });
  const report = (await analyze({ ...config, root: dir }, { provenance: false, baseline: null })).report;
  expect(report.findings.filter((f) => SIDE_EFFECT_RULES.has(f.rule)).map((f) => [f.rule, f.unit])).toEqual([
    ["side-effect-undeclared", "f"],
  ]);
});
