import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { TOOL } from "../analyze.ts";
import { answerLine, createMcpHandler, type McpServerInfo } from "./protocol.ts";
import { specgateTools } from "./tools.ts";

const INSTRUCTIONS = `specgate checks that TSDoc comments, tests and implementation of a TypeScript repository agree.
Use \`check\` after editing code or comments to see the findings (filter by file, unit or rule), \`unit\` to see what a unit's comment must cover and which findings it has, \`units\` to find unit ids, and \`rules\` to read what a rule means and how to resolve it.
Tools run the same analysis as \`specgate check\` on the repository the server was started in; they write nothing unless \`write\` is true.`;

/** The specgate MCP server description for a repository root. */
export function specgateServer(cwd: string): McpServerInfo {
  return { name: TOOL.name, version: TOOL.version, instructions: INSTRUCTIONS, tools: specgateTools(cwd) };
}

/**
 * Serves MCP over a newline-delimited stream until the input ends.
 *
 * @param server - the server to answer with
 * @param input - where requests arrive (stdin)
 * @param output - where responses go (stdout); nothing else may be written there
 * @returns once the input has ended and every pending response is written
 */
export async function serveStdio(server: McpServerInfo, input: Readable, output: Writable): Promise<void> {
  const handle = createMcpHandler(server);
  const lines = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
  // One request at a time: an analysis is CPU-bound anyway, and two config imports at once would
  // race on the temporary copy loadConfig makes under Node.
  let queue: Promise<void> = Promise.resolve();
  for await (const line of lines) {
    queue = queue.then(async () => {
      const response = await answerLine(handle, line);
      if (response) output.write(`${JSON.stringify(response)}\n`);
    });
  }
  await queue;
}
