import { z } from 'zod';

// API compatibility evolves independently from the device wire format and package releases.
export const WORKSPACE_API_VERSION = 1;
export const WORKSPACE_REQUIRED_CAPABILITIES = ['tasks', 'files', 'terminal', 'schedules', 'events', 'cancellation', 'flow-control'] as const;
// Optional features are negotiated individually. Never add them to the connection requirements.
export const WORKSPACE_OPTIONAL_CAPABILITIES = ['draft-suggestion', 'input-prediction', 'draft-statistics', 'usage-statistics', 'draft-responses', 'skills', 'composer-commands'] as const;
export const WORKSPACE_DEVICE_CAPABILITIES = [...WORKSPACE_REQUIRED_CAPABILITIES, ...WORKSPACE_OPTIONAL_CAPABILITIES] as const;
export const WORKSPACE_NATIVE_AGENT = "@agentbot";
export const WORKSPACE_API_HEADER = 'x-workspace-protocol';
export const WORKSPACE_LOOPBACK_CHECK = '/.well-known/agentbot-workspace';

// Additive fields and unknown capabilities are allowed within a protocol major.
export const workspaceDescriptorSchema = z.object({
  version: z.int().positive(),
  capabilities: z.array(z.string().min(1).max(100)).max(128),
  basePath: z.string().max(2048).refine(value => value === '' || value.startsWith('/') && !value.startsWith('//') && !/[?#]/u.test(value) && !value.endsWith('/')),
  resourceOrigin: z.url().refine(value => {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && url.origin === value;
    } catch { return false; }
  }),
  host: z.object({ version: z.string().min(1).max(100), instance: z.string().min(1).max(100) }).optional(),
});
