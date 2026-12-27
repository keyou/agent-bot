import { z } from "zod";
import { CronExpressionParser } from "cron-parser";
import type { PromptQuote } from "../utils/promptQuotes.js";
import type { SkillReference } from "../runtime/skills.js";

export const scheduleInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120).default("定时任务"),
    prompt: z.string().trim().max(24_000),
    cron: z.string().trim().min(1).max(120).optional(),
    at: z.string().trim().datetime({ offset: true }).optional(),
    startsAt: z.string().trim().datetime({ offset: true }).optional(),
    endsAt: z.string().trim().datetime({ offset: true }).optional(),
    timeZone: z
      .string()
      .trim()
      .default(Intl.DateTimeFormat().resolvedOptions().timeZone),
    maxDelayMinutes: z.number().int().min(1).max(10_080).default(60),
    catchUpMinutes: z.number().int().min(0).max(10_080).default(0),
  })
  .strict()
  .superRefine((value, context) => {
    if (Boolean(value.cron) === Boolean(value.at)) {
      context.addIssue({
        code: "custom",
        message: "请且仅指定 Cron 或带时区的 ISO 执行时间。",
      });
    }
    if ((value.startsAt || value.endsAt) && !value.cron) context.addIssue({ code: "custom", message: "重复计划才支持指定起止时间。" });
    if (value.startsAt && value.endsAt && Date.parse(value.startsAt) > Date.parse(value.endsAt)) {
      context.addIssue({ code: "custom", message: "结束时间不能早于开始时间。" });
    }
    try {
      new Intl.DateTimeFormat("en", { timeZone: value.timeZone }).format();
      if (value.cron) {
        if (value.cron.split(/\s+/).length !== 5)
          throw new Error("Cron 使用五段格式，最小间隔一分钟。");
        CronExpressionParser.parse(value.cron, { tz: value.timeZone }).next();
      }
    } catch (error) {
      context.addIssue({
        code: "custom",
        message: error instanceof Error ? error.message : "时间规则无效。",
      });
    }
  });

export type ScheduleInput = z.input<typeof scheduleInputSchema>;
export type ScheduleSpec = z.output<typeof scheduleInputSchema>;
export type ScheduleOperation =
  | "list"
  | "add"
  | "edit"
  | "show"
  | "history"
  | "pause"
  | "resume"
  | "run"
  | "delete";
export interface ScheduleCommand {
  operation: ScheduleOperation;
  id?: string;
  input?: ScheduleInput;
  page?: number;
}
export const scheduleCommandSchema = z
  .object({
    operation: z.enum([
      "list",
      "add",
      "edit",
      "show",
      "history",
      "pause",
      "resume",
      "run",
      "delete",
    ]),
    id: z.string().min(1).max(100).optional(),
    input: scheduleInputSchema.optional(),
    page: z.number().int().min(0).max(10_000).optional(),
  })
  .strict();
export interface ScheduledJob {
  id: string;
  revision: number;
  // "draft" is only retained for schedules created by older versions.
  status: "draft" | "enabled" | "paused" | "completed" | "deleted";
  localSessionId: string;
  contextKey: string;
  replyMessageId?: string;
  ownerId?: string;
  spec: ScheduleSpec;
  attachments?: ScheduledPromptAttachments;
  creationFingerprint?: string;
  nextRunAt?: number;
  createdAt: number;
  updatedAt: number;
  notice?: string;
}
export interface ScheduledPromptAttachments {
  images: string[];
  files: Array<{ fileName: string; filePath: string }>;
  quotes?: PromptQuote[];
  skills?: SkillReference[];
}
export type ScheduledRunStatus =
  | "queued"
  | "dispatching"
  | "submitting"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "expired"
  | "skipped"
  | "unknown";
export interface ScheduledRun {
  id: string;
  jobId: string;
  scheduledFor: number;
  deadline: number;
  status: ScheduledRunStatus;
  manual: boolean;
  startedAt?: number;
  turnId?: string;
  detail?: string;
}

export function nextScheduleTime(
  spec: ScheduleSpec,
  after: number,
): number | undefined {
  if (spec.at) {
    const time = Date.parse(spec.at);
    return time > after ? time : undefined;
  }
  const time = CronExpressionParser.parse(spec.cron!, {
    currentDate: new Date(spec.startsAt ? Math.max(after, Date.parse(spec.startsAt) - 1) : after),
    tz: spec.timeZone,
  })
    .next()
    .getTime();
  return !spec.endsAt || time <= Date.parse(spec.endsAt) ? time : undefined;
}

export function latestScheduleTime(spec: ScheduleSpec, now: number): number {
  if (spec.at) return Date.parse(spec.at);
  return CronExpressionParser.parse(spec.cron!, {
    currentDate: new Date((spec.endsAt ? Math.min(now, Date.parse(spec.endsAt)) : now) + 1),
    tz: spec.timeZone,
  })
    .prev()
    .getTime();
}

export function scheduleDisplayPrompt(job: ScheduledJob, prompt = job.spec.prompt): string {
  const names = job.attachments?.files.map(file => file.fileName) ?? [];
  const images = job.attachments?.images.length ?? 0;
  const quotes = job.attachments?.quotes?.length ?? 0;
  const skills = job.attachments?.skills?.map(skill => `$${skill.name}`) ?? [];
  const attachments = [...(images ? [`${images} 张图片`] : []), ...names, ...(quotes ? [`${quotes} 条引用或批注`] : []), ...skills];
  return [prompt, ...(attachments.length ? [`附件：${attachments.join("、")}`] : [])].join("\n\n");
}

export function scheduleTime(
  time: number | undefined,
  timeZone: string,
): string {
  return time === undefined
    ? "—"
    : new Intl.DateTimeFormat("zh-CN", {
        timeZone,
        dateStyle: "short",
        timeStyle: "medium",
        hour12: false,
      }).format(time);
}
