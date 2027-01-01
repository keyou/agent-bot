import { STREAM_WINDOW_BYTES } from "./StreamLimits.js";
import { z } from "zod";
import { deviceNameSchema } from "./DeviceStatusProtocol.js";
export const WORKSPACE_PROTOCOL_VERSION = 1;
export { STREAM_CHUNK_BYTES, STREAM_WINDOW_BYTES, MAX_CONNECTION_STREAMS } from "./StreamLimits.js";
export const MAX_FRAME_BYTES = 96 * 1024;
export const DEVICE_LEASE_MS = 30_000;
const streamId = z.uuid();
export const streamMetadataSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("http"), method: z.enum(["GET", "HEAD", "POST"]), path: z.string().max(49_152),
    headers: z.record(z.string().max(128), z.string().max(8192)),
    accountId: z.uuid(), profileId: z.string().min(1).max(200), sessionId: z.string().max(128), expiresAt: z.int().positive(),
  }).strict(),
  z.object({ kind: z.literal("socket"), path: z.string().max(4096), headers: z.record(z.string().max(128), z.string().max(8192)),
    accountId: z.uuid(), profileId: z.string().min(1).max(200), sessionId: z.string().max(128), expiresAt: z.int().positive(),
  }).strict(),
]);
export type StreamMetadata = z.infer<typeof streamMetadataSchema>;
export const streamHeadersSchema = z.object({ status: z.int().min(100).max(599),
  headers: z.record(z.string().max(128), z.union([z.string().max(49_152), z.array(z.string().max(8192)).max(8)])) }).strict();
export type StreamHeaders = z.infer<typeof streamHeadersSchema>;
export const transportFrameSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("open"), id: streamId, metadata: streamMetadataSchema }).strict(),
  z.object({ type: z.literal("headers"), id: streamId, value: streamHeadersSchema }).strict(),
  z.object({ type: z.literal("data"), id: streamId, data: z.string().max(65_536).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u) }).strict(),
  z.object({ type: z.literal("credit"), id: streamId, bytes: z.int().positive().max(STREAM_WINDOW_BYTES) }).strict(),
  z.object({ type: z.literal("end"), id: streamId }).strict(),
  z.object({ type: z.literal("cancel"), id: streamId }).strict(),
]);
export type TransportFrame = z.infer<typeof transportFrameSchema>;
export const connectionControlSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("device-name"), name: deviceNameSchema }).strict(),
  z.object({type: z.literal("revoke-session"), id: streamId, sessionId: z.string().regex(/^[a-f0-9]{64}$/u), expiresAt: z.int().positive()}).strict(),
  z.object({type: z.literal("revocation-ack"), id: streamId}).strict(),
]);
export type ConnectionControl = z.infer<typeof connectionControlSchema>;
export const WORKSPACE_CAPABILITIES = ["tasks", "files", "terminal", "schedules", "events", "cancellation", "flow-control", "device-name"] as const;
