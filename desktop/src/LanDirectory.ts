import { hostname } from "node:os";
import { z } from "zod";
import { LanConnection, pairComputer, pairedDevice, trustedTls, type PairedDevice } from "./LanClient.js";
import { credentials } from "./settings.js";
import { digest } from "./ProfileCloud.js";
import type { Target } from "./targets.js";

export class LanDirectory {
  private readonly vault: ReturnType<typeof credentials>;
  private readonly devices = new Map<string, PairedDevice>();
  private readonly sessions = new Map<string, LanConnection>();
  private readonly targets = new Map<string, Target>();
  constructor(folder: string, scope: string) {
    this.vault = credentials(folder, "lan:" + scope);
    const raw = this.vault.read();
    if (raw) {
      try {
        for (const item of z.array(pairedDevice).max(64).parse(JSON.parse(raw))) this.add(item);
      } catch {
        process.emitWarning("局域网配对记录不可用，请重新配对。");
      }
    }
  }
  private save() {
    this.vault.write(JSON.stringify([...this.devices.values()]));
  }
  private add(device: PairedDevice) {
    const key = digest(JSON.stringify(["lan", device.hostId, device.profileId, device.id]));
    const session = new LanConnection(device, () => this.save());
    const target: Target = {
      key,
      get name() {
        return new URL(device.origin).hostname;
      },
      detail: "局域网 · " + device.profileId.slice(0, 8),
      online: true,
      lan: true,
      get pairedOrigin() {
        return device.origin;
      },
      editableAddress: !!device.cert,
      prefix: "",
      access: async () => {
        if (this.devices.get(key) !== device) throw Error("当前配对已失效");
        return { origin: device.origin, token: await session.bearer(), tls: trustedTls(device) };
      },
    };
    this.sessions.set(key, session);
    this.devices.set(key, device);
    this.targets.set(key, target);
    return target;
  }
  all() {
    return this.targets.values();
  }
  async pair(link: string, notify: (id: string) => void, signal: AbortSignal) {
    if (this.devices.size >= 64) throw Error("请先移除不再使用的配对");
    const device = await pairComputer(link, hostname().slice(0, 80), notify, signal);
    signal.throwIfAborted();
    const target = this.add(device);
    this.save();
    return target;
  }
  async relocate(key: string, origin: string) {
    const session = this.sessions.get(key);
    if (!session) throw Error("未找到配对设备");
    await session.relocate(origin);
  }
  forget(key: string) {
    if (!this.devices.delete(key)) throw Error("未找到配对设备");
    this.sessions.delete(key);
    this.targets.delete(key);
    this.save();
  }
}
