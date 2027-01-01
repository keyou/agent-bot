// Only the platform entry binds native globals. Ports are capabilities scoped by the shell.
export function createPlatform({ desktop, native, browserAccount } = {}) {
  const bridge = native || desktop;
  return Object.freeze({
    context: bridge?.context,
    targets:
      bridge &&
      Object.freeze({
        context: bridge.context,
        list: bridge.list,
        select: bridge.select,
        pairLan: bridge.pairLan,
        cancelPair: bridge.cancelPair,
        forgetLan: bridge.forgetLan,
        updateLanAddress:bridge.updateLanAddress,
        controls: bridge.controls,
        listen: bridge.listen,
        recent: bridge.recent,
        activity: bridge.activity,
        ready: bridge.ready,
        login: bridge.login,
        cancel: bridge.cancel,
      }),
    account: bridge?.session ? { session: () => bridge.session() } : browserAccount,
    profile: bridge && Object.freeze({
      context:bridge.context,
      manage:bridge.account,
      logout:bridge.logout,
    }),
    drafts:bridge?.draftChanged && Object.freeze({
      changed:bridge.draftChanged,
      readDraftFiles:bridge.readDraftFiles,
      writeDraftFiles:bridge.writeDraftFiles,
    }),
    customTitlebar:!!desktop,
    controls:bridge?.controls,
    openPort: bridge?.openPort,
    browser: bridge?.browser,
    refreshAccount: bridge?.refreshAccount || (desktop && (() => desktop.desktopAction("refresh-account"))),
  });
}
export const platform = createPlatform({
  desktop: globalThis.agentbotDesktop,
  native: globalThis.agentbotNative,
});
