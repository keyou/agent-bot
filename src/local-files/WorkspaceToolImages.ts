import path from "node:path";
import { z } from "zod";
import type { ToolState } from "../runtime/types.js";

export const imageEntry = z.string().min(1).max(4096).regex(/^[^\x00-\x1f\x7f]+$/u);
export const imageContentTypes: Record<string, string> = {
  ".bmp": "image/bmp", ".gif": "image/gif", ".ico": "image/x-icon", ".jpeg": "image/jpeg", ".jpg": "image/jpeg",
  ".png": "image/png", ".svg": "image/svg+xml", ".tif": "image/tiff", ".tiff": "image/tiff", ".webp": "image/webp",
};

export function isWorkspaceChatImagePath(file: string): boolean {
  return Object.hasOwn(imageContentTypes, path.extname(file).toLowerCase());
}

export function workspaceToolImagePaths({ kind, status, imagePath, command }:
  Partial<Pick<ToolState, "kind" | "status" | "imagePath" | "command">>): string[] {
  if (kind === "image_view" || kind === "image_generation") {
    const file = imagePath || (kind === "image_view" && /^view_image (.+)$/su.exec(command ?? "")?.[1]);
    return file && imageEntry.safeParse(file).success ? [file] : [];
  }
  if (kind !== "command" || status !== "completed" || !command?.startsWith("Read ")) return [];
  const reads = command.split(/\r?\n/u);
  if (!reads.every(line => line.startsWith("Read "))) return [];
  return [...new Set(reads.map(line => line.slice(5)).filter(file =>
    isWorkspaceChatImagePath(file) && imageEntry.safeParse(file).success))];
}
