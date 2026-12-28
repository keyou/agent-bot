import { defineConfig } from '@rsbuild/core';
import fs from 'node:fs';
import { buildAppIcons } from './scripts/build-app-icons.mjs';

export default defineConfig({
  plugins: [{ name: 'isolated-canvas-frame', setup(api) {
    api.onAfterBuild(async ({ stats }) => {
      if (stats?.hasErrors()) return;
      fs.mkdirSync('dist/web/assets', { recursive: true });
      const renderer = fs.readFileSync('docs/kaka/canvas/atelier.js', 'utf8') + fs.readFileSync('assets/pet/canvas-worker.js', 'utf8');
      const frame = fs.readFileSync('assets/pet/canvas-frame.js', 'utf8');
      fs.writeFileSync('dist/web/assets/kaka-canvas.html', '<!doctype html><meta charset="utf-8"><script id="renderer" type="text/plain">' + renderer + '</script><script>' + frame + '</script>');
      await buildAppIcons('dist/web/assets');
    });
  } }],
  source: { entry: { workspace: './web/workspace.js', preview: './web/preview.js', viewer: './web/viewer.js', 'turn-preview': './web/turn-preview.js', cloud: './web/cloud.js', admin: './web/admin.js', terminal: './web/terminal.js' } },
  output: {
    distPath: { root: 'dist/web', js: 'assets', css: 'assets', image: 'assets', font: 'assets' },
    filename: { js: '[name].js', css: '[name].css' },
    assetPrefix: 'auto',
    cleanDistPath: true,
    sourceMap: { js: false, css: false },
    copy: [
      { from: 'web/workspace-terminal.html', to: 'workspace-terminal.html' },
      { from: 'assets/kaka.svg', to: 'assets/kaka.svg' },
      { from: 'assets/maple-mono-OFL.txt', to: 'licenses/maple-mono.txt' },
      { from: 'node_modules/mermaid/dist/mermaid.min.js', to: 'assets/mermaid.js' },
      { from: 'node_modules/@zip.js/zip.js/dist/zip-native.min.js', to: 'assets/zip-reader.js' },
      { from: 'node_modules/@xterm/xterm/lib/xterm.js', to: 'assets/xterm.js' },
      { from: 'node_modules/@xterm/addon-fit/lib/addon-fit.js', to: 'assets/fit.js' },
      { from: 'node_modules/@xterm/xterm/css/xterm.css', to: 'assets/xterm.css' },
      ...['mermaid', 'katex', '@zip.js/zip.js', '@xterm/xterm', '@xterm/addon-fit'].map(name => ({
        from: 'node_modules/' + name + '/LICENSE', to: 'licenses/' + name.split('/').pop() + '.txt',
      })),
    ],
  },
  html: { template: ({ entryName }) => ['cloud', 'admin', 'terminal', 'viewer', 'turn-preview'].includes(entryName) ? './web/' + entryName + '.html' : './web/index.html', inject: false },
  performance: { chunkSplit: { strategy: 'all-in-one' } },
  tools: { rspack: { output: { chunkFilename: 'assets/[name].[contenthash:8].js' } } },
});
