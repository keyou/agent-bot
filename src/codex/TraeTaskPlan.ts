import { lstatSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveUserPath } from "../config/paths.js";
import type { PlanStep } from "../runtime/types.js";

export type TraeTaskPlanStep = PlanStep & { taskId?: string };

export class TraeTaskPlan {
  private turnId?: string;
  private readonly observed = new Map<string, { step: PlanStep; visible: boolean }>();
  private readonly directory?: string;

  constructor(threadId: string, traeHome?: string) {
    if (/^[a-z0-9_-]+$/iu.test(threadId)) {
      const home = resolveUserPath(traeHome?.trim() || path.join(os.homedir(), ".trae"));
      this.directory = path.join(home, "tasks", threadId);
    }
  }

  forTurn(turnId: string, startedAt: number | undefined, steps: TraeTaskPlanStep[]): PlanStep[] {
    if (this.turnId !== turnId) {
      this.turnId = turnId;
      this.observed.clear();
    }
    const plan: PlanStep[] = [];
    for (const { taskId, text, status } of steps) {
      if (!taskId) continue;
      const previous = this.observed.get(taskId);
      // The first snapshot already includes earlier work. Use TraeX's per-task
      // write time to identify this Turn's changes without loading its history.
      const visible = previous
        ? previous.visible || previous.step.text !== text || previous.step.status !== status
        : this.writtenSince(taskId, startedAt);
      const step = { text, status };
      this.observed.set(taskId, { step, visible });
      if (visible) plan.push(step);
    }
    return plan;
  }

  private writtenSince(taskId: string, startedAt: number | undefined): boolean {
    if (!this.directory || startedAt === undefined || !/^\d+$/u.test(taskId)) return false;
    try {
      const file = lstatSync(path.join(this.directory, taskId + ".json"), { throwIfNoEntry: false });
      return file?.isFile() === true && file.mtimeMs >= startedAt;
    } catch {
      return false;
    }
  }
}
