# Workspace 桌宠扩展指南

[生活模拟和存档](agentbot-pet-life.md) 说明长期行为和数据边界。浏览器负责测量实时台面，播放动作和处理碰撞。

桌宠每次准备表演时，先在当前视口发现图标、文字和可移动的按钮，再按空间、遮挡、最近互动和性格选择玩法。比如同一颗星星放在顶部时可以挂秋千，放在中间也能用钓竿钓起来。踢出图标、在手指上旋转、抛接和放回是可以单独复用的动作。图标归位之后，它可以换个落点、吃点东西，或在原处休息。

## 模块分工

新增作品时，在 `piece.js` 定义名称、缩略图和各阶段画法，`shelf.js` 统一处理空位、滚动、拖放和动物的活动范围。长期生长和收纳交给服务端的 `Decor.ts`，浏览器动画只消费状态。

动物可以从其他作品前面走过。经过时鼠标仍能操作原作品。文字和控件始终占用空间，动物要在空位停下休息。

| 文件（assets/pet/） | 负责的内容 |
| --- | --- |
| workspace-pet.js | 输入、通知、活跃程度、拖放、生命周期、唯一的动画时钟 |
| workspace-pet-stage.js | 读取真实文字行和控件，提供可重新测量的落点、边界和可借用元素 |
| terrain.js | 把可见元素映射成台面和通路，重新定位种植与建造的落点 |
| physics.js | 重力、抛物线、台面碰撞、风力和角色局部遮挡 |
| workshop.js | 组合抓取、使用、归还等动作，绘制工坊制品与植物，向本地服务报告动作结果 |
| workspace-pet-behavior.js | 注册表、角色偏好、体力与饥饿、目标选择、动作编排和状态校验 |
| workspace-pet-shows.js | 对当前动作采样，绘制轨迹和特效，借还页面图标 |
| workspace-pet-letters.js | 按字素测量文字，处理顶字、撞字、方块和数字滚动 |
| workspace-pet-games.js | 输入框冲浪、图标垂钓、秋千和按钮互动 |
| workspace-pet-effects.js | 局部特效画布、可叠加的 CSS 和 SVG 滤镜 |
| workspace-pet-rig.js | 身体关节、眼神、手指和基本姿态 |
| workspace-pet-wardrobe.js | 按头部、躯干和手部坐标绘制服饰与食物 |
| workspace-pet-world.js | 环境场景选择、落点、施法和观察动作，以及共享画布的生命周期 |
| workspace-pet-weather.js | 风、云、雾、降水、闪电、积雪及融雪 |
| workspace-pet-garden.js | 花、果树和圣诞树的生长、物候及装饰 |
| workspace-pet-winter.js | 驯鹿、雪橇及降落伞礼物 |

## 加一个玩法

下面的例子让桌宠去终端标题栏巡视。把注册代码加到内置资源中，在桌宠初始化前加载。注册表只接受工作台随包提供的代码。涉及材料或存档时，参照[本地动作组合](pet-world.md#本地动作组合)注册动作条件与结算方式。

```js
const pet = window.AgentBotPetBehavior;
pet.register('atom', 'inspect', {
  cost: .004,
  render(scene, { a, p, u }) {
    p.act = 'lens';
    p.lookX = Math.sin(2 * Math.PI * u);
    return a;
  },
});
pet.register('goal', 'patrol', {
  label: '巡视终端',
  when: stage => stage.shelves.some(ref => ref.kind === 'terminal'),
  site: stage => ({
    landing: stage.choose(stage.shelves.filter(ref => ref.kind === 'terminal')),
  }),
  compose(s) {
    s.move(s.plan.landing);
    s.add('inspect', s.range(1.2, 2.5));
  },
});
```

目标会自动进入超级活跃模式和点播菜单。没有可见终端时，两处都不会选到这个目标。需要新的落点类型时，调用 `window.AgentBotPetStage.registerSurface('desk', '.my-desk', { size: 42 })`。选择器限定在工作台内部，落点会跟随控件边缘移动。

## 组合规则

文件面板打开时，通用落点会先按区域分组，再在选中的区域里挑一个落点。预览和文件列表分开参与选择。游戏 `preview` 和 `files` 沿代码、Diff、文件名和目录名末尾的空白跳动。没有落脚空间的可见行也能提供文字和图标，分别从 `stage.scene.text` 和 `stage.artwork` 获取。滚动时保留原来的行，行移出视口后等滚动结束再定位。

使用 `AgentBotPetBehavior.interaction(id, rule)` 添加互动规则。`source(stage)` 提供候选，`accept(target, stage)` 判断空间和能力，`plan(target, stage)` 创建可重新测量的锚点，`compose(script)` 组合动作。图标玩法可直接复用 `workspace-pet-games.js` 中的 `toy`，传入站位计算函数。站位不可行时返回空值。新图标无需单独登记。超级活跃模式下，点击控件会让桌宠更关注点击位置附近的目标。

同类游戏设置相同的 `family`，例如 `icon` 或 `text`。每个候选目标提供 `kind`、实际按钮或文字行 `owner`、区域 `region`、当前边界 `rect` 和图案或字串 `key`。规划器用 `brain.interest(choices)` 降低目标刚被借过的游戏的自动播放概率，用 `brain.target(choices)` 选出目标并作为 `plan.target` 返回。表演开始后才记录目标，打开菜单和编排失败都不占用次数。

每类互动优先避开最近 5 次使用的元素和内容。条件相同时先换区域，再从该区域优先挑最近 16 次没用过的图案或字串。记录只保留在当前页面内，元素使用弱引用。目标有限时仍可手动点播。

增加文件类玩法时，复用 `stage.preview` 和 `stage.files`，避免遍历整棵目录树或整份代码。舞台在每个区域最多探测 32 个屏幕位置。`filePoints` 只用于规划，播放时调用锚点的 `read()` 跟随页面。

- `goal` 的 `when` 判断场景是否可用，`weight` 按当前状态调节选择概率。设置 `gentle: true` 可让自然、调皮模式也选到这个目标。`extra` 可以在目标开始前或完成后插入短动作。
- `role` 声明常用的 `hat`、`body`、偏爱的目标和玩耍、进食、休息三组台词。完成三次活动后重新选择角色。体力、饥饿、最近的落点和活动只记录在当前页面内。取消的表演不消耗体力。
- `s.move(ref)` 从 `motion` 中选择可行路线。沿同一条边可以走、跑或滑行。短距离可以跳跃，向上可以借助钩索。跨越大落差时，`air` 提供飞行装备，`descent` 决定降落方式，`impact` 决定落地缓冲。新增降落装备应在 `air` 注册同名绘制器。
- `s.add(id, seconds, options)` 串接原子动作。默认从 `free` 开始并回到 `free`。`requires`、`leaves` 定义状态转换，`check` 验证装备。空中只能接巡航或降落，拿着图标时要先归还才能离开。自定义动作可使用 `s.choose` 和 `s.range` 编排随机参数。
- `prop` 可以复用已有的 `pose`，也可以实现 `draw(p)`。`food` 的绘制以手中食物的中心为原点，咀嚼和缩放由手部动作统一处理。角色绘制使用 200 × 200 设计坐标，场景位置使用 CSS 像素。
- 每帧只读取当前动作需要的锚点。`ref.read()` 返回 `{ x, y, size }` 或 `null`。落点被移除或滚出视口时中断并重新定位。移动图标时只借用不可交互的副本，原按钮保留布局与点击区域。不能触发控件点击、移动原节点或修改任务数据。

## 给动作添加特效

在编排动作时指定滤镜顺序。例如，冲浪时先让相邻水滴融合，再给浪尖加上扰动，最后加一点蓝色光晕。

```js
s.add('surf', 2.4, { to: s.plan.landing, filters: ['merge', 'ripple', 'lagoon'] });
```

绘制器调用 `scene.effects.paint(left, top, width, height, ctx => { ... })`。坐标和主画布一致，矩形只需包住特效和留白。文字和机器人仍由主画布绘制，滤镜不会影响网页或按钮。相邻动作复用同一个滤镜数组时，共享同一组滤镜节点。离开特效动作或打断表演会移除画布和 SVG 定义。

用 `pet.register('filter', 'sunset', { css: 'hue-rotate(130deg) saturate(1.2)' })` 添加调色。复杂滤镜用 `build(filter)` 向独立的 SVG filter 节点写入滤镜基元。选定组合后再播放，避免逐帧更换滤镜。

文字动作设置 `letters: true`，通过 `plan.word` 提供当前可见的文字范围。`scene.letters` 在相邻动作间共享，只在 CSS 自定义高亮可用时临时隐藏原字形。原文节点始终保留。文字变动、选区出现或目标离开视口时，及时归还字形。图标动作设置 `borrow: true`，只操作 `scene.borrow` 创建的副本。

## 持续场景

在 `environment` 注册表添加节目，填写「四季与圣诞」菜单名、装扮和场地。自动出现由 `World.due()` 和 `choose()` 单独控制，按活跃程度决定冷却时间，当地日期和时间影响选择。手动点播可以跳过冷却。机器人到达落点后执行 `summon`，种子或星光落地时才调用一次 `launch()`。打断施法前的移动不会留下场景。

天气、植物和访客各保留一个实例，同类点播会替换旧实例。场景使用桌宠时钟和单个可穿透点击的画布，最后一层结束后释放。每层用 `draw(t, dt)` 接收经过的秒数和本帧步长。把形状、花色、树枝分布等随机参数留在实例中。每帧只更新运动，布局变化时通过 `ref.read()` 重新定位。植物与访客共享场地时使用同一个引用，保证调整栏宽后礼物仍落在树旁。

输入、输入法选字和输入框内滚动时保留当前动作和场景亮度。正文选区、对话框和任务提醒会让场景淡出，离开页面会暂停时钟。Esc、暂停、进入安静模式、系统减少动态效果、安全重启倒计时和销毁都会清理场景。验证时还要检查同尺寸连续点播、切换窄屏、积雪融化和植物枯萎后画布是否释放。

爪印菜单的「隐藏」按层控制显示。服务端保存 `hidePet` 和 `hidePieces`，背景与天气复用各自的强度设置。隐藏咔咔时停止角色表演，保留其他层的绘制和设置同步。隐藏作品时移除工作台上的作品和交互目标，保留摆放记录及家中预览。

## 检查

运行 `npm run pet:test`。增加新动作时，覆盖可用条件、前后状态、移动过程中目标消失和中断清理。用实际 Workspace 在桌面与窄屏分别检查关键帧，特别留意文字与控件遮挡、飞行装备是否完整、输入框边缘裁剪以及归还图标时的对齐。
