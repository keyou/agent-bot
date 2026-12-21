const entry = document.currentScript?.getAttribute("src") || document.getElementById("workspace-script")?.getAttribute("src");
if (entry) __webpack_public_path__ = new URL("../", new URL(entry, window.location.href)).href;
