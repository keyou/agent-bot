import fs from "node:fs";
import path from "node:path";
import { safeStorage } from "electron";
import { z } from "zod";
import { digest } from "./ProfileCloud.js";
import { write } from "./storage.js";
const tools = z
  .array(
    z.union([
      z.enum(["theme", "files", "background", "weather", "pet", "network", "wishes"]),
      z
        .string()
        .regex(/^quota:.+$/u)
        .max(256),
    ]),
  )
  .max(256);
export const toolbarOrder = z
  .object({ pinned: tools, more: tools })
  .strict()
  .refine(({ pinned, more }) => {
    const all = [...pinned, ...more];
    return new Set(all).size === all.length;
  });
const settings = z.object({
  notifications: z.boolean().default(true),
  tray: z.boolean().default(true),
  toolbar: toolbarOrder.catch({ pinned: ["files"], more: [] }),
  width: z.number().int().min(620).max(16384).default(1260),
  height: z.number().int().min(480).max(16384).default(840),
  seen: z.array(z.string()).max(500).default([]),
});
export function preferences(folder: string) {
  const file = path.join(folder, "preferences.json");
  let prefs: z.infer<typeof settings>;
  try {
    prefs = settings.parse(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    prefs = settings.parse({});
  }
  return {
    prefs,
    save() {
      write(file, JSON.stringify(prefs));
    },
  };
}
export function credentials(folder: string, origin: string) {
  const file = path.join(folder, "login-" + digest(origin));
  const secure = () =>
    safeStorage.isEncryptionAvailable() &&
    (process.platform !== "linux" || !["basic_text", "unknown"].includes(safeStorage.getSelectedStorageBackend()));
  return {
    read() {
      try {
        if (secure() && fs.existsSync(file)) return safeStorage.decryptString(fs.readFileSync(file));
      } catch {
        /* Locked credentials require interactive sign-in. */
      }
    },
    write(value?: string) {
      try {
        if (!value || !secure()) fs.rmSync(file, { force: true });
        else write(file, safeStorage.encryptString(value));
      } catch {
        process.emitWarning("无法保存桌面凭据，仅本次运行可用");
      }
    },
  };
}
