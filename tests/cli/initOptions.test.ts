import { describe, expect, test } from "vitest";
import { parseInitCommandOptions } from "../../src/cli/initOptions.js";

describe("init command options", () => {
  test("allows reset without an explicit profile", () => {
    expect(parseInitCommandOptions(["--reset"])).toEqual({
      json: false,
      skipFeishu: true,
      reconfigureFeishu: false,
      reset: true,
    });
  });

  test("requires explicit Lark setup, even in JSON mode", () => {
    expect(parseInitCommandOptions([]).skipFeishu).toBe(true);
    expect(parseInitCommandOptions(["--json"]).skipFeishu).toBe(true);
    expect(parseInitCommandOptions(["--feishu"]).skipFeishu).toBe(false);
    expect(parseInitCommandOptions(["--reconfigure-feishu"]).skipFeishu).toBe(false);
    expect(() => parseInitCommandOptions(["--skip-feishu", "--feishu"])).toThrow();
  });

  test("rejects overlapping credential replacement options", () => {
    expect(() => parseInitCommandOptions(["--reset", "--reconfigure-feishu"]))
      .toThrow("--reset cannot be combined with --reconfigure-feishu");
  });

  test("allows a Console-only profile reset", () => {
    expect(parseInitCommandOptions(["--reset", "--skip-feishu", "--json"])).toEqual({
      json: true,
      skipFeishu: true,
      reconfigureFeishu: false,
      reset: true,
    });
  });
});
