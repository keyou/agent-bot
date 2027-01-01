import fs from "node:fs";
import path from "node:path";

export function write(file: string, value: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file + ".tmp", value, { mode: 0o600 });
  fs.renameSync(file + ".tmp", file);
}
