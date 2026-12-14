# 咔咔的制品程序 v2

在 Workspace 的爪印菜单打开「设置」，勾选「用 App Server 创作新制品」。这会消耗已配置模型的额度，默认关闭。服务必须明确确认临时会话。点击小屋可以看材料、创作阶段、用时和当日次数，完成后可以直接拖放作品。

可以在开工前单独选择 Agent 和创作模型。「跟随默认」优先使用默认 Agent 对应的 App Server，若默认 Agent 是 ACP 则选第一个已配置的 App Server。模型列表取自所选 Agent 的默认 Provider。选择具体模型时会同时记住所属 Agent，切换 Agent 则重置为新 Agent 的默认模型。若之前选定的 Agent 已被移除，工坊暂停开工，重新选择后继续。设置保存在桌宠存档中，多个工作台窗口共用。开工后再切换只对下一件作品生效。

## 从备料到入库

咔咔白天在有焦点、能活动的工作台上轮流设计植物、动物和设施。先照料饥饿的动物，再考虑开工。缺材料时会尝试在页面上寻找材料或采收现有作物。每件成功作品消耗 16 点体力。

| 类别 | 原料 | 用途 | request.stage | request.action |
| --- | --- | --- | --- | --- |
| plant | 种子 × 2 | grass 青草、bed 蔬菜、plant 水果、herb 花草 | root、sprout、flower、fruit、wilt、fall | idle、bloom、drop |
| animal | 青草、木材 | 偏爱的食物 grass、bed、plant | young、adult、old、rest | idle、walk、jump、eat、sleep |
| object | 木材、石头 | shelter 增加恶劣天气下的饱腹时长、harvest 增加采收量 | new、used、worn | idle、use |

各窗口共用一个工坊。按服务器当地自然日最多启动 5 项创作，开工间隔至少 90 分钟。每项开工时先占用一个名额，包含首轮和最多两轮完善。每轮独立限时 20 分钟，一项创作最多调用模型 3 次，均会消耗模型额度。小屋会显示当前完善轮次、绘制阶段和本轮用时。每日活动按整件作品累计用时。

同一件作品的首轮和两轮完善共用一个临时对话。生成失败、图纸不合格、重名或图案重复时，咔咔在原对话中追加失败原因，尽量标明出错行、函数签名或缺失的阶段、动作和天气响应。原始要求和完整图纸已经在对话中，无需重复发送。超时后先中断当前轮，确认结束后再继续，若有未完成的草稿会附上片段。迟到的进度和结果会被忽略。若对话已丢失或无法确认上一轮停止，本次创作结束，保留材料。

创作期间暂停安排新活动。关闭创作或服务停止会中止当前任务，不再重试。入库时再次检查类别额度、原料和体力，图纸和生活进度在同一事务中保存。材料不足、体力不足、类别额度用尽或保存失败时不要求模型重画。只有成功入库才扣除材料和体力，失败或取消仍占用这一个创作名额。

工坊和其他来源共用类别额度。每天最多开始孵化 2 枚蛋、破壳 2 只动物、制造 1 件非生命道具。工坊跳过额度已满的类别，植物不占类别额度。动物的 48 小时周期包含 4 小时孵化和 8 小时成长。孵化期间统一绘制蛋，破壳后才播放图纸动作。植物和道具的周期为 24 小时。到期后自动回家，重新孵化计入额度。

工坊复用所选 Agent 的 App Server 进程，进程尚未运行时由 AgentBot 按需启动。每件作品使用独立的临时对话和临时目录。创作结束只退订该对话并清理目录，其他任务继续运行。

创作请求包含绘制规范、所需种类、天气类别和最近最多 12 个作品名称。对话使用只读沙箱，禁用网络和网页搜索，并要求模型不调用工具。生活和动画由本地程序驱动。实时坐标、画面内容和用户对话不作为生成提示发送。无需为每次互动调用模型。

## 接口

第一句调用 `define("animal", "桃耳绒貂", "plant")`，三个参数依次为类别、名字和用途。接着定义 `function frame(env, request) { ... }`。用四个独立的行注释 `// layers`、`// stages`、`// actions`、`// weather` 标记进度。每一帧重新绘制完整作品，阶段和动作名称要逐一覆盖，晴、雨、雪、风、夜晚都要有响应，至少订阅一类事件。

完整示例包括[桃耳绒貂](kaka-companion.js)和由临时任务生成的[绒铃蜜果](kaka-fruit.js)。下面这段代码放在动物的 frame 里，就能让它在咔咔走近时转身迎接，靠近后停住。递食时可以跟着食物的实际位置点头。

```js
if (!request.feeding && near("kaka", 110)) {
  face(env.kakaDx);
  walk(abs(env.kakaDx) > 38 ? env.kakaDx : 0);
}
on("arrival", 1.2, p => {
  star("#ffd16c", 22, 9 - 5 * p, 2 * (1 - p));
});
if (request.feeding && near("food", 12)) {
  oval("#693e50", 24, 20, 3, 1 + 2 * pulse(0.23));
}
```

### 感知

所有外界信息都来自宿主的本帧快照。直接读 `env.kakaSide` 和主动调用 `sense("kakaSide")` 取到相同的值。没有任何方法读取页面文本、文件、浏览器对象或网络。屏幕坐标以 CSS 像素为单位，右和下为正，偏移量以制品当前中心为原点，距离为直线距离。动物翻转只改变绘制方向。

| env 字段 | 含义 |
| --- | --- |
| date、clock、hour、minute、night | 咔咔所在时区的日期、时分、小时、分钟和昼夜状态 |
| sky、sun、rain、snow、wind、windSpeed、temperature | 当前场景的天气、晴雨雪开关、0 到 1 的风力、风速和气温。风速和温度在缺测时按 0 km/h 和 20°C 处理 |
| x、y、width、height、edge、hover、crowded | 自身中心、视口大小、距视口最近边缘的距离、悬停、96 像素内至少有两个邻居 |
| surface、terrain | 页面区域及地形。顶栏 roof、任务 hill、输入框 field、聊天 meadow、代码 cliff、文件树 forest、标签栏 bridge，其余 town |
| kakaPresent、kakaX、kakaY、kakaDx、kakaDy、kakaDistance、kakaSide | 咔咔是否在本页、中心坐标、相对位置、距离和方位 left、right、center、away |
| kakaState、kakaPose、kakaMoving、kakaEnergy、kakaStamina、kakaFood | 活动、身体姿态、是否移动、精力、体力、饱腹。活动包括 approach、feed、create、walk、sleep、away 和生活系统的其他动作 |
| foodDx、foodDy、foodDistance | 递食时食物相对自己的偏移和距离 |
| animalDx、animalDy、animalDistance | 最近的另一只可见动物。plant 和 object 使用相同的三个后缀 |

`near("kaka", 80)` 判断 80 像素内有无目标。还支持 food、animal、plant、object。目标缺席时距离为 1000000，偏移为零，near 返回 false。视口外和收纳中的邻居不参与计算。

`request` 提供绘制要求。time 是动画时钟秒数，age 是当前周期内经过的小时数。stage 和 action 见上表。growth、wear、hop 为 0 到 1 的生长、老化和跳跃进度。ready、full、preview 表示可采收、已吃饱、收纳预览。facing 为 1 或 -1。只有喂食对象收到 feeding 和食物种类 food，递食动作期间 offer 从 0 增至 1。

### 事件与自主动作

`on("事件", 秒数, p => { ... })` 在变化后的一段时间内执行，p 从 0 增至 1。时长为 0.1 到 12 秒的数字常量。首帧记录基线。每个画布独立记忆，同一回调播放中不会被持续移动反复重置。事件和动作请求只在本页存活，生命周期和食物库存跨页持久化。

- weather、hour、night 对应天气、整点和昼夜变化。
- position、terrain、neighbors、hover 对应自身移动、所在区域变化、附近制品进出和悬停变化。
- stage、action、feeding 对应成长、动作和喂食阶段变化。
- kakaPosition、kakaState 分别通知咔咔的位置和状态变化。arrival 在距离小于 80 时触发，departure 在距离达到 110 时触发，避免在边界反复打招呼。
- 动物可以请求 `face(dx)` 转向、`walk(dx)` 沿水平方向走动、`walk(0)` 停步、`jump()` 起跳。宿主在下一次运动更新时检查空间、气候、年龄、进食和休息限制，主动跳跃至少间隔 3 秒。方向取偏移量的符号。世界坐标、碰撞和资源结算由宿主管理。

### 绘制与约束

画布为 36 × 36，左上角为原点，底线 y 为 31。动物按朝右绘制，宿主留出起跳空间并负责镜像。颜色使用十六进制 RGB 或 RGBA。参数中的旋转角为度。

- oval、box、leaf、diamond、triangle 参数依次为颜色、中心 x、中心 y、宽、高、可选旋转角。
- dot、glow、star 使用颜色、中心 x、中心 y、半径。line 使用颜色、线宽和起止坐标。curve 在起止坐标之间增加一组二次贝塞尔控制点。
- `save()` 和 `restore()` 在每个分支内配平。支持 move(dx,dy)、rotate(deg,cx,cy)、scale(sx,sy,cx,cy)、fade(alpha)。
- 支持 sin、cos、abs、sqrt、floor、round、min、max、clamp(x,lo,hi)、mix(a,b,p)。wave(秒,可选弧度偏移) 返回正弦值。pulse、bounce、blink、step 接受周期秒数，分别返回脉冲、跳动、闭眼标志和正负步幅。sway(周期秒,角度) 返回摆角。
- 源文件上限 16384 个字符。允许常量、算术、比较、逻辑、三目表达式、if/else 和具名绘图辅助函数。重复绘制用 `repeat(5, i => { ... })`，次数为 1 到 12 的整数常量。辅助函数和重复段在编译时展开。每个程序最多 160 个绘制指令、160 个局部槽位，另有深度和表达式预算。
- 服务端使用 Acorn 解析受限 JavaScript，检查指令、签名、可访问字段和预算。源码留在桌宠数据库，浏览器只解释通过校验的指令。旧版 v1 静态图层图纸继续可用，示例见[果树](kaka-sunberry.json)和[风车](kaka-tower.json)。
