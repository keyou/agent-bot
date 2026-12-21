import fs from "node:fs";
import { expect, test } from "vitest";
import { renderWorkspacePage } from "../../src/local-files/WorkspacePage.js";

const asset = (file: string) => fs.readFileSync(new URL("../../assets/" + file, import.meta.url), "utf8");
const theme = asset("workspace-theme.css");

test("Workspace bundles its theme and defines each inline surface with and without scenery", () => {
  const page = renderWorkspacePage("/project", "/workspace", "/workspace.js");
  expect(page).toContain('/workspace.css');
  const built = fs.readFileSync(new URL("../../dist/web/assets/workspace.css", import.meta.url), "utf8");
  const [base, scene] = theme.split(".pet-habitat ~ agentbot-workspace");
  const surfaces = new Set([...built.matchAll(/var\((--surface-[\w-]+)/gu)].map(match => match[1]));
  expect(surfaces).toContain("--surface-thumbnail");
  expect(surfaces).toContain("--surface-panel");
  for (const name of surfaces) {
    expect(base).toContain(name + ":");
    expect(scene).toContain(name + ":");
  }
});

test.each(["workspace.css", "pet/pet.css", "pet/windowsill.css"])(
  "%s takes its palette from the Workspace theme",
  file => {
    const css = asset(file).replace(/\/\*[\s\S]*?\*\/|url\([^)]*\)/gu, "");
    expect(css.match(/#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|light-dark)\(/giu)).toBeNull();
  },
);
