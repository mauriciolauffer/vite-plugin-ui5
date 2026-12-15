import { describe, it, expect } from "vitest";
import path from "node:path";
import { isInsideDir } from "../src/paths.js";

describe("isInsideDir", () => {
  const dir = path.resolve("/app/webapp");

  it.each([
    ["a file in dir", path.join(dir, "Component.js"), true],
    ["a nested file", path.join(dir, "controller/App.controller.js"), true],
    ["a file named like a parent segment", path.join(dir, "..foo.js"), true],
    ["dir itself", dir, false],
    ["a sibling dir with the same prefix", path.resolve("/app/webapp2/a.js"), false],
    ["a parent file", path.resolve("/app/package.json"), false],
  ])("%s → %s", (_label, file, expected) => {
    expect(isInsideDir(dir, file)).toBe(expected);
  });
});
