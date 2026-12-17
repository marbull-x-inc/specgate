// The part of @types/node this project uses, so the checker resolves node:fs without installing it.
declare module "node:fs" {
  export type PathLike = string | URL;
  export function readFileSync(path: PathLike, encoding: "utf8"): string;
}
