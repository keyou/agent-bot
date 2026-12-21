export function workspaceManifest(startUrl: string, scope: string) {
  return {
    id: startUrl,
    name: "AgentBot Workspace",
    short_name: "AgentBot",
    description: "任务、对话、文件与终端工作台",
    lang: "zh-CN",
    start_url: startUrl,
    scope,
    display: "standalone",
    background_color: "#f4f6fa",
    theme_color: "#f4f6fa",
    icons: [
      { src: scope + "assets/kaka.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
      ...[48, 96, 128, 192, 256, 384, 512, 1024].map(size => ({
        src: scope + "assets/app-icon-" + size + ".png", sizes: size + "x" + size, type: "image/png", purpose: "any",
      })),
    ],
  };
}
