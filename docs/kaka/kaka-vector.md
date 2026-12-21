# 咔咔矢量素材

[kaka.svg](../../assets/kaka.svg) 从当前 Workspace 咔咔的 [绘制代码](../../assets/pet/workspace-pet-rig.js) 提取，用作工作台、网页图标、官网与 README 的矢量素材。

- 默认站姿、睁眼、青色耳机灯；沿用静止模式的姿态与灯光强度。
- 透明背景，`viewBox="0 0 200 200"`，支持任意尺寸缩放。
- 由路径、椭圆、圆角矩形和渐变组成，不含位图、脚本、字体或外部资源依赖。
- 身体与头部分为 `kaka-body`、`kaka-head` 两组，可在矢量编辑器中继续编辑。

重新从当前代码导出：

```powershell
node scripts/export-kaka-svg.mjs
```

导出脚本直接调用原有的身体、头部绘制方法，并将几何图形和渐变记录为 SVG。文件注释保存了源码路径和 SHA-256，便于核对来源。导出同步更新官网的 `site/assets/kaka.svg` 和 512px 透明 PNG。网页和 PWA manifest 使用透明 SVG，Web 构建按目标尺寸生成透明的 PNG、ICO 和 Apple touch 图标。运行中的咔咔仍沿用原有 Canvas 动画。
