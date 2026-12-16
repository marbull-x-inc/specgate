import { builtinModule, IO_BUILTINS, type StructureExtraction } from "../extract/structure.ts";
import type { FileClass } from "../ir/schema.ts";

/**
 * Import rules between file classes (design 0005, phase 1).
 *
 * @remarks
 * | From → to             | value import       | `import type` |
 * | --------------------- | ------------------ | ------------- |
 * | pure → io             | `pure-imports-io`  | allowed       |
 * | pure, io → composition | `imports-composition` | `imports-composition` |
 * | pure → I/O built-in   | `pure-io-module`   | allowed       |
 * | pure → other package  | `pure-package` unless in `pure.allow` | allowed |
 */
export type StructureRuleId = "pure-imports-io" | "imports-composition" | "pure-package" | "pure-io-module";

export interface StructureRuleInput extends StructureExtraction {
  /** Keys of `pure.allow`. */
  allow: Readonly<Record<string, unknown>>;
}

export interface StructureDraft {
  message: string;
  file: string;
  line: number;
}

const IO_MODULES: ReadonlySet<string> = new Set(IO_BUILTINS);

function allowedPackage(allow: Readonly<Record<string, unknown>>, name: string): boolean {
  if (Object.hasOwn(allow, name)) return true;
  // A built-in may be listed with or without `node:`.
  return name.startsWith("node:") && Object.hasOwn(allow, name.slice("node:".length));
}

export function evaluateStructureRules(
  input: StructureRuleInput,
  emit: (rule: StructureRuleId, draft: StructureDraft) => void,
): void {
  const classOf = new Map<string, FileClass>(input.files.map((f) => [f.path, f.class]));
  for (const edge of input.imports) {
    const from = classOf.get(edge.file);
    if (from === undefined || from === "composition") continue;
    const at = { file: edge.file, line: edge.line };
    const { target } = edge;
    if (target.kind === "file") {
      if (target.class === "composition") {
        emit("imports-composition", {
          ...at,
          message: `${edge.file} (${from}) imports ${target.path}, a composition file; only composition files import composition files`,
        });
      } else if (from === "pure" && target.class === "io" && !edge.typeOnly) {
        emit("pure-imports-io", {
          ...at,
          message: `${edge.file} imports a value from ${target.path}, an io file; a pure file imports only types from io files (\`import type\`) and receives the implementation as a parameter`,
        });
      }
      continue;
    }
    if (from !== "pure" || edge.typeOnly) continue;
    if (target.kind === "builtin" && IO_MODULES.has(builtinModule(target.name))) {
      emit("pure-io-module", {
        ...at,
        message: `${edge.file} imports ${target.name}, which performs I/O; move that code to an io file and pass it in through a port`,
      });
    } else if (!allowedPackage(input.allow, target.name)) {
      emit("pure-package", {
        ...at,
        message: `${edge.file} imports a value from "${target.name}", which pure.allow does not list; add it if it performs no I/O, or move that code to an io file`,
      });
    }
  }
}
