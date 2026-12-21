const MIB = 1024 * 1024;
const ATTACHMENT_LIMIT_MIB = 50;
export const MAX_ATTACHMENT_BYTES = ATTACHMENT_LIMIT_MIB * MIB;
export const ATTACHMENT_LIMIT_MESSAGE = `图片和文件合计不超过 ${ATTACHMENT_LIMIT_MIB} MiB。`;

// Allow for Base64 expansion, padding on individual files, prompt text and JSON metadata.
export const MAX_OPERATION_BYTES = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + MIB;

const standardRequest = { maxBytes: 18 * MIB, timeoutMs: 60_000 };
export const WORKSPACE_UPLOAD_TIMEOUT_MS = 5 * 60_000;
const uploadRequest = { maxBytes: MAX_OPERATION_BYTES, timeoutMs: WORKSPACE_UPLOAD_TIMEOUT_MS };

export function workspaceRequestLimits(method: string, path: string) {
  return method === "POST" && /^\/workspace\/(?:operation|prompt-edit|schedules|stashes)(?:\?|$)/u.test(path)
    ? uploadRequest : standardRequest;
}
