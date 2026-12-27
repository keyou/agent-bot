import { describe, expect, test, vi } from "vitest";
import { skillReferencesSchema, validateSkills } from "../../src/runtime/skills.js";
import { TurnNotSubmittedError } from "../../src/runtime/submissionErrors.js";

const selected = { name: "review", path: "/skills/review/SKILL.md" };
describe("explicit skills", () => {
  test("accepts references, rejects duplicates, control characters, unknown fields and excessive selections", () => {
    expect(skillReferencesSchema.parse([selected])).toEqual([selected]);
    for (const input of [[selected, selected], [{...selected, path:"bad\npath"}], [{...selected, name:""}],
      [{...selected, enabled:true}], Array.from({length:65}, (_, i) => ({...selected,path:String(i)}))]) {
      expect(skillReferencesSchema.safeParse(input).success).toBe(false);
    }
  });
  test("does not discover skills for an ordinary prompt", async () => {
    const listSkills = vi.fn();
    await validateSkills({listSkills}, "/project");
    await validateSkills({}, "/project", []);
    expect(listSkills).not.toHaveBeenCalled();
  });
  test("force reloads the current project and only accepts exact enabled references", async () => {
    const listSkills = vi.fn(async () => ({skills:[{...selected,enabled:true,description:"Review",scope:"repo"}],errors:[]}));
    await validateSkills({listSkills}, "/project", [selected]);
    expect(listSkills).toHaveBeenCalledWith("/project", true);
    for (const ref of [{...selected,name:"another"},{...selected,path:"/other/SKILL.md"}]) {
      await expect(validateSkills({listSkills}, "/project", [ref])).rejects.toBeInstanceOf(TurnNotSubmittedError);
    }
    listSkills.mockResolvedValue({skills:[{...selected,enabled:false,description:"Review",scope:"repo"}],errors:[]});
    await expect(validateSkills({listSkills}, "/project", [selected])).rejects.toThrow("不可用");
  });
  test("reports unsupported runtimes and discovery failures as not submitted", async () => {
    await expect(validateSkills({}, "/project", [selected])).rejects.toBeInstanceOf(TurnNotSubmittedError);
    await expect(validateSkills({listSkills:vi.fn().mockRejectedValue(new Error("offline"))}, "/project", [selected]))
      .rejects.toThrow("offline");
  });
});
