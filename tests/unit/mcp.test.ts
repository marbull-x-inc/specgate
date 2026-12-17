import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { initRepo, MCP_SERVER_ENTRY, SKILL_SOURCE, SKILL_TARGET } from "../../src/commands/init.ts";
import { defineConfig, RULE_IDS } from "../../src/config/schema.ts";
import type { Finding, Report, Unit } from "../../src/ir/schema.ts";
import {
  answerLine,
  createMcpHandler,
  ERROR_CODES,
  type JsonRpcResponse,
  type McpServerInfo,
  PROTOCOL_VERSIONS,
} from "../../src/mcp/protocol.ts";
import { serveStdio } from "../../src/mcp/server.ts";
import { type Loader, specgateTools } from "../../src/mcp/tools.ts";
import { describeRules, RULE_DESCRIPTIONS } from "../../src/rules/catalog.ts";
import { PACKAGE_ROOT, workDir } from "../helpers/paths.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resultOf(response: JsonRpcResponse | undefined): Record<string, unknown> {
  if (!response || !("result" in response)) throw new Error(`expected a result, got ${JSON.stringify(response)}`);
  return response.result;
}

function errorOf(response: JsonRpcResponse | undefined): { code: number; message: string; data?: unknown } {
  if (!response || !("error" in response)) throw new Error(`expected an error, got ${JSON.stringify(response)}`);
  return response.error;
}

/** The text and isError flag of a tools/call result. */
function toolOutput(response: JsonRpcResponse | undefined): { text: string; isError: unknown } {
  const result = resultOf(response);
  const content = result["content"];
  if (!Array.isArray(content) || !isRecord(content[0]) || typeof content[0]["text"] !== "string")
    throw new Error("no text content");
  return { text: content[0]["text"], isError: result["isError"] };
}

const echo: McpServerInfo = {
  name: "test-server",
  version: "1.2.3",
  instructions: "use echo",
  tools: [
    {
      name: "echo",
      description: "returns its argument",
      inputSchema: { type: "object", properties: { say: { type: "string" } } },
      run: async (args) => ({ text: String(args["say"]) }),
    },
    {
      name: "boom",
      description: "throws",
      inputSchema: { type: "object" },
      run: async () => {
        throw new Error("exploded");
      },
    },
  ],
};

const call = (id: number, method: string, params?: Record<string, unknown>) => ({
  jsonrpc: "2.0",
  id,
  method,
  ...(params ? { params } : {}),
});

describe("MCP protocol", () => {
  const handle = createMcpHandler(echo);

  test("initialize echoes a known version, falls back to 2025-11-25 otherwise, and sends instructions", async () => {
    const known = resultOf(await handle(call(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {} })));
    expect(known["protocolVersion"]).toBe("2025-06-18");
    expect(known["serverInfo"]).toEqual({ name: "test-server", version: "1.2.3" });
    expect(known["capabilities"]).toEqual({ tools: { listChanged: false } });
    expect(known["instructions"]).toBe("use echo");
    const unknown = resultOf(await handle(call(2, "initialize", { protocolVersion: "2099-01-01" })));
    expect(unknown["protocolVersion"]).toBe("2025-11-25");
  });

  test("a notification gets no response", async () => {
    expect(await handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined();
  });

  test("ping, tools/list and server/discover answer without a handshake", async () => {
    expect(resultOf(await handle(call(1, "ping")))["resultType"]).toBe("complete");
    const list = resultOf(await handle(call(2, "tools/list")));
    expect(list["tools"]).toEqual([
      { name: "echo", description: "returns its argument", inputSchema: echo.tools[0]?.inputSchema },
      { name: "boom", description: "throws", inputSchema: { type: "object" } },
    ]);
    const discover = resultOf(await handle(call(3, "server/discover")));
    expect(discover["supportedVersions"]).toEqual([...PROTOCOL_VERSIONS]);
    expect(discover["_meta"]).toEqual({
      "io.modelcontextprotocol/serverInfo": { name: "test-server", version: "1.2.3" },
    });
    expect(discover["ttlMs"]).toBe(0);
  });

  test("tools/call returns the tool's text; a throwing tool becomes isError, not a JSON-RPC error", async () => {
    const ok = toolOutput(await handle(call(1, "tools/call", { name: "echo", arguments: { say: "hi" } })));
    expect(ok).toEqual({ text: "hi", isError: false });
    const thrown = toolOutput(await handle(call(2, "tools/call", { name: "boom" })));
    expect(thrown).toEqual({ text: "exploded", isError: true });
  });

  test("unknown tool, missing name and unknown method are JSON-RPC errors with the request id", async () => {
    const unknownTool = await handle(call(7, "tools/call", { name: "nope" }));
    expect(unknownTool?.id).toBe(7);
    expect(errorOf(unknownTool).code).toBe(ERROR_CODES.invalidParams);
    expect(errorOf(await handle(call(8, "tools/call", {}))).code).toBe(ERROR_CODES.invalidParams);
    expect(errorOf(await handle(call(9, "resources/list"))).code).toBe(ERROR_CODES.methodNotFound);
  });

  test("a protocol version in _meta that the server does not know is error -32022 listing the supported ones", async () => {
    const response = await handle(
      call(1, "tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": "1900-01-01" } }),
    );
    expect(errorOf(response)).toEqual({
      code: -32022,
      message: "Unsupported protocol version",
      data: { supported: [...PROTOCOL_VERSIONS], requested: "1900-01-01" },
    });
    const known = await handle(
      call(2, "tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } }),
    );
    expect(resultOf(known)["tools"]).toBeDefined();
  });

  test("malformed messages: not JSON, not an object, wrong jsonrpc, bad id", async () => {
    expect(errorOf(await answerLine(handle, "{not json"))).toEqual({ code: ERROR_CODES.parse, message: "Parse error" });
    expect(await answerLine(handle, "   ")).toBeUndefined();
    expect(errorOf(await answerLine(handle, "[1,2]")).code).toBe(ERROR_CODES.invalidRequest);
    expect(errorOf(await handle({ jsonrpc: "1.0", id: 1, method: "ping" })).code).toBe(ERROR_CODES.invalidRequest);
    expect(errorOf(await handle({ jsonrpc: "2.0", id: { x: 1 }, method: "ping" })).code).toBe(
      ERROR_CODES.invalidRequest,
    );
  });

  test("serveStdio answers each line on its own line and nothing for notifications", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: string[] = [];
    output.on("data", (c: Buffer) => chunks.push(c.toString("utf8")));
    const done = serveStdio(echo, input, output);
    input.write(`${JSON.stringify(call(1, "initialize", { protocolVersion: "2025-11-25" }))}\n`);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    input.write(`${JSON.stringify(call(2, "tools/call", { name: "echo", arguments: { say: "x" } }))}\r\n`);
    input.end();
    await done;
    const lines = chunks
      .join("")
      .split("\n")
      .filter((l) => l !== "");
    expect(lines.length).toBe(2);
    const ids = lines.map((l) => {
      const parsed: unknown = JSON.parse(l);
      return isRecord(parsed) ? parsed["id"] : undefined;
    });
    expect(ids).toEqual([1, 2]);
  });
});

function unit(id: string, file: string, extra: Partial<Unit> = {}): Unit {
  return {
    id,
    kind: "function",
    operation: id,
    file,
    fileClass: "pure",
    line: 1,
    endLine: 5,
    referencedBy: [],
    summary: "Does it.",
    params: [
      { name: "a", type: "string", optional: false, doc: "the a" },
      { name: "b", type: "number", optional: true },
    ],
    returns: "Promise<void>",
    injectedPorts: [],
    portCalls: [],
    operationCalls: [],
    decisions: [],
    implHash: "h",
    hasDoc: true,
    ...extra,
  };
}

function finding(
  rule: string,
  severity: Finding["severity"],
  unitId: string,
  file: string,
  extra: Partial<Finding> = {},
) {
  return { rule, severity, message: `${rule} on ${unitId}`, unit: unitId, file, line: 1, ...extra };
}

const REPORT: Report = {
  version: "2",
  tool: { name: "specgate", version: "0" },
  generatedAt: "2026-01-01T00:00:00.000Z",
  root: "/repo",
  mode: "advisory",
  units: [
    unit("placeOrder", "src/app/place.ts", {
      returns: '"placed" | "backordered"',
      tests: ["tests/place.test.ts:3"],
      testOutcomes: { passed: 1, failed: 0, skipped: 0, missing: 0 },
      property: false,
      throws: ["OutOfStock"],
      sideEffects: ["orders"],
      declaredSideEffects: ["orders"],
    }),
    unit("cancelOrder", "src/app/cancel.ts", { summary: "" }),
    unit("Clock", "src/ports/clock.ts", { kind: "port" }),
  ],
  ports: [],
  tests: [],
  findings: [
    finding("doc-param", "fail", "placeOrder", "src/app/place.ts"),
    finding("tsdoc-syntax", "warn", "placeOrder", "src/app/place.ts"),
    finding("unit-no-test", "fail", "cancelOrder", "src/app/cancel.ts"),
    finding("test-tautology", "info", "cancelOrder", "src/app/cancel.ts", { accepted: true, acceptedReason: "ok" }),
  ],
  summary: { units: 3, unitsWithoutTest: 1, tests: 1, testsWithoutUnit: 0, findings: { fail: 2, warn: 1, info: 1 } },
  files: [
    { path: "src/app/place.ts", class: "pure" },
    { path: "src/app/cancel.ts", class: "pure" },
  ],
};

describe("specgate MCP tools", () => {
  const seen: Array<{ cwd: string; config: string | undefined }> = [];
  const loader: Loader = async (cwd, configPath) => {
    seen.push({ cwd, config: configPath });
    return { config: defineConfig({ root: cwd }), configPath: undefined, report: REPORT };
  };
  const tools = specgateTools("/base", loader);
  const run = async (name: string, args: Record<string, unknown>) => {
    const tool = tools.find((t) => t.name === name);
    if (!tool) throw new Error(`no tool ${name}`);
    const result = await tool.run(args);
    const parsed: unknown = result.isError ? undefined : JSON.parse(result.text);
    return { ...result, json: isRecord(parsed) ? parsed : {} };
  };
  const ruleIds = (value: unknown): unknown[] =>
    Array.isArray(value) ? value.map((f) => (isRecord(f) ? f["rule"] : undefined)) : [];

  test("the server offers check, unit, units and rules", () => {
    expect(tools.map((t) => t.name)).toEqual(["check", "unit", "units", "rules"]);
  });

  test("check leaves accepted findings out by default and filters by severity, rule, unit and file", async () => {
    const all = await run("check", {});
    expect(all.json["matching"]).toBe(3);
    expect(all.json["exitCode"]).toBe(0);
    expect((await run("check", { includeAccepted: true })).json["matching"]).toBe(4);
    expect(ruleIds((await run("check", { severity: "warn" })).json["findings"])).toEqual(["tsdoc-syntax"]);
    expect((await run("check", { rule: "unit-no-test" })).json["matching"]).toBe(1);
    expect((await run("check", { unit: "cancelOrder" })).json["matching"]).toBe(1);
    expect((await run("check", { file: "src/app/place.ts" })).json["matching"]).toBe(2);
    expect((await run("check", { file: "./src/app" })).json["matching"]).toBe(3);
    expect((await run("check", { file: "cancel.ts" })).json["matching"]).toBe(1);
  });

  test("check truncates at limit and says how many are left", async () => {
    const limited = await run("check", { limit: 1 });
    expect(Array.isArray(limited.json["findings"]) ? limited.json["findings"].length : -1).toBe(1);
    expect(String(limited.json["truncated"])).toStartWith("2 more");
  });

  test("bad arguments are tool errors with a message", async () => {
    expect((await run("check", { severity: "error" })).text).toContain('"severity" must be one of');
    expect((await run("check", { rule: "no-such-rule" })).isError).toBe(true);
    expect((await run("check", { limit: 0 })).text).toContain('"limit" must be a positive integer');
    expect((await run("check", { includeAccepted: "yes" })).text).toContain('"includeAccepted" must be a boolean');
    expect((await run("unit", {})).text).toContain('"id" is required');
  });

  test("cwd and config are resolved against the directory the server started in", async () => {
    seen.length = 0;
    await run("check", { cwd: "packages/a", config: "specgate.config.json" });
    expect(seen).toEqual([{ cwd: "/base/packages/a", config: "/base/packages/a/specgate.config.json" }]);
  });

  test("cwd and config cannot leave the server's directory, and config must be a specgate config file", async () => {
    seen.length = 0;
    for (const args of [
      { cwd: ".." },
      { cwd: "/etc" },
      { config: "../specgate.config.ts" },
      { cwd: "a", config: "../../elsewhere/specgate.config.ts" },
      { config: "scripts/evil.ts" },
      { config: "package.json" },
    ]) {
      const result = await run("check", args);
      expect(result.isError).toBe(true);
      expect(result.text).toMatch(/must stay inside|must be named/);
    }
    const rules = tools.find((t) => t.name === "rules");
    expect((await rules?.run({ config: "evil.mjs" }))?.isError).toBe(true);
    expect(seen).toEqual([]);
  });

  test("a symlink inside the server's directory that points outside it is refused", async () => {
    const outside = workDir("mcp-outside");
    const base = workDir("mcp-base");
    symlinkSync(outside, join(base, "link"));
    const linked = specgateTools(base, loader).find((t) => t.name === "check");
    const result = await linked?.run({ cwd: "link" });
    expect(result?.isError).toBe(true);
    expect(result?.text).toContain("must stay inside");
  });

  test("unit lists what the comment must cover, from the signature", async () => {
    const placed = await run("unit", { id: "placeOrder" });
    expect(placed.json["fileClass"]).toBe("pure");
    expect(placed.json["mustDocument"]).toEqual({
      summary: { present: true },
      params: [
        { name: "a", type: "string", documented: true },
        { name: "b", type: "number", documented: false },
      ],
      returns: { type: '"placed" | "backordered"', needed: true },
    });
    expect(ruleIds(placed.json["findings"])).toEqual(["doc-param", "tsdoc-syntax"]);
    const cancelled = await run("unit", { id: "cancelOrder" });
    expect(cancelled.json["mustDocument"]).toMatchObject({ summary: { present: false }, returns: { needed: false } });
    const port = await run("unit", { id: "Clock" });
    expect(port.json["mustDocument"]).toEqual({ summary: { present: true } });
    expect(port.json["signature"]).toBeUndefined();
  });

  test("unit shows the tests that call it, their outcomes, property, throws and side effects", async () => {
    const placed = await run("unit", { id: "placeOrder" });
    expect(placed.json["tests"]).toEqual(["tests/place.test.ts:3"]);
    expect(placed.json["testOutcomes"]).toEqual({ passed: 1, failed: 0, skipped: 0, missing: 0 });
    expect(placed.json["property"]).toBe(false);
    expect(placed.json["throws"]).toEqual(["OutOfStock"]);
    expect(placed.json["sideEffects"]).toEqual(["orders"]);
    expect(placed.json["declaredSideEffects"]).toEqual(["orders"]);
    for (const gone of ["guarantees", "uses", "modifies", "examples"]) expect(placed.json[gone]).toBeUndefined();
    const cancelled = await run("unit", { id: "cancelOrder" });
    expect(cancelled.json["tests"]).toEqual([]);
    expect(cancelled.json["throws"]).toBeUndefined();
    expect(cancelled.json["sideEffects"]).toBeUndefined();
  });

  test("an unknown unit is a tool error with candidate ids", async () => {
    const missing = await run("unit", { id: "order" });
    expect(missing.isError).toBe(true);
    expect(JSON.parse(missing.text)).toEqual({ error: 'No unit "order"', candidates: ["placeOrder", "cancelOrder"] });
  });

  test("units counts unaccepted findings per unit and filters", async () => {
    const all = await run("units", {});
    expect(all.json["matching"]).toBe(3);
    expect(all.json["units"]).toContainEqual({
      id: "cancelOrder",
      kind: "function",
      file: "src/app/cancel.ts",
      line: 1,
      fileClass: "pure",
      tests: 0,
      findings: { fail: 1, warn: 0, info: 0 },
    });
    expect(all.json["units"]).toContainEqual({
      id: "placeOrder",
      kind: "function",
      file: "src/app/place.ts",
      line: 1,
      fileClass: "pure",
      tests: 1,
      findings: { fail: 1, warn: 1, info: 0 },
    });
    expect((await run("units", { withFindings: true })).json["matching"]).toBe(2);
    expect((await run("units", { query: "ORDER" })).json["matching"]).toBe(2);
    expect((await run("units", { file: "src/ports" })).json["matching"]).toBe(1);
  });

  test("rules explains every rule and reports the severity the repository's config sets", async () => {
    const dir = workDir("mcp-rules");
    writeFileSync(join(dir, "specgate.config.json"), JSON.stringify({ rules: { "pure-package": "warn" } }));
    const real = specgateTools(dir, loader).find((t) => t.name === "rules");
    if (!real) throw new Error("no rules tool");
    const one: unknown = JSON.parse((await real.run({ rule: "pure-package" })).text);
    expect(one).toEqual({
      rules: [
        {
          id: "pure-package",
          defaultSeverity: "fail",
          description: RULE_DESCRIPTIONS["pure-package"],
          severity: "warn",
        },
      ],
    });
    const all: unknown = JSON.parse((await real.run({})).text);
    expect(isRecord(all) && Array.isArray(all["rules"]) ? all["rules"].length : 0).toBe(RULE_IDS.length);
    expect((await real.run({ rule: "nope" })).isError).toBe(true);
  });

  test("with the default loader, check analyses the repository and writes the report files only when asked", async () => {
    const dir = workDir("mcp-check");
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true, module: "ESNext", moduleResolution: "Bundler", types: [] } }),
    );
    writeFileSync(
      join(dir, "specgate.config.json"),
      JSON.stringify({
        surface: { include: ["src/**/*.ts"], mode: "exported" },
        tests: { include: ["tests/**/*.test.ts"] },
      }),
    );
    writeFileSync(
      join(dir, "src", "add.ts"),
      "/** Adds. */\nexport function add(a: number, b: number): number {\n  return a + b;\n}\n",
    );
    const real = specgateTools(dir);
    const checkTool = real.find((t) => t.name === "check");
    const unitTool = real.find((t) => t.name === "unit");
    if (!checkTool || !unitTool) throw new Error("missing tools");
    const dry: unknown = JSON.parse((await checkTool.run({ unit: "add" })).text);
    expect(isRecord(dry) ? ruleIds(dry["findings"]) : []).toContain("unit-no-test");
    expect(existsSync(join(dir, ".specgate", "report.json"))).toBe(false);
    await checkTool.run({ write: true });
    expect(existsSync(join(dir, ".specgate", "report.json"))).toBe(true);
    const described: unknown = JSON.parse((await unitTool.run({ id: "add" })).text);
    expect(isRecord(described) ? described["mustDocument"] : undefined).toEqual({
      summary: { present: true },
      params: [
        { name: "a", type: "number", documented: false },
        { name: "b", type: "number", documented: false },
      ],
      returns: { type: "number", needed: true },
    });
  });

  test("every rule has a description", () => {
    for (const r of describeRules()) expect(r.description.length).toBeGreaterThan(20);
    expect(describeRules().map((r) => r.id)).toEqual([...RULE_IDS]);
  });
});

describe("init --claude", () => {
  test("writes the shipped skill and a .mcp.json with the specgate server", () => {
    const dir = workDir("init-claude");
    const result = initRepo(dir, { claude: true, format: "json" });
    expect(result.written).toEqual(["tsdoc.json", "specgate.config.json", SKILL_TARGET, ".mcp.json"]);
    expect(readFileSync(join(dir, SKILL_TARGET), "utf8")).toBe(readFileSync(SKILL_SOURCE, "utf8"));
    expect(JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8"))).toEqual({
      mcpServers: { specgate: MCP_SERVER_ENTRY },
    });
  });

  test("adds the server to an existing .mcp.json, keeping the others; keeps an existing entry unless --force", () => {
    const dir = workDir("init-claude-merge");
    const other = { command: "node", args: ["other.js"] };
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { other }, extra: 1 }));
    const first = initRepo(dir, { claude: true, format: "json" });
    expect(first.merged).toEqual([".mcp.json"]);
    expect(JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8"))).toEqual({
      mcpServers: { other, specgate: MCP_SERVER_ENTRY },
      extra: 1,
    });

    const custom = { command: "bunx", args: ["@marbull-x-inc/specgate", "mcp"] };
    writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { specgate: custom } }));
    const second = initRepo(dir, { claude: true, format: "json" });
    expect(second.skipped).toContain(".mcp.json");
    expect(second.skipped).toContain(SKILL_TARGET);
    expect(JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8"))).toEqual({ mcpServers: { specgate: custom } });

    const forced = initRepo(dir, { claude: true, format: "json", force: true });
    expect(forced.merged).toEqual([".mcp.json"]);
    expect(forced.written).toContain(SKILL_TARGET);
  });

  test("never rewrites a .mcp.json that is not a JSON object", () => {
    const dir = workDir("init-claude-broken");
    writeFileSync(join(dir, ".mcp.json"), "{ broken");
    const result = initRepo(dir, { claude: true, format: "json", force: true });
    expect(result.skipped).toEqual([".mcp.json (not a JSON object; add the server by hand)"]);
    expect(readFileSync(join(dir, ".mcp.json"), "utf8")).toBe("{ broken");
  });

  test("without --claude nothing for Claude Code is written", () => {
    const dir = workDir("init-no-claude");
    initRepo(dir, { format: "json" });
    expect(existsSync(join(dir, ".mcp.json"))).toBe(false);
    expect(existsSync(join(dir, SKILL_TARGET))).toBe(false);
  });
});

describe("shipped skill", () => {
  test("SKILL.md has the frontmatter Claude Code reads and is in the published files", () => {
    const skill = readFileSync(SKILL_SOURCE, "utf8");
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(skill)?.[1] ?? "";
    expect(frontmatter).toMatch(/^name: specgate$/m);
    expect(frontmatter).toMatch(/^description: .{40,}$/m);
    for (const word of ["@acceptFinding", "@query", "@command", "@sideEffect", "check", "rules"])
      expect(skill).toContain(word);
    const pkg: unknown = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8"));
    expect(isRecord(pkg) && Array.isArray(pkg["files"]) ? pkg["files"] : []).toContain("skills");
  });
});
