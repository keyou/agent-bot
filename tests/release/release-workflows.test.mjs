import fs from "node:fs";
import { describe, expect, test } from "vitest";
import YAML from "yaml";

const ci = readWorkflow(".github/workflows/ci.yml");
const publish = readWorkflow(".github/workflows/publish.yml");

describe("release workflows", () => {
  test("runs the core suite once per platform and checks the package separately", () => {
    const { matrix } = ci.jobs.test.strategy;
    expect(Object.keys(matrix)).toEqual(["include"]);
    expect(matrix.include.map(({ os }) => os.split("-")[0]).sort()).toEqual(["macos", "ubuntu", "windows"]);
    expect(stepRuns(ci.jobs.test).filter(command => command === "npm run test:core")).toHaveLength(1);
    for (const job of [ci.jobs.test, ci.jobs.package, publish.jobs.publish]) {
      expect(stepRuns(job).join("\n")).not.toMatch(/\bnpm (?:test\b|run (?:verify|test:unit|test:process|test:render)\b|pack\b)/);
    }
    expect(stepRuns(ci.jobs.package)).toEqual(expect.arrayContaining([
      "npm run typecheck",
      "npm run package:smoke -- --pack-destination package-artifact",
    ]));
    expect(stepUses(ci.jobs.package)).toContain("actions/upload-artifact@v4");
  });

  test("publishes the exact package artifact produced by CI", () => {
    expect(stepUses(publish.jobs.publish)).toContain("actions/download-artifact@v5");
    const publishCommand = stepRuns(publish.jobs.publish)
      .find((command) => command.startsWith("npm publish "));
    expect(publishCommand).toContain("./${PACKAGE_TARBALL}");
    expect(publishCommand).toContain("--ignore-scripts");
    const release = stepRuns(publish.jobs.publish).find(command => command.includes("gh release create"));
    expect(release).toContain('"${PACKAGE_TARBALL}" package-artifact/SHA512SUMS');
  });

  test("recovers an unpublished release tag after a failed publish attempt", () => {
    const tagCommand = stepRuns(publish.jobs.publish)
      .find((command) => command.includes("git tag --force"));
    expect(tagCommand).toContain("git push --force origin");
    expect(tagCommand).toContain('SHOULD_PUBLISH');
  });
});

function readWorkflow(file) {
  return YAML.parse(fs.readFileSync(file, "utf8"));
}

function stepRuns(job) {
  return job.steps.flatMap((step) => typeof step.run === "string" ? [step.run.trim()] : []);
}

function stepUses(job) {
  return job.steps.flatMap((step) => typeof step.uses === "string" ? [step.uses] : []);
}
