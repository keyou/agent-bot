import { z } from "zod";
import type { AgentRuntime } from "./types.js";
import { TurnNotSubmittedError } from "./submissionErrors.js";

const name = z.string().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/u);
export const skillReferenceSchema = z.object({
  name, path: z.string().min(1).max(4096).regex(/^[^\x00-\x1f\x7f]+$/u),
}).strict();
export const skillReferencesSchema = z.array(skillReferenceSchema).max(64)
  .refine(skills => new Set(skills.map(skill => skill.path)).size === skills.length, "不能重复选择同一个技能。");
export type SkillReference = z.infer<typeof skillReferenceSchema>;
export interface RuntimeSkill extends SkillReference {
  description: string;
  scope: string;
  enabled: boolean;
}
export interface RuntimeSkills {
  skills: RuntimeSkill[];
  errors: Array<{ path: string; message: string }>;
}

export async function validateSkills(runtime: Pick<AgentRuntime, "listSkills">, cwd: string, skills?: SkillReference[]): Promise<void> {
  if (!skills?.length) return;
  if (!runtime.listSkills) throw new TurnNotSubmittedError("当前 Agent 不支持显式技能调用。");
  try {
    const available = await runtime.listSkills(cwd, true);
    for (const selected of skills) {
      if (!available.skills.some(skill => skill.enabled && skill.name === selected.name && skill.path === selected.path)) {
        throw new Error("技能 $" + selected.name + " 在当前 Agent 或项目中不可用，请移除或重新选择。");
      }
    }
  } catch (error) { throw new TurnNotSubmittedError(error); }
}
