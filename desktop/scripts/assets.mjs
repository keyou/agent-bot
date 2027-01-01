import fs from "node:fs";
import * as icons from "lucide";
const source = "../dist/web";
if (!fs.existsSync(source + "/workspace.html")) throw new Error("Run npm run build:web in the repository first.");
fs.rmSync("resources/web", { recursive: true, force: true });
fs.mkdirSync("resources/web/assets", { recursive: true });
for (const page of ["workspace", "workspace-terminal", "viewer", "turn-preview"])
  fs.copyFileSync(source + "/" + page + ".html", "resources/web/" + page + ".html");
for (const name of fs.readdirSync(source + "/assets")) {
  if (!/^(cloud|admin)\.|\.map$/.test(name))
    fs.copyFileSync(source + "/assets/" + name, "resources/web/assets/" + name);
}
fs.cpSync("ui", "resources/web", { recursive: true });
const page = "resources/web/workspace.html";
const html = fs.readFileSync(page, "utf8");
if (!html.includes("</head>")) throw Error("Missing Workspace document head");
fs.writeFileSync(
  page,
  html.replace(
    "</head>",
    `  <link rel="stylesheet" href="/assets/titlebar.css">
  <script type="module" src="/assets/titlebar.js"></script>
</head>`,
  ),
);
for(const name of ["workspace","workspace-terminal","viewer","turn-preview"]){
 const file="resources/web/"+name+".html";
 fs.writeFileSync(file,fs.readFileSync(file,"utf8").replaceAll("../assets/","/assets/").replaceAll("./assets/","/assets/").replace('id="page-bootstrap"','id="page-bootstrap" data-native'));
}
const glyphs = {};
for (const name of [
  "Menu",
  "ChevronLeft",
  "ChevronRight",
  "Search",
  "Minus",
  "Square",
  "Copy",
  "X",
  "SquarePen",
  "TerminalSquare",
  "PanelRight",
  "PanelLeft",
  "Pencil",
  "Eye",
  "AppWindow",
  "SlidersHorizontal",
  "User",
  "LogOut",
  "Check",
  "Undo",
  "Redo",
  "Scissors",
  "Clipboard",
  "ListChecks",
  "Maximize",
  "Minimize",
  "ZoomIn",
  "ZoomOut",
  "Scan",
  "Ellipsis",
  "Star",
  "PawPrint",
  "Bell",
  "Monitor",
  "Power",
  "RefreshCw",
  "ExternalLink",
  "Settings",
  "Moon",
  "Sun",
  "LoaderCircle",
  "LogIn",
  "Keyboard",
]) {
  if (!icons[name]) throw Error("Missing desktop icon " + name);
  glyphs[name] = icons[name];
}
fs.writeFileSync("resources/web/assets/title-icons.js", "export default " + JSON.stringify(glyphs));
fs.copyFileSync(source + "/assets/app-icon-1024.png", "resources/icon.png");
