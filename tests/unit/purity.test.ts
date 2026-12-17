import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { analyze } from "../../src/analyze.ts";
import { type ConfigInput, defineConfig } from "../../src/config/schema.ts";
import type { Report } from "../../src/ir/schema.ts";
import { workDir } from "../helpers/paths.ts";

const PURITY_RULES = new Set([
  "pure-clock",
  "pure-locale",
  "pure-random",
  "pure-env",
  "pure-io-global",
  "pure-timer",
  "pure-log",
  "pure-module-state",
  "pure-hidden-injection",
  "throw-non-error",
  "pure-param-mutation",
  "pure-instance-mutation",
  "pure-react-hook",
]);

function project(files: Record<string, string>): string {
  const dir = workDir("purity");
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler", target: "ES2022", types: [] },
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
    files: { io: ["src/infra/**"] },
    pure: {},
    ...overrides,
  });
  return (await analyze({ ...config, root: dir }, { provenance: false, baseline: null })).report;
}

/** `[rule, quoted expression]` of every purity finding, in report order. */
async function purity(files: Record<string, string>, overrides: ConfigInput = {}): Promise<Array<[string, string]>> {
  const report = await reportOf(project(files), overrides);
  return report.findings
    .filter((f) => PURITY_RULES.has(f.rule))
    .map((f): [string, string] => [f.rule, /"(.*)" /.exec(f.message)?.[1] ?? f.message]);
}

describe("pure-clock", () => {
  test("reads of the current time are reported; conversions and injected clocks are not", async () => {
    const found = await purity({
      "src/time.ts": `export function now(): number {
  return Date.now();
}
export function today(): Date {
  return new Date();
}
export function stamp(): string {
  return Date();
}
export function elapsed(): number {
  return performance.now();
}
export function precise(): bigint {
  return process.hrtime.bigint();
}
export function fromMs(ms: number): Date {
  return new Date(ms);
}
export function viaPort(clock: { now(): number }): number {
  return clock.now();
}
export function shadowed(Date: { now(): number }): number {
  return Date.now();
}
`,
    });
    expect(found).toEqual([
      ["pure-clock", "Date.now"],
      ["pure-clock", "new Date()"],
      ["pure-clock", "Date()"],
      ["pure-clock", "performance.now"],
      ["pure-clock", "process.hrtime"],
    ]);
  });
});

describe("pure-locale", () => {
  test("local-time methods, implicit locales and offset-less date strings are reported", async () => {
    const found = await purity({
      "src/format.ts": `export function hour(d: Date): number {
  return d.getHours();
}
export function utcHour(d: Date): number {
  return d.getUTCHours();
}
export function day(d: Date): string {
  return d.toLocaleDateString();
}
export function dayIn(d: Date): string {
  return d.toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" });
}
export function amount(n: number): string {
  return n.toLocaleString();
}
export function amountIn(n: number): string {
  return n.toLocaleString("en-US");
}
export function order(a: string, b: string): number {
  return a.localeCompare(b);
}
export function orderIn(a: string, b: string): number {
  return a.localeCompare(b, "en");
}
export const dateFormat = new Intl.DateTimeFormat("en");
export const numberFormat = new Intl.NumberFormat("en");
export const local = new Date("2024-01-01T10:00");
export const dateOnly = new Date("2024-01-01");
export const utc = new Date("2024-01-01T10:00Z");
export const parts = new Date(2024, 0, 1);
`,
    });
    expect(found).toEqual([
      ["pure-locale", "d.getHours()"],
      ["pure-locale", "d.toLocaleDateString()"],
      ["pure-locale", "n.toLocaleString()"],
      ["pure-locale", "a.localeCompare(b)"],
      ["pure-locale", 'new Intl.DateTimeFormat("en")'],
      ["pure-locale", 'new Date("2024-01-01T10:00")'],
      ["pure-locale", "new Date(2024, 0, 1)"],
    ]);
  });

  test("a timeZone carried by a variable, a spread or a reduce seed counts; an optional one does not", async () => {
    const found = await purity({
      "src/zone.ts": `const UTC = { timeZone: "UTC", dateStyle: "medium" } as const;
const TYPED: Intl.DateTimeFormatOptions = { timeZone: "UTC" };
export function viaVariable(d: Date): string {
  return new Intl.DateTimeFormat("en-US", UTC).format(d);
}
export function viaTypedVariable(d: Date): string {
  return new Intl.DateTimeFormat("en-US", TYPED).format(d);
}
export function viaSpread(d: Date): string {
  return new Intl.DateTimeFormat("en-US", { ...UTC, hour: "2-digit" }).format(d);
}
export function viaSeed(d: Date, keys: readonly string[]): string {
  const options = keys.reduce((o, k) => ({ ...o, [k]: "numeric" }), { timeZone: "UTC" });
  return new Intl.DateTimeFormat("en-US", options).format(d);
}
export function viaRequiredType(d: Date, options: { timeZone: string }): string {
  return d.toLocaleDateString("en-US", options);
}
export function viaOptional(d: Date, options: { timeZone?: string }): string {
  return new Intl.DateTimeFormat("en-US", options).format(d);
}
export function viaMaybeUndefined(d: Date, options: { timeZone: string | undefined }): string {
  return new Intl.DateTimeFormat("en-US", options).format(d);
}
const NO_ZONE = { dateStyle: "medium" } as const;
export function withoutZone(d: Date): string {
  return new Intl.DateTimeFormat("en-US", NO_ZONE).format(d);
}
export function spreadWithoutZone(d: Date): string {
  return new Intl.DateTimeFormat("en-US", { ...NO_ZONE }).format(d);
}
`,
    });
    expect(found).toEqual([
      ["pure-locale", 'new Intl.DateTimeFormat("en-US", options)'],
      ["pure-locale", 'new Intl.DateTimeFormat("en-US", options)'],
      ["pure-locale", 'new Intl.DateTimeFormat("en-US", NO_ZONE)'],
      ["pure-locale", 'new Intl.DateTimeFormat("en-US", { ...NO_ZONE })'],
    ]);
  });
});

describe("pure-random, pure-env, pure-io-global, pure-timer, pure-log", () => {
  test("globals are reported unless a parameter or local shadows them", async () => {
    const found = await purity(
      {
        "src/effects.ts": `import { createHash, randomUUID } from "node:crypto";
import { nanoid } from "nanoid";
import { log } from "./logger";
export function roll(): number {
  return Math.random();
}
export function id(): string {
  return crypto.randomUUID() + randomUUID() + nanoid() + createHash("sha256");
}
export function port(): string | undefined {
  return process.env.PORT ?? import.meta.env.PORT ?? process.cwd();
}
export async function load(url: string): Promise<unknown> {
  return [await fetch(url), await globalThis.fetch(url), localStorage.getItem("k")];
}
export async function loadWith(fetch: (u: string) => Promise<unknown>, url: string): Promise<unknown> {
  return fetch(url);
}
export function later(f: () => void): void {
  setTimeout(f, 1);
}
export function say(text: string): void {
  console.log(text);
  log(text);
}
`,
        "src/logger.ts": "export function log(_text: string): void {}\n",
      },
      { pure: { allow: { "node:crypto": {}, nanoid: {} }, random: ["nanoid"], log: ["./logger"] } },
    );
    expect(found).toEqual([
      ["pure-random", "randomUUID"],
      ["pure-random", "nanoid"],
      ["pure-log", "./logger"],
      ["pure-random", "Math.random"],
      ["pure-random", "crypto.randomUUID"],
      ["pure-env", "process.env"],
      ["pure-env", "import.meta.env"],
      ["pure-env", "process.cwd"],
      ["pure-io-global", "fetch"],
      ["pure-io-global", "globalThis.fetch"],
      ["pure-io-global", "localStorage.getItem"],
      ["pure-timer", "setTimeout"],
      ["pure-log", "console.log"],
    ]);
  });

  test("the operand of typeof is not a use of the global; a use inside the guard still is", async () => {
    const found = await purity({
      "src/guard.ts": `export function pressed(): boolean {
  if (typeof window !== "undefined") {
    return window.localStorage.length > 0;
  }
  return typeof document === "undefined";
}
`,
    });
    expect(found).toEqual([["pure-io-global", "window.localStorage"]]);
  });

  test("io files are not checked", async () => {
    expect(await purity({ "src/infra/clock.ts": "export const now = (): number => Date.now();\n" })).toEqual([]);
  });
});

describe("pure-module-state", () => {
  test("reassignable bindings, code that runs on import and changes to module-level values", async () => {
    const found = await purity({
      "src/state.ts": `"use strict";
let count = 0;
const cache = new Map<string, number>();
const LIST: number[] = [];
const CONFIG = { debug: false };
function register(): void {}
register();
export function bump(): number {
  count++;
  cache.set("k", count);
  LIST.push(count);
  Object.assign(CONFIG, { debug: true });
  return count;
}
export function local(): number {
  const own = new Map<string, number>();
  own.set("k", 1);
  const list: number[] = [];
  list.push(1);
  return own.size + list.length;
}
`,
    });
    expect(found).toEqual([
      ["pure-module-state", "count"],
      ["pure-module-state", "register();"],
      ["pure-module-state", "count++"],
      ["pure-module-state", 'cache.set("k", count)'],
      ["pure-module-state", "LIST.push(count)"],
      ["pure-module-state", "Object.assign(CONFIG, { debug: true })"],
    ]);
  });
});

describe("pure-module-state, reported once", () => {
  test("assigning a property of a module-level value at the top level is one finding", async () => {
    const found = await purity({
      "src/component.ts": `function Button(): void {}
Button.displayName = "Button";
export { Button };
`,
    });
    expect(found).toEqual([["pure-module-state", 'Button.displayName = "Button";']]);
  });

  test("changes inside a function a top-level statement registers are still reported", async () => {
    const found = await purity({
      "src/keys.ts": `const pressed: Set<string> = new Set();
(() => {
  addEventListener("blur", () => {
    pressed.clear();
  });
})();
export function isPressed(key: string): boolean {
  return pressed.has(key);
}
`,
    });
    expect(found).toEqual([
      ["pure-module-state", "(() => { …"],
      ["pure-module-state", "pressed.clear()"],
    ]);
  });
});

describe("pure-hidden-injection", () => {
  test("a default port implementation and a configured locator are reported", async () => {
    const found = await purity(
      {
        "src/order.ts": `/** @port */
export interface Clock {
  now(): number;
}
class SystemClock implements Clock {
  now(): number {
    return 0;
  }
}
declare const Container: { getInstance(): Clock };
export function place(clock: Clock = new SystemClock()): number {
  return clock.now();
}
export function located(): number {
  return Container.getInstance().now();
}
export function passed(clock: Clock): number {
  return clock.now();
}
`,
      },
      { pure: { locators: ["getInstance"] } },
    );
    expect(found).toEqual([
      ["pure-hidden-injection", "clock: Clock = new SystemClock()"],
      ["pure-hidden-injection", "Container.getInstance"],
    ]);
  });
});

describe("throw-non-error", () => {
  test("throwing a primitive or a plain object is reported; Error subclasses and rethrows are not", async () => {
    const found = await purity({
      "src/fail.ts": `export class EmptyError extends Error {}
export function a(): never {
  throw "empty";
}
export function b(): never {
  throw { code: 1 };
}
export function c(): never {
  throw new EmptyError("empty");
}
export function d(f: () => void): void {
  try {
    f();
  } catch (e) {
    throw e;
  }
}
`,
    });
    expect(found).toEqual([
      ["throw-non-error", '"empty"'],
      ["throw-non-error", "{ code: 1 }"],
    ]);
  });
});

describe("pure-param-mutation and pure-instance-mutation", () => {
  test("changes to arguments and to this outside the constructor are reported; copies and rebinding are not", async () => {
    const found = await purity({
      "src/mutate.ts": `export interface Cart {
  items: number[];
  total: number;
}
export function add(cart: Cart, item: number): void {
  cart.items.push(item);
  cart.total += item;
}
export function rename({ meta }: { meta: { name: string } }): void {
  meta.name = "x";
}
export function merge(target: Record<string, number>, source: Record<string, number>): void {
  Object.assign(target, source);
}
export function append(list: number[], item: number): void {
  list.push(item);
}
export function added(cart: Cart, item: number): Cart {
  const items = [...cart.items];
  items.push(item);
  return { items, total: cart.total + item };
}
export function clamp(n: number): number {
  n = Math.max(0, n);
  return n;
}
export class Counter {
  count = 0;
  constructor(start: number) {
    this.count = start;
  }
  increment(): void {
    this.count++;
  }
  incremented(): Counter {
    return new Counter(this.count + 1);
  }
}
`,
    });
    expect(found).toEqual([
      ["pure-param-mutation", "cart.items.push(item)"],
      ["pure-param-mutation", "cart.total += item"],
      ["pure-param-mutation", 'meta.name = "x"'],
      ["pure-param-mutation", "Object.assign(target, source)"],
      ["pure-param-mutation", "list.push(item)"],
      ["pure-instance-mutation", "this.count++"],
    ]);
  });
});

describe("pure-param-mutation line", () => {
  test("a mutation in a wrapped arrow body is reported on the line where it is written", async () => {
    const report = await reportOf(
      project({
        "src/memo.ts": `import type { Atom } from "./atom";
export type { Atom };

const getCached = <T>(c: () => T, m: WeakMap<object, unknown>, k: object): T =>
  (m.has(k) ? m : m.set(k, c())).get(k) as T;
export { getCached };
`,
        "src/atom.ts": "export type Atom = object;\n",
      }),
    );
    expect(report.findings.filter((f) => f.rule === "pure-param-mutation").map((f) => [f.file, f.line])).toEqual([
      ["src/memo.ts", 5],
    ]);
  });
});

describe("call-unresolved", () => {
  test("a call through any is reported; typed calls, parameters of function type and super() are not", async () => {
    const report = await reportOf(
      project({
        "src/calls.ts": `declare const loose: any;
class Base {}
export class Child extends Base {
  constructor() {
    super();
  }
}
export function run(f: (n: number) => number, n: number): unknown {
  return [loose.compute(n), f(n), Math.max(n, 1), new loose.Thing()];
}
`,
      }),
    );
    expect(
      report.findings.filter((f) => f.rule === "call-unresolved").map((f) => /"(.*)" /.exec(f.message)?.[1]),
    ).toEqual(["loose.compute", "loose.Thing"]);
  });

  test("new of a class resolves whether its constructor is written, implicit or inherited; new on any does not", async () => {
    const report = await reportOf(
      project({
        "src/shapes.ts": `export class Imported {
  value(): number {
    return 3;
  }
}
`,
        "src/calls.ts": `import { Imported } from "./shapes.ts";
declare const Loose: any;
class Plain {
  value(): number {
    return 1;
  }
}
class Explicit {
  constructor() {}
  value(): number {
    return 2;
  }
}
class Base {
  constructor(readonly n: number) {}
}
class Derived extends Base {}
class Deeper extends Plain {}
const Anonymous = class {};
export function run(n: number): unknown {
  return [
    new Plain().value(),
    new Explicit().value(),
    new Derived(n),
    new Deeper(),
    new Anonymous(),
    new Imported().value(),
    new Loose(),
  ];
}
`,
      }),
    );
    expect(
      report.findings.filter((f) => f.rule === "call-unresolved").map((f) => /"(.*)" /.exec(f.message)?.[1]),
    ).toEqual(["Loose"]);
  });
});

/** Declaration files standing in for React, Preact and a data library built on hooks. */
const HOOK_PACKAGES: Record<string, string> = {
  "node_modules/react/package.json": JSON.stringify({ name: "react", types: "index.d.ts" }),
  "node_modules/react/index.d.ts": `export function useState<S>(initial: S): [S, (next: S) => void];
export function useEffect(effect: () => void, deps?: readonly unknown[]): void;
export function useRef<T>(initial: T): { current: T };
export function useMemo<T>(factory: () => T, deps: readonly unknown[]): T;
export function useCallback<T>(callback: T, deps: readonly unknown[]): T;
export function use<T>(value: Promise<T>): T;
export function memo<T>(component: T): T;
export function createContext<T>(value: T): { value: T };
`,
  "node_modules/preact/package.json": JSON.stringify({ name: "preact" }),
  "node_modules/preact/hooks/index.d.ts": "export function useState<S>(initial: S): [S, (next: S) => void];\n",
  "node_modules/querylib/package.json": JSON.stringify({ name: "querylib", types: "index.d.ts" }),
  "node_modules/querylib/index.d.ts": "export function useQuery(key: string): string;\n",
};

const HOOK_ALLOW: ConfigInput = { pure: { allow: { react: {}, preact: {}, querylib: {} } } };

describe("pure-react-hook", () => {
  test("calls that resolve to React and Preact hooks are reported, useMemo and useCallback included", async () => {
    const found = await purity(
      {
        ...HOOK_PACKAGES,
        "src/counter.ts": `import * as React from "react";
import { use, useCallback, useEffect, useMemo, useState } from "react";
import { useState as usePreactState } from "preact/hooks";
export function counter(): number {
  const [n] = useState(0);
  useEffect(() => undefined, []);
  return n;
}
export function memoized(xs: readonly number[]): number {
  const total = useMemo(() => xs.length, [xs]);
  const f = useCallback(() => total, [total]);
  return f();
}
export function ref(): number {
  return React.useRef(1).current;
}
export function read(p: Promise<number>): number {
  return use(p);
}
export function preact(): number {
  return usePreactState(0)[0];
}
`,
      },
      HOOK_ALLOW,
    );
    expect(found).toEqual([
      ["pure-react-hook", "useState"],
      ["pure-react-hook", "useEffect"],
      ["pure-react-hook", "useMemo"],
      ["pure-react-hook", "useCallback"],
      ["pure-react-hook", "React.useRef"],
      ["pure-react-hook", "use"],
      ["pure-react-hook", "usePreactState"],
    ]);
  });

  test("custom hooks are reported where they are called, across pure files", async () => {
    const found = await purity(
      {
        ...HOOK_PACKAGES,
        "src/use-counter.ts": `import { useState } from "react";
export const useCounter = (start: number): number => useState(start)[0];
export function useDouble(start: number): number {
  return useCounter(start) * 2;
}
`,
        "src/view.ts": `import { useDouble } from "./use-counter.ts";
export function view(): string {
  return String(useDouble(1));
}
`,
      },
      HOOK_ALLOW,
    );
    expect(found).toEqual([
      ["pure-react-hook", "useState"],
      ["pure-react-hook", "useCounter"],
      ["pure-react-hook", "useDouble"],
    ]);
  });

  test("custom hooks are followed into project files outside the surface, overloads included, but not into io files", async () => {
    const dir = project({
      ...HOOK_PACKAGES,
      "src/hooks/use-flag.ts": `import { useState } from "react";
export function useFlag(): boolean;
export function useFlag(start: boolean): boolean;
export function useFlag(start = false): boolean {
  return useState(start)[0];
}
`,
      "src/hooks/index.ts": `import { useFlag } from "./use-flag.ts";
export { useFlag };
export function useNot(): boolean {
  return !useFlag();
}
`,
      "src/infra/use-online.ts": `import { useState } from "react";
export function useOnline(): boolean {
  return useState(true)[0];
}
`,
      "src/view.ts": `import { useFlag, useNot } from "./hooks/index.ts";
export function view(): string {
  return String(useFlag());
}
export function negated(): string {
  return String(useNot());
}
`,
      "src/status.ts": `import { useOnline } from "./infra/use-online.ts";
export function status(): string {
  return String(useOnline());
}
`,
    });
    const report = await reportOf(dir, {
      ...HOOK_ALLOW,
      surface: { include: ["src/view.ts", "src/status.ts"], exclude: [], mode: "exported" },
    });
    expect(
      report.findings
        .filter((f) => f.rule === "pure-react-hook" || f.rule === "pure-imports-io")
        .map((f) => [f.rule, f.file, f.line]),
    ).toEqual([
      ["pure-imports-io", "src/status.ts", 1],
      ["pure-react-hook", "src/view.ts", 3],
      ["pure-react-hook", "src/view.ts", 6],
    ]);
  });

  test("a use* name alone, other React exports, hooks of other packages and io files are not reported", async () => {
    const found = await purity(
      {
        ...HOOK_PACKAGES,
        "src/plain.ts": `import { createContext, memo } from "react";
import { useQuery } from "querylib";
export const Theme = createContext("light");
export const Same = memo((x: number): number => x);
export function useTotal(xs: readonly number[]): number {
  return xs.reduce((a, b) => a + b, 0);
}
export function useTwice(xs: readonly number[]): number {
  return useTotal(xs) * 2;
}
export function user(): string {
  return useQuery("user");
}
`,
        "src/infra/hooks.ts": `import { useState } from "react";
export function useFlag(): boolean {
  return useState(false)[0];
}
`,
      },
      HOOK_ALLOW,
    );
    expect(found).toEqual([]);
  });
});

describe("findings", () => {
  test("a tag matches a call quoted with or without (), and an unrelated quote stays unused", async () => {
    const dir = project({
      "src/time.ts": `/**
 * @acceptFinding pure-clock "Date.now()" the audit log records wall time by design
 */
export function withParens(): number {
  return Date.now();
}
/**
 * @acceptFinding pure-clock "Date.now" the audit log records wall time by design
 */
export function withoutParens(): number {
  return Date.now();
}
/**
 * @acceptFinding pure-clock "new Date" the audit log records wall time by design
 */
export function constructed(): Date {
  return new Date();
}
/**
 * @acceptFinding pure-clock "performance.now()" the audit log records wall time by design
 */
export function unrelated(): number {
  return Date.now();
}
`,
    });
    const report = await reportOf(dir);
    const clock = report.findings
      .filter((f) => f.rule === "pure-clock")
      .map((f) => [f.unit ?? "", f.severity, f.accepted ?? false] as const)
      .sort((a, b) => a[0].localeCompare(b[0]));
    expect(clock).toEqual([
      ["constructed", "info", true],
      ["unrelated", "fail", false],
      ["withoutParens", "info", true],
      ["withParens", "info", true],
    ]);
    expect(report.findings.filter((f) => f.rule === "accept-tag-unused").map((f) => f.unit)).toEqual(["unrelated"]);
  });

  test("carry the unit and can be accepted by a tag, with or without pure in the config", async () => {
    const dir = project({
      "src/time.ts": `/**
 * @acceptFinding pure-clock "Date.now" the audit log records wall time by design
 */
export function now(): number {
  return Date.now();
}
export function later(): number {
  return Date.now() + 1;
}
`,
    });
    const report = await reportOf(dir);
    const clock = report.findings.filter((f) => f.rule === "pure-clock");
    expect(clock.map((f) => [f.unit, f.severity, f.accepted ?? false])).toEqual([
      ["later", "fail", false],
      ["now", "info", true],
    ]);
    const config = defineConfig({ root: dir, surface: { include: ["src/**/*.ts"], exclude: [], mode: "exported" } });
    const without = (await analyze({ ...config, root: dir }, { provenance: false, baseline: null })).report;
    expect(without.findings.filter((f) => f.rule === "pure-clock").map((f) => [f.unit, f.severity])).toEqual([
      ["later", "fail"],
      ["now", "info"],
    ]);
  });
});
