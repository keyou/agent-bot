const api = window.agentbotDesktop;
const get = (id) => document.getElementById(id);
const welcome = get("title").textContent,
  explanation = get("description").textContent;
let revision = 0,
  waiting = false;

function render(title, description, allowLogin = false) {
  get("title").textContent = title;
  get("description").textContent = description;
  get("actions").hidden = !allowLogin;
  get("retry").hidden = true;
  get("back").hidden = true;
  get("remote").hidden = true;
  get("remote").replaceChildren();
  get("status").textContent = "";
}
function promptLogin() {
  waiting = false;
  render(welcome, explanation, true);
  get("login").textContent = "登录";
}
function reason(error) {
  return error.message.replace(/^Error invoking remote method 'desktop': (?:Error: )?/, "");
}
async function enter(skip = false) {
  const id = ++revision;
  get("retry").onclick = () => enter(skip);
  waiting = false;
  render("正在打开工作台", "正在连接这台电脑…");
  try {
    const result = await api.enter(skip);
    if (id !== revision) return;
    if (result.login) return promptLogin();
    if (!result.error) return;
    render(result.online?.length ? "本机暂时无法使用" : "暂时无法打开工作台", result.error);
    get("retry").hidden = false;
    get("back").hidden = !result.allowLogin;
    for (const device of result.online || []) {
      const button = document.createElement("button");
      button.textContent = "打开 " + device.name;
      button.onclick = () => api.select(device.key, {}).catch((error) => (get("status").textContent = reason(error)));
      get("remote").append(button);
      get("remote").hidden = false;
    }
  } catch (error) {
    if (id !== revision) return;
    render("暂时无法打开工作台", reason(error));
    get("retry").hidden = false;
  }
}
get("login").onclick = async () => {
  if (waiting) {
    await api.cancel();
    return;
  }
  const id = ++revision;
  waiting = true;
  get("login").textContent = "取消登录";
  get("status").textContent = "请在系统浏览器中登录，完成后将自动进入工作台。";
  try {
    await api.login();
    if (id === revision) await enter();
  } catch (error) {
    if (id !== revision) return;
    promptLogin();
    get("status").textContent = reason(error);
  }
};
get("skip").onclick = () => enter(true);
get("back").onclick = promptLogin;
api.listen((command) => {
  if (command.type === "refresh" && !waiting) void enter();
});
void enter();
