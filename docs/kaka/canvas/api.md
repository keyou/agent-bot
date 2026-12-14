# 咔咔 Canvas 试画 API

[注册](#注册) · [原生绘图](#原生绘图) · [动作与生命周期](#动作与生命周期) · [环境](#环境) · [状态与事件](#状态与事件) · [移动请求](#移动请求) · [绘图助手](#绘图助手) · [组合用法](#组合用法)

## 注册

| 接口 | 调用时机 | 返回值 |
|---|---|---|
| `Kaka.define({ type, name, use, draw })` | 文件加载时注册一次。预览按 `type` 索引，同类再次注册会覆盖旧定义 | 返回注册表，作品无需使用 |
| `draw(c, env, r, a)` | 宿主每帧调用，在 `c` 上直接绘制 | 忽略返回值 |

| 注册字段 | 类型 | 用途 |
|---|---|---|
| `type` | string | `animal`、`plant` 或 `object`，按任务指定 |
| `name` | string | 原创中文名，显示在预览下方 |
| `use` | string | 分类要求指定的饲料、产物或设施用途。预览只记录该值 |
| `draw` | function | 四个参数依次为原生画笔、环境、本帧要求、实例助手 |

### 最小可运行示例

演示注册、读取风速和绘制局部部件。下文代码片段均放在 `draw` 内。

```js
Kaka.define({
  type: "plant",
  name: "示例叶片",
  use: "plant",
  draw(c, env, r, a) {
    const sway = Math.sin(r.time * 2) * env.wind * 0.23
    a.at(128, 224, sway, () => {
      const green = a.linear(0, -140, 0, 0, "#b1ee99", "#196657")
      a.p("M0 0 Q-64 -64 0 -140 Q64 -64 0 0Z", green)
      a.line("M0 0 Q-6 -62 0 -129", "#eaffbd", 2)
    })
  }
});
```

## 原生绘图

`c` 是原生 `CanvasRenderingContext2D`，可直接使用完整 Canvas 2D API。下表列出常用操作。

| 目的 | 示例 | 注意事项 |
|---|---|---|
| 曲线 | `c.beginPath()`、`c.moveTo(12, 50)`、`c.bezierCurveTo(38, 12, 65, 95, 90, 50)`、`c.stroke()` | 每条独立路径先调用 `beginPath()` |
| 渐变 | `const g = c.createLinearGradient(0, 0, 0, 128)`、`g.addColorStop(0.3, "#fac")` | 自定义色标位置，再将 `g` 传给 `c.fillStyle` 或助手 |
| 局部变换 | `c.translate(128, 128)`、`c.rotate(Math.PI / 6)` | 用 `c.save()` 和 `c.restore()` 配对 |
| 裁剪与混合 | `c.clip(path)`、`c.globalCompositeOperation = "screen"`、`c.filter = "blur(2px)"` | 限定在局部，及时恢复状态 |
| 缓存纹理 | `a.state.tile ??= new OffscreenCanvas(64, 64)`、`c.drawImage(a.state.tile, 32, 32)` | 只缓存本实例复用的图层 |
| 像素读取 | `c.getImageData(0, 0, 1, 1)` | 像素操作使用实际位图坐标，别把逻辑尺寸当成位图尺寸 |

- 逻辑画布为 **256 × 256**，左上角为原点，向右、向下为正，脚底中心为 `(128, 224)`。角度单位为弧度。
- 宿主清空画布并负责缩放、镜像、跳跃位移和地面投影。作品保持透明底，按面向右侧的局部坐标绘制。保留宿主设置的画布尺寸和初始变换。
- 动画由宿主逐帧驱动。只使用输入和本地绘制能力，不访问页面、文件或网络，不另开计时器。

## 动作与生命周期

| `r` 字段 | 类型与单位 | 用法 |
|---|---|---|
| `time` | number，秒 | 连续动画时间。`Math.sin(r.time * Math.PI)` 每两秒一周期 |
| `age` | number，小时 | 当前生命年龄。预览动物 0–48，植物和设施 0–24 |
| `stage` | string | 当前阶段，见下表 |
| `phase` | number，0–1 | 当前阶段内进度。换阶段后从 0 开始，拖动时可倒退或跳过阶段 |
| `growth` | number，0–1 | 整体生长程度，可用于调整比例 |
| `wear` | number，0–1 | 老化或磨损程度，可用于控制褪色、裂痕 |
| `action` | string | 当前动作，与阶段独立 |
| `hop` | number，0–1 | 跳跃高度比例。用于收腿、伸展，宿主负责升降 |
| `feeding` | boolean | 是否正在投喂 |
| `offer` | number，0–1 | 一次投喂的进度，可驱动接住、咬下、吞咽 |
| `food` | string | 食物种类。预览传 `fruit`，结合 `feeding` 判断是否绘制 |
| `facing` | 1 或 −1 | 1 向右，−1 向左。用 `env.kakaDx * r.facing` 换算局部左右 |

| `type` | `stage` 顺序 | `action` |
|---|---|---|
| `animal` | `young → adult → old → rest` | `idle`、`walk`、`jump`、`eat`、`sleep` |
| `plant` | `root → sprout → flower → fruit → wilt → fall` | `idle`、`bloom`、`drop` |
| `object` | `new → used → worn` | `idle`、`use`。预览面板持续传 `use` |

**任意帧可进入。** 用 `stage` 和 `phase` 直接求当前形态。上阶段末帧与下阶段首帧应衔接。持续摆动用 `time`，不要靠逐帧计数恢复年龄。

## 环境

| `env` 字段 | 类型与单位 | 用法 |
|---|---|---|
| `sky` | string | `sun`、`cloud`、`rain`、`snow`。预览中的起风与夜晚都可能为 `cloud` |
| `sun`、`rain`、`snow` | boolean | 日照、降雨、降雪，分别控制反光、水滴、积雪 |
| `night` | boolean | 是否夜间。按此值控制灯光，阴天也可能是白天 |
| `wind` | number，0–1 | 风力大小，无方向信息 |
| `temperature` | number，°C | 环境温度 |
| `hour`、`minute` | number，小时、分钟 | 宿主时钟。试画页按天气预设模拟时间 |
| `terrain` | string | 地形，试画页为 `grass` |
| `x`、`y` | number | 制品脚底中心在舞台上的位置，使用舞台逻辑单位 |
| `hover` | boolean | 预览中鼠标位于制品中心附近 |
| `kakaPresent` | boolean | 是否有可感知的咔咔。预览由鼠标或投喂动作模拟 |
| `kakaX`、`kakaY` | number 或 undefined | 咔咔在舞台上的绝对坐标，缺席时为 undefined |
| `kakaDx`、`kakaDy` | number | 相对制品中心的有符号偏移，左负右正、上负下正。试画页的中心为 `(x, y - 112)` |
| `kakaDistance` | number | 舞台上的直线距离。缺席时为 `Infinity`，此时两个相对偏移均为 0 |
| `kakaState` | string | `away`、`walk`、`approach` 或 `feed` |

## 状态与事件

| 接口 | 返回值或类型 | 行为与示例 |
|---|---|---|
| `a.state` | object | 每个实例独享，跨帧保留。`a.state.angle ??= 0` |
| `a.dt` | number，秒 | 首帧为 0，每帧限制在 0–0.1。`a.state.angle += a.dt * env.wind` |
| `a.sense(key)` | 对应字段值或 undefined | `a.sense("wind")` 与 `env.wind` 等价 |
| `a.near(kind, radius)` | boolean | `a.near("kaka", 90)` 检查距离严格小于 90。当前只提供咔咔的距离 |
| `a.on(event, seconds, fn)` | void | **每帧调用**。事件发生后在指定正秒数内执行 `fn(u)`，`u` 从 0 到 1。再次触发重新计时 |
| `a.noise(i)` | number，0 到 1，不含 1 | 数字索引相同则取值相同。`a.noise(4)` 可固定一片叶子的纹理 |
| `a.smooth(lo, hi, x)` | number，0–1 | 区间两端平滑过渡并限幅。`a.smooth(0.2, 0.8, r.phase)`。两端必须不同 |

| 事件名 | 触发依据 |
|---|---|
| `arrival` | `kakaPresent` 变为 true，离开时取消窗口 |
| `kakaPosition` | `kakaX` 或 `kakaY` 改变，包括出现与离开 |
| `kakaState`、`hover`、`feeding` | 相应状态改变，包括从 true 变为 false |
| `weather` | `sky` 改变。仅改变风力或昼夜时用各自事件 |
| `wind`、`night`、`terrain` | 对应环境字段改变 |
| `stage`、`action` | 对应请求字段改变 |

首帧也会检测到初始值。只在开始投喂时响应，可在 `a.on("feeding", …)` 内检查 `r.feeding`。要等待一次动作真正结束，请检查当前状态，回调不保证恰好采到 `u = 1`。

## 移动请求

| 接口 | 返回值 | 写入本帧的意愿 |
|---|---|---|
| `a.face(dx)` | void | 非零时写入 `facing`，取 −1 或 1 |
| `a.walk(dx)` | void | 有限数值限幅到 −1…1，写入 `walk` |
| `a.jump()` | void | 写入 `jump: true` |

宿主调用 `Kaka.create(type, ctx)` 一次获得渲染函数。每帧 `render(env, r)` 返回本帧意愿对象。当前试画页由面板控制位置和方向，未执行这些移动请求。绘制姿态以实际传入的 `r` 为准。

请求示例中，咔咔在左侧 120 个单位处时，宿主会收到 `{ facing: -1, walk: -1 }`。已经靠近或正在进食时停止追随。

```js
if (env.kakaPresent && !r.feeding && r.action !== "sleep") {
  a.face(env.kakaDx)
  a.walk(Math.abs(env.kakaDx) > 48 ? env.kakaDx / 120 : 0)
}
```

## 绘图助手

路径参数 `d` 接受 SVG 路径字符串或 `Path2D`。填充和描边可用 CSS 颜色、`CanvasGradient` 或 `CanvasPattern`，传 `null` 跳过对应操作。回调在当前帧同步执行。

| 签名 | 返回值 | 作用 |
|---|---|---|
| `a.path(d)` | Path2D | 解析并复用路径，将返回值视为只读 |
| `a.p(d, fill, stroke = null, width = 1)` | void | 先填充，再描边 |
| `a.line(d, stroke, width = 1)` | void | 仅描边，`width ≤ 0` 跳过描边 |
| `a.oval(x, y, rx, ry, fill, stroke = null, width = 1, angle = 0)` | void | 以中心、两个非负半径和弧度绘制椭圆 |
| `a.linear(x1, y1, x2, y2, ...colors)` | CanvasGradient | 沿两点间的直线均匀分配色标 |
| `a.radial(x, y, radius, ...colors)` | CanvasGradient | 从中心向外均匀分配色标 |
| `a.glow(x, y, radius, color)` | void | 绘制局部光晕，建议传 `"#RRGGBBAA"` |
| `a.at(x, y, angle, fn, sx = 1, sy = sx)` | void | 平移、旋转、缩放，执行 `fn()` 后恢复画笔 |
| `a.alpha(value, fn)` | void | 在 `fn()` 内乘以限幅至 0–1 的透明度，结束后恢复 |
| `a.clip(d, fn)` | void | 在 `fn()` 内限制绘制区域，结束后恢复 |

## 组合用法

### 靠近时看向咔咔，投喂时靠近食物

```js
const near = a.near("kaka", 105)
const side = Math.sign(env.kakaDx * r.facing)
const look = near ? side * 3 : 0
const dip = r.feeding ? 6 * Math.sin(Math.PI * r.offer) : 0
a.oval(145 + look, 103 + dip, 4, 6, "#203346")
a.on("arrival", 0.6, u => {
  a.alpha(1 - u, () => a.glow(145 + look, 100 + dip, 9, "#ffe78096"))
})
```

### 按生长阶段展开叶片

```js
const growth = r.stage === "root" ? 0
  : r.stage === "sprout" ? a.smooth(0, 1, r.phase) : 1
if (growth > 0) {
  const tilt = 0.08 * Math.sin(r.time * 2) * env.wind + (env.snow ? 0.18 : 0)
  a.at(128, 222, tilt, () => {
    a.p("M0 0 Q-52 -80 6 -135 Q62 -64 0 0Z", "#31967d")
  }, growth)
}
```

### 风轮惯性与昼夜光照

```js
const state = a.state
state.speed ??= 0
state.angle ??= 0
state.speed += (env.wind * 3 - state.speed) * (1 - Math.exp(-a.dt * 2))
state.angle = (state.angle + state.speed * a.dt) % (Math.PI * 2)
a.at(128, 106, state.angle, () => {
  for (let i = 0; i < 4; i++) {
    c.rotate(Math.PI / 2)
    a.p("M0 -4 L-11 -65 Q15 -79 0 -4Z", "#e8ac68")
  }
})
const glass = a.path("M111 202 V171 Q128 147 145 171 V202Z")
if (env.night) a.glow(128, 183, 46, "#ffb145aa")
a.clip(glass, () => {
  c.fillStyle = a.radial(128, 183, 30, env.night ? "#fffacc" : "#a6dae0", "#a56847")
  c.fillRect(108, 154, 40, 51)
})
```
