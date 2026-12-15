import path from "node:path";

/** True when `file` is strictly inside `dir` (not `dir` itself, not outside it). */
export function isInsideDir(dir: string, file: string): boolean {
  const rel = path.relative(dir, file);
  const isParent = rel === ".." || rel.startsWith(".." + path.sep);
  return rel !== "" && !isParent && !path.isAbsolute(rel);
}
