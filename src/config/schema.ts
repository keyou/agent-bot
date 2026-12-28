import { z } from "zod";
import { DEFAULT_LOG_PATH, DEFAULT_SQLITE_PATH } from "./paths.js";
import { connectionSchema } from "./connection.js";
import { deviceNameSchema } from "../protocol/DeviceStatusProtocol.js";
import { ALL_NETWORKS, defaultAllowFrom, isIpRange } from "../utils/IpAllowList.js";

export const allowFromSchema = z.union([
  z.literal("all").transform(() => [...ALL_NETWORKS]),
  z.array(z.string().refine(isIpRange, "Expected an IP address or CIDR network.")).max(128),
]);

const envRecordSchema = z.record(z.string(), z.string()).default({});

export const DEFAULT_GROUP_NAME_FORMAT = {
  project: "[{agent}] [{project}] {taskname}",
  projectless: "[{agent}] {taskname}",
  dateFormat: "MM-dd",
} as const;

const groupNameTemplateSchema = z.string().min(1).max(240).superRefine((template, context) => {
  const tokens = [...template.matchAll(/\{([^{}]+)\}/gu)].map((match) => match[1]!);
  const taskNameCount = tokens.filter((token) => token === "taskname").length;
  if (taskNameCount !== 1) {
    context.addIssue({
      code: "custom",
      message: "A group name format must contain exactly one {taskname} placeholder.",
    });
  }
  for (const token of tokens) {
    if (["os", "agent", "project", "taskname", "date"].includes(token)) continue;
    if (token.startsWith("date:") && token.slice("date:".length).trim()) continue;
    context.addIssue({
      code: "custom",
      message: `Unsupported group name placeholder: {${token}}.`,
    });
  }
});

const groupNameFormatSchema = z.object({
  project: groupNameTemplateSchema.default(DEFAULT_GROUP_NAME_FORMAT.project),
  projectless: groupNameTemplateSchema.default(DEFAULT_GROUP_NAME_FORMAT.projectless),
  dateFormat: z.string().min(1).max(80).default(DEFAULT_GROUP_NAME_FORMAT.dateFormat),
}).default(DEFAULT_GROUP_NAME_FORMAT);

const agentKindSchema = z.union([
  z.literal("acp"),
  z.literal("app-server"),
  z.literal("codex").transform(() => "app-server" as const),
]).default("acp");

export const agentExecutionDefaultsSchema = z.object({
  modelProvider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  reasoningEffort: z.string().min(1).optional(),
  permissionMode: z.enum(["auto", "confirm"]).optional(),
}).default({});

export const agentConfigSchema = z.object({
  kind: agentKindSchema,
  title: z.string().min(1),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: envRecordSchema,
  defaults: agentExecutionDefaultsSchema,
});

const workspaceModelId = z.string().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/u)
  .refine(value => !/\$\{[A-Z0-9_]+\}/i.test(value));
export const suggestionSettings = z.object({
  enabled: z.boolean(), agent: workspaceModelId.optional(), provider: workspaceModelId.optional(),
  model: workspaceModelId.optional(), thinking: workspaceModelId.optional(),
}).strict();
export const predictionSettings = suggestionSettings.extend({ images: z.boolean().optional() });
export const displaySettings = z.object({
  theme: z.enum(["system", "light", "dark"]).optional(),
  previewFontSize: z.number().int().min(8).max(28).optional(),
  previewWrap: z.boolean().optional(),
}).strict();
export const workspaceSettings = displaySettings.extend({
  deviceName: deviceNameSchema.optional(),
  showSubtitles: z.boolean().optional(),
  suggestion: suggestionSettings.optional(),
  prediction: predictionSettings.optional(),
});
export type WorkspaceSettings = z.infer<typeof workspaceSettings>;

export const appConfigSchema = z.object({
  workspace: workspaceSettings.optional(),
  connection: connectionSchema.optional(),
  terminal: z.object({
    enabled: z.boolean().default(true),
  }).default({ enabled: true }),
  updates: z.object({ enabled: z.boolean().default(true), alpha: z.boolean().optional() }).default({ enabled: true }),
  console: z
    .object({
      enabled: z.boolean().default(true),
    })
    .default({ enabled: true }),
  fileViewer: z.object({
    enabled: z.boolean().default(true),
    host: z.string().min(1).default("127.0.0.1"),
    port: z.number().int().min(0).max(65_535).default(0),
    directAccess: z.object({
      allowFrom: allowFromSchema.optional(),
    }).strict().optional(),
    publicBaseUrl: z.string().url().refine(
      (value) => ["http:", "https:"].includes(new URL(value).protocol),
      "fileViewer.publicBaseUrl must use http or https.",
    ).optional(),
  }).prefault({}).transform(({ directAccess, ...viewer }) => ({
    ...viewer,
    ...(!directAccess && viewer.host !== "127.0.0.1" ? {} : {
      directAccess: { allowFrom: directAccess?.allowFrom ?? [...defaultAllowFrom(viewer.host)] },
    }),
  })),
  feishu: z.object({
    transport: z.enum(["auto", "sdk", "console"]).default("auto"),
    appId: z.string().optional(),
    appSecret: z.string().optional(),
    userOpenId: z.string().optional(),
    respondToOwnerOnly: z.boolean().default(true),
    respondToAllGroupMessages: z.boolean().default(true),
    groupNameFormat: groupNameFormatSchema,
    useConsoleWhenMissingCredentials: z.boolean().default(false),
  }).prefault({}),
  agents: z.record(z.string().min(1), agentConfigSchema).refine(
    (agents) => Object.keys(agents).length > 0,
    "At least one agent must be configured.",
  ),
  defaults: z
    .object({
      agent: z.string().optional(),
      cwd: z.string().default("."),
    })
    .default({ cwd: "." }),
  storage: z.object({
    sqlitePath: z.string().default(DEFAULT_SQLITE_PATH),
  }).default({ sqlitePath: DEFAULT_SQLITE_PATH }),
  logging: z.object({
    level: z.enum(["trace", "debug", "info", "warn", "error", "fatal"]).default("info"),
    path: z.string().optional().default(DEFAULT_LOG_PATH),
  }).default({ level: "info", path: DEFAULT_LOG_PATH }),
});

export type AgentExecutionDefaults = z.infer<typeof agentExecutionDefaultsSchema>;
type ParsedAgentConfig = z.infer<typeof agentConfigSchema>;
export type AgentConfig = Omit<ParsedAgentConfig, "defaults"> & {
  defaults?: AgentExecutionDefaults;
};
export type GroupNameFormatConfig = z.infer<typeof groupNameFormatSchema>;
export type AppConfig = Omit<z.infer<typeof appConfigSchema>, "updates" | "terminal"> & {
  updates?: { enabled: boolean; alpha?: boolean };
  terminal?: z.infer<typeof appConfigSchema>["terminal"];
};
