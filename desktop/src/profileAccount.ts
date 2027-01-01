import type { Cloud } from "./ProfileCloud.js";
import { deviceSession, type HostState } from "./registration.js";
import type { Target } from "./targets.js";

// The Profile owns the signed-in identity. A browser grant authorizes access to other devices.
export class ProfileAccount {
  private state?: HostState;
  private target?: Target;
  private revision = 0;
  private verified?: string;
  constructor(private cloud: Cloud) {}

  get signedIn() {
    return !!this.state?.signedIn || this.remoteAccess;
  }
  get remoteAccess() {
    return (
      this.cloud.signedIn &&
      (!this.state?.enabled || (!!this.verified && this.cloud.account?.accountId === this.verified))
    );
  }
  get display() {
    const local = this.state?.signedIn ? this.state.account : undefined;
    const online = this.remoteAccess ? this.cloud.account?.account : undefined;
    return {
      signedIn: this.signedIn,
      localAccount: !!this.state?.signedIn,
      accountName: online?.name ?? local?.name,
      accountAvatar: online?.avatar ?? local?.avatar ?? undefined,
    };
  }

  async sync(target: Target, authorizing = false) {
    const revision = ++this.revision;
    const session = await deviceSession(target);
    const state = await session.read();
    if (revision !== this.revision) return;
    this.target = target;
    this.state = state;
    this.verified = undefined;
    if (!state.enabled || !this.cloud.signedIn) return;
    const identity = this.cloud.account ?? (await this.cloud.status());
    if (revision !== this.revision) return;
    let matches = state.signedIn && (!state.account || state.account.origin === this.cloud.origin);
    if (matches) {
      // Older hosts expose only their Profile ID, which must belong to this user's device list.
      matches = state.accountId
        ? state.accountId === identity.accountId
        : (await this.cloud.devices()).some((d) => d.profileId === target.localProfileId);
    }
    if (revision !== this.revision) return;
    if (matches) {
      this.verified = identity.accountId;
      return;
    }
    if (state.pending && !authorizing) return;
    await this.cloud.logout().catch(() => undefined);
    if (authorizing) throw new Error("浏览器账号与本机服务不一致，请使用本机已登录的账号授权。");
  }

  async logout() {
    ++this.revision;
    if (this.target && this.state?.signedIn) {
      const session = await deviceSession(this.target);
      const status = await session.read();
      if (status.signedIn && status.accountId !== this.state.accountId)
        throw new Error("本机登录账号已更换，请刷新后重试。");
      if (status.signedIn) await session.request("/device-login", "logout", (await session.csrf()).csrf);
    }
    this.state = undefined;
    this.verified = undefined;
    this.cloud.reload();
    if(this.cloud.signedIn)await this.cloud.logout();
  }
}
