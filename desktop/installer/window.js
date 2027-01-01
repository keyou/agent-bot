"use strict";
const $ = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
const post = (action, values = {}) => window.chrome.webview.postMessage({ action, ...values });
const box = $("folder-input");
const theme = matchMedia("(prefers-color-scheme: light)");
function applyTheme() {
  document.documentElement.dataset.theme = theme.matches ? "light" : "dark";
}
applyTheme();
theme.addEventListener("change", applyTheme);

const tips = all(".tip-copy article");
const examples = all(".examples .example");
const tipArea = document.querySelector(".tip-copy");
const pager = $("pager");
const tipInterval = 5000;
const controls = document.querySelector(".tip-controls");
let timer, tipIndex = 0;

function showTip(index, manual = false) {
  tipIndex = (index + tips.length) % tips.length;
  clearTimeout(timer);
  if ($("window").dataset.view === "installing" && !manual)
    timer = setTimeout(() => showTip(tipIndex + 1), tipInterval);
  tipArea.setAttribute("aria-live",manual ? "polite" : "off");
  tips.forEach((tip,i) => {
    tip.setAttribute("aria-hidden",String(i!==tipIndex));
    examples[i].setAttribute("aria-hidden",String(i!==tipIndex));
    pager.children[i].setAttribute("aria-pressed",String(i===tipIndex));
  });
}
tips.forEach((tip,i) => {
  const button = document.createElement("button");
  button.title = tip.querySelector("h3").textContent;
  button.setAttribute("aria-label","第 " + (i+1) + " 条技巧，" + button.title);
  button.onclick = () => showTip(i,true);
  pager.append(button);
});
$("previous-tip").onclick = () => showTip(tipIndex-1,true);
$("next-tip").onclick = () => showTip(tipIndex+1,true);
controls.onkeydown = event => {
  if (!["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) return;
  event.preventDefault();
  const index = { ArrowLeft:tipIndex-1, ArrowRight:tipIndex+1, Home:0, End:tips.length-1 };
  showTip(index[event.key],true);
  pager.children[tipIndex].focus();
};

function page(name) {
  $("window").dataset.view = name;
  for (const panel of all(".view")) panel.hidden = panel.id !== name;
  $("features").hidden = name !== "installing" && name !== "complete";
  clearTimeout(timer);
  if (name === "installing") showTip(0);
  if (name === "options") checkPath();
}
function checkPath() {
  post("check", { path: box.value });
}
function progress(value, phase) {
  $("phase").textContent = phase;
  $("percent").textContent = value + "%";
  $("fill").style.transform = "scaleX(" + value / 100 + ")";
  $("fill").parentElement.setAttribute("aria-valuenow", String(value));
}
function initialize(state) {
  $("version").textContent = "v" + state.version;
  $("edition").textContent = state.complete ? "一体化版" : "客户端版";
  const upgrade = Boolean(state.previous);
  const hasData = upgrade || state.profile;
  const hint = upgrade ? "已安装 v" + state.previous + "，将保留任务和设置"
    : state.profile ? "已检测到本机配置，将共用现有任务和设置"
    : state.complete ? "包含桌面客户端和本机服务" : "连接已有的本机服务或远程设备";
  $("detected").lastElementChild.textContent = hint;
  $("detected").classList.toggle("plain", !hasData);
  $("detected").querySelector("use").setAttribute("href", hasData ? "#check" : "#info");
  $("finish-copy").textContent = hasData ? "已保留本机已有的任务和设置。"
    : state.complete ? "可以设置本机服务或登录远程设备。" : "可以连接本机服务或登录远程设备。";
  $("finish-type").textContent = upgrade ? "升级完成" : "安装完成";
  $("install-title").textContent = upgrade ? "正在升级" : "正在安装";
  for (const button of all("[data-install]")) button.textContent = upgrade ? "立即升级" : "立即安装";
  for (const button of all("[data-settings]")) button.textContent = upgrade ? "升级选项" : "安装选项";
  $("shortcut").checked = state.shortcut;
  $("login").checked = state.login;
  box.value = state.path;
  box.readOnly = upgrade;
  document.querySelector("[data-action=browse]").hidden = upgrade;
  page("home");
}
let debounce;
box.oninput = () => {
  clearTimeout(debounce);
  debounce = setTimeout(checkPath, 180);
};
box.onblur = () => { box.scrollLeft = 0 };
$("drag").onpointerdown = event => {
  if (event.button === 0) post("drag");
};
document.addEventListener("click", event => {
  const action = event.target.closest("button[data-action]")?.dataset.action;
  if (!action) return;
  switch (action) {
    case "begin":
    case "retry":
      clearTimeout(debounce);
      progress(0, "正在检查安装环境");
      page("installing");
      post("install", { path: box.value, shortcut: $("shortcut").checked, login: $("login").checked });
      break;
    case "options": page("options"); break;
    case "back": page("home"); break;
    case "browse": post("browse", { path: box.value }); break;
    default: post(action);
  }
});
document.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  if (!$("options").hidden) page("home");
  else if ($("installing").hidden) post("close");
});
window.chrome.webview.addEventListener("message", ({data}) => {
  switch (data.type) {
    case "ready": initialize(data); break;
    case "folder":
      box.value = data.path;
      checkPath();
      break;
    case "check":
      if (data.path !== box.value) return;
      $("path-hint").textContent = data.hint;
      $("path-hint").classList.toggle("invalid", !data.valid);
      box.setAttribute("aria-invalid", String(!data.valid));
      box.title = box.value;
      break;
    case "progress": progress(data.percent, data.phase); break;
    case "error":
      $("error-title").textContent = data.title;
      $("error-copy").textContent = data.detail;
      page("error");
      break;
    case "complete":
      progress(100, "已完成");
      if (data.warning) $("finish-copy").textContent = data.warning;
      page("complete");
      break;
  }
});
for (const [x,y,delay] of [[57,82,1],[70,35,3],[51,68,6],[60,47,4],[55,53,2],[65,74,5],[94,68,7]]) {
  const spark = document.createElement("i");
  spark.style.cssText = "left:"+x+"%;top:"+y+"%;animation-delay:-"+delay+"s";
  document.querySelector(".fireflies").append(spark);
}

const logo = "data:image/svg+xml;base64,__KAKA__";
for (const img of document.querySelectorAll("[data-logo]")) img.src = logo;
for (const avatar of document.querySelectorAll("[data-avatar]")) avatar.setAttribute("href",logo);

document.getElementById("feishu-icon").setAttribute("href","data:image/png;base64,__FEISHU__");
document.getElementById("night").src = "data:image/webp;base64,__NIGHT__";
document.getElementById("day").src = "data:image/webp;base64,__DAY__";

post("ready");
