import { element, icon } from "./title-menu.js";

async function runningTerminals() {
  const frames = [...document.querySelectorAll("iframe.workspace-terminal-frame")];
  const states = await Promise.allSettled(
    frames.map(async (frame) => {
      const running = await frame.contentWindow?.agentbotTerminalCommandRunning?.();
      return frame.isConnected && running === true;
    }),
  );
  return states.filter((s) => s.status === "fulfilled" && s.value).length;
}

function confirmDisconnect({ count, install }) {
  const dialog = element("dialog", "dt-exit");
  dialog.setAttribute("aria-labelledby", "dt-exit-title");
  dialog.setAttribute("aria-describedby", "dt-exit-description");
  const mark = element("div", "dt-exit-icon");
  mark.append(icon("TerminalSquare"));
  const title = element("h2", "", count === 1 ? "终端中有命令正在运行" : count + " 个终端中有命令正在运行");
  title.id = "dt-exit-title";
  const description = element(
    "p",
    "",
    (install ? "安装并重启" : "退出 Workspace ") + "会断开终端连接，正在执行的命令可能会中断。",
  );
  description.id = "dt-exit-description";
  const back = element("button", "dt-exit-back", "返回工作台");
  back.autofocus = true;
  const leave = element("button", "dt-exit-leave", install ? "安装并重启" : "仍然退出");
  const actions = element("div", "dt-exit-actions");
  actions.append(back, leave);
  const body = element("div", "dt-exit-body");
  body.append(title, description);
  dialog.append(mark, body, actions);
  document.body.append(dialog);
  return new Promise((resolve) => {
    const finish = (confirmed) => {
      dialog.close();
      dialog.remove();
      resolve(confirmed);
    };
    back.onclick = () => finish(false);
    leave.onclick = () => finish(true);
    dialog.oncancel = (event) => {
      event.preventDefault();
      finish(false);
    };
    dialog.showModal();
    back.focus({ preventScroll: true });
  });
}

async function flushDrafts(api, session) {
  let selected;
  if (session?.csrf) {
    const draft = session.newDraft;
    const task = draft?.id ?? session.task?.id;
    if (draft && !draft.sending) {
      draft.text = session.input.value;
      session.saveNewTaskDraft();
    }
    if (
      task &&
      !draft?.ephemeral &&
      !task.startsWith("sess_tmp_") &&
      (session.input?.value || session.images(task).length)
    ) {
      selected = draft ? draft.sourceTask : task;
      if (selected?.startsWith("sess_tmp_")) selected = undefined;
    }
    if (!(await session.draftFiles.flushDesktop())) return false;
  }
  await api.saveDrafts(selected);
  return true;
}

export async function handleExit(api, event, workspace) {
  let result = false;
  try {
    switch (event.type) {
      case "exit-check":
        result = await runningTerminals();
        break;
      case "exit-confirm":
        result = await confirmDisconnect(event);
        break;
      case "exit-save":
        result = await flushDrafts(api, workspace?.sessions);
        break;
    }
  } catch (error) {
    console.warn("Workspace 退出检查失败", error);
  } finally {
    api.exitReply({ id: event.id, result });
  }
}
