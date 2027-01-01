import { contextBridge, ipcRenderer } from "electron";

if (process.isMainFrame && location.protocol === "agentbot-app:" && location.host === "workspace") {
  window.addEventListener("message",event=>{
    if(event.origin!==location.origin || event.data?.type!=="workspace-port" || event.ports.length!==1)return;
    const source=event.source as Window|null;
    if(!source)return;
    let child:string|undefined;
    if(source!==window){
      if(source.parent!==window||source.location.origin!==location.origin)return;
      child=source.location.pathname;
    }
    ipcRenderer.postMessage("workspace:port",{child,request:event.data.request},[event.ports[0]]);
  });
  const entry = ipcRenderer.sendSync("desktop:context");
  if (entry) {
    const { context, drafts } = entry;
    const freshKey = "agentbot-workspace-new-draft:desktop";
    const taskPrefix = "agentbot-workspace-draft:";
    if (drafts && !sessionStorage.getItem("desktop-drafts-restored")) {
      if (drafts.fresh) sessionStorage.setItem(freshKey, drafts.fresh);
      for (const [id, text] of drafts.tasks) sessionStorage.setItem(taskPrefix + id, JSON.stringify(text));
      sessionStorage.setItem("desktop-drafts-restored", "1");
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    function saveDrafts(selected?: string) {
      clearTimeout(timer);
      const tasks: [string, string][] = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (!key?.startsWith(taskPrefix)) continue;
        const text = JSON.parse(sessionStorage.getItem(key) || "null");
        if (typeof text === "string" && text) tasks.push([key.slice(taskPrefix.length), text]);
      }
      const fresh = sessionStorage.getItem(freshKey);
      return ipcRenderer.invoke("desktop", "saveDrafts", {
        tasks,
        fresh: fresh && fresh !== "null" ? fresh : undefined,
        selected,
      });
    }
    const call =
      (name: string) =>
      (...args: unknown[]) =>
        ipcRenderer.invoke("desktop", name, ...args);
    const send = (name: string) => (value?: unknown) => ipcRenderer.send("desktop:event", name, value);
    contextBridge.exposeInMainWorld("agentbotDesktop", {
      context,
      saveDrafts,
      draftChanged: () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          void saveDrafts().catch(() => console.warn("草稿暂未保存到本机"));
        }, 400);
      },
      readDraftFiles: call("readDraftFiles"),
      writeDraftFiles: call("writeDraftFiles"),
      windowAction: call("window"),
      desktopAction: call("desktopAction"),
      controls: (listener: (value: unknown) => void) => {
        const handler = (_: unknown, data: unknown) => listener(data);
        ipcRenderer.on("desktop:controls", handler);
        return () => ipcRenderer.off("desktop:controls", handler);
      },
      list: call("list"),
      session: call("session"),
      login: call("login"),
      cancel: call("cancel"),
      select: call("select"),
      pairLan:call("pairLan"), cancelPair:call("cancelPair"), forgetLan:call("forgetLan"),updateLanAddress:call("updateLanAddress"),
      account: call("account"),
      logout: call("logout"),
      enter: call("enter"),
      manage: call("manage"),
      ready: send("ready"),
      browser: send("browser"),
      exitReply: send("exitReply"),
      theme: send("theme"),
      recent: send("recent"),
      activity: send("activity"),
      listen: (listener: (value: unknown) => void) => {
        const handler = (_: unknown, data: unknown) => listener(data);
        ipcRenderer.on("desktop:command", handler);
        return () => ipcRenderer.off("desktop:command", handler);
      },
    });
  }
}
