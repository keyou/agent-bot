# 咔咔 Canvas 试画 API

作品注册一次 Kaka.define({type:"animal", name:"自取中文名", use:"plant", draw(c,env,r,a){ /* 逐帧绘制 */ }}); 其中 type 和 use 以本次任务末尾为准。只定义一个作品。你可以在 draw 内部声明任意绘制函数，或在对象中定义自己的方法。

c 就是浏览器原生 CanvasRenderingContext2D，完整 Canvas 2D API 可用，包括 Path2D、贝塞尔、所有渐变、clip、transform、滤镜、合成、透明、阴影、drawImage、像素操作、OffscreenCanvas 缓存图层等。坐标已变换为逻辑 256×256，左上原点，右下为正。实际分辨率按设备缩放。宿主每帧负责清空、外部定位、镜像、跳跃位移、地面投影和调度。不要重设宿主变换、画布尺寸、访问页面、启动定时器或请求外部资源。

r 是本帧要求。r.time 为连续动画秒，r.stage 是阶段，r.phase 是本阶段进度 0..1，r.age 是小时数，r.growth、r.wear 为生长和磨损程度 0..1，r.action 是动作。r.hop 为当前跳跃高度比例 0..1，r.feeding 为是否投喂，r.offer 为投喂进度 0..1，r.food 为食物种类，r.facing 是朝向 1 或 -1。

env 是宿主提供的环境。env.sky 为 sun、cloud、rain、snow 之一，env.rain、snow、sun、night、hover 是布尔值，env.wind 为 0..1，temperature 是摄氏度，hour 和 minute 是时钟。env.terrain 是地形，x、y 是位置。env.kakaPresent 为是否能看到咔咔，kakaDx、kakaDy 是咔咔相对制品的屏幕像素偏移，kakaDistance 为距离，kakaState 是 walk、approach、feed 或 away。预览中指针代替咔咔。与环境有关的数据全部由宿主提供。

a 是每个实例的辅助 API，完全可以不用这些绘画简写，直接写原生 Canvas。
- a.dt 是帧间隔秒，a.state 是此实例可持续读写的空对象。a.noise(i) 对数字 i 返回稳定的 0..1 伪随机值。a.smooth(lo,hi,x) 取平滑进度。
- a.sense(key) 读 env 字段。a.near("kaka",90) 判断距离。a.on("arrival",1.5,u=>{...}) 在事件发生后的 1.5 秒内逐帧调用，u 是 0..1 进度。每帧都可以调用 on，支持 weather、night、hover、stage、action、feeding、kakaState、kakaPosition、arrival。动物可通过 a.face(dx)、a.walk(dx)、a.jump() 向宿主申请转身、移动、跳跃。
- a.at(x,y,弧度,回调,缩放X=1,缩放Y=缩放X)，a.alpha(透明度,回调)，a.clip(SVG路径或Path2D,回调) 都自动保护绘图状态。
- a.p(SVG路径或Path2D,填充色,描边色,线宽)，a.line(SVG路径或Path2D,描边色,线宽)，a.oval(x,y,水平半径,垂直半径,填充色,描边色,线宽,弧度)，不需要的颜色传 null。a.linear(x1,y1,x2,y2,...颜色列表)、a.radial(x,y,半径,...颜色列表) 返回等分渐变。a.glow(x,y,半径,"#RRGGBBAA") 绘局部光晕。
