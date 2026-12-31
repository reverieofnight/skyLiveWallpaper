# 天空动态壁纸

一个独立的 Wallpaper Engine Web 动态壁纸：把主项目 [simpleWebLiveWallpaper](https://github.com/reverieofnight/simpleWebLiveWallpaper) 中被清理掉的**复杂晴天效果**完整提取出来，并以「实时物理天空 + 简约远山剪影前景」的方式呈现——真实天文驱动的物理天空、体积薄云、HDR 太阳、真实月相与亮星在画布底层实时变化，简约的远山湖景剪影覆盖在画布上方，落到山脊后的太阳、月亮与星点自然被遮挡，日出日落从山后升起与落下。

**在线体验**：<https://reverieofnight.github.io/skyLiveWallpaper/>（由 GitHub Pages 自动部署）

![预览](public/preview.jpg)

> 预览图：4 月某日 08:30，太阳与残月同现（日月同天）。

## 特性

- **Preetham 物理天空**：Rayleigh / Mie 散射、臭氧吸收、Kasten-Young 空气透视与 Henyey-Greenstein 相函数，天色完全由太阳真实高度角与方位角驱动；正午深蓝、清晨与傍晚自动转为暖金橙。
- **体积感薄云**：启动时烘焙 256×256 可平铺梯度噪声纹理（带 mipmap），投影在弧形云层壳上；低频宏噪声定形 + 高阶细节勾边 + 朝太阳方向自阴影 + 双叶 HG 前向散射 + Beer-Powder，四季云量 / 云高 / 相位各有变化。
- **HDR 太阳与电影级曝光**：太阳是带临边昏暗的 HDR 圆盘，低空按大气折射纵向压扁约 0.84 倍；ACES filmic 高光滚降 + 随太阳高度变化的自动曝光与正午曝光抑制，过曝处自然溢出为白热核心。日盘落到地平线以下后能量不再塌陷（那是散射模型的性质），改由前景山脊的遮挡范围决定淡出与停止渲染——太阳沉进山背后自然消失，而不是在半空凭空不见。
- **真实日月星历**：内置简化 Meeus 太阳 / 月亮星历（JD、LST、赤经赤纬、地平坐标、折射、相位角、照面率、天平动），使用固定朝南 / 朝北的球极天空视窗；默认观测坐标北纬 35°、东经 120°，可在 WE 面板修改。
- **真实月相与 519 颗亮星**：月面使用 NASA SVS CGI Moon Kit 贴图，按真实月相、亮面朝向与潮汐锁定天平动渲染；星点按恒星时绕天极旋转（约 15°/小时），颜色由 B-V 色指数换算、亮度按星等分布。月亮高于地平线即可出现，因此白天也会出现「日月同天」。
- **简约前景剪影**：由远 / 中 / 近景山、山间薄雾、湖面与水面反光、水岸松林剪影与倒影组成的扁平插画前景，始终覆盖在天空画布之上；天体投影的地平线对齐山脊最高点（自画布底部约 40.5% 高度），太阳与月亮会真实地从山后升起 / 落下——日盘露出多少就渲染多少，完全沉入山脊后停止渲染，星点落到剪影以下即被遮挡；前景亮度随日光系数平滑变化，夜间自动压暗（约 55%）与实时夜空协调。
- **昼夜与四季**：始终跟随系统真实时间连续计算天色与日月位置；季节影响大气浑浊度 / 瑞利 / Mie / 云量 / 云相位与晨昏配色。
- **帧率与健壮性**：Wallpaper Engine 中按 WE「性能 → FPS」设置限帧（未收到设置时用 30）；浏览器等非 WE 环境同样主动限帧——实时画面 30 FPS（天空变化缓慢，30 FPS 足够顺滑且省电），仅调试面板「加速」预览时提到 60 FPS 以保证快速推进昼夜时连续不跳帧；等待 `webglcontextlost` / `webglcontextrestored` 自动重建；WebGL 不可用时保留静态远山底图。

## 设置项

| 设置 | 说明 | 默认 |
| --- | --- | --- |
| 季节 | 自动 / 春 / 夏 / 秋 / 冬；自动按当前月份判定 | 自动 |
| 日期（YYYY-MM-DD） | 场景日期，留空为今天；修改时保持当前时分秒不变 | 留空 |
| 特效时间（HH:MM） | 固定时刻 / 加速模式的起始时刻；格式非法回退 `13:30` | 13:30 |
| 时间流速 | 实时（1×）/ 加速 / 固定时刻；只改变场景时钟流速，切换不回跳 | 实时 |
| 加速倍率 | 1×（30 秒走完一天）/ 2× / 4×，仅加速模式下生效 | 1× |
| 观测纬度（-90~90） | 决定日月高度、方位、昼长与星空可见范围；留空或非法回退 35 | 35 |
| 观测经度（-180~180） | 决定地方恒星时与日出日落时刻；留空或非法回退 120 | 120 |
| 显示调试 | 开启后在画面右下角添加设置按钮，点击弹出 / 收起调试面板悬浮窗 | 关闭 |

## 开发与构建

```bash
npm install
npm run dev         # 本地预览，默认 http://localhost:5173
npm run build       # 构建并直接输出到 Wallpaper Engine myprojects 目录
npm run build:web   # 生成单文件 dist/index.html（浏览器直接打开 / GitHub Pages）
```

### 浏览器直接运行（无需服务器 / GitHub Pages）

`npm run build:web` 会把 JS、CSS、SVG 与月面贴图全部内联进单个 `dist/index.html`（约 100 KB），不存在 `file://` 下的 ES module / CORS 限制：

- 双击 `dist/index.html` 即可直接运行，无需任何本地服务器
- `dist/` 可直接托管到任意静态空间；推送到 `main` 分支后，`.github/workflows/pages.yml` 会自动执行 `npm run build:web` 并部署到 GitHub Pages
- 仓库 Pages 设置需为「Source: GitHub Actions」（首次推送后如未自动开启，在仓库 Settings → Pages 中选择即可）

`npm run build` 同样输出单文件 `index.html`（另带 `project.json`、`preview.jpg`），在 Wallpaper Engine 中直接加载即可。

构建输出路径写在 [vite.config.js](vite.config.js)：

```js
outDir: 'D:/SteamLibrary/steamapps/common/wallpaper_engine/projects/myprojects/skyLiveWallpaper/'
```

如果你的 Wallpaper Engine 库不在该位置，把 `outDir` 改成自己的 `.../wallpaper_engine/projects/myprojects/skyLiveWallpaper/` 后重新 `npm run build` 即可。构建会清空并覆盖该输出目录，并把 `public/project.json` 与 `public/preview.jpg` 一并复制过去；在 Wallpaper Engine 中重新加载项目即可。

### 开发 / 调试用 URL 参数

预览页支持用查询参数覆盖设置（便于截图或对比不同时刻）：

```text
?season=summer                              # auto | spring | summer | autumn | winter
?date=2026-04-15                            # 场景日期 YYYY-MM-DD（留空为今天）
?effectTime=08:30                           # 特效时间 HH:MM
?flowMode=fixed                             # live | accel | fixed（固定时刻需配合 date / effectTime）
?playSpeed=2                                # 加速倍率 1 | 2 | 4
?latitude=35&longitude=120
?debug=1                                    # 强制开启调试并展开面板（?debug=0 强制关闭；非 WE 环境默认开启）
?fps=1                                      # 强制显示左上角 FPS（?fps=0 强制隐藏；默认跟随调试模式）
```

例如：

```text
http://localhost:5173/?date=2026-12-30&effectTime=16:45&flowMode=fixed&season=winter
```

### 调试面板

在 Wallpaper Engine 设置面板打开「显示调试」（默认关闭）后，画面右下角会出现一个设置按钮，点击即可弹出 / 收起**底部居中**的调试面板悬浮窗（面板右上角 `×` 关闭；展开时隐藏右下角设置按钮避免遮挡）。面板为深色玻璃底板 + 暖金激活态分段按钮，分三层排布：顶栏为实时读数与「恢复默认 / 关闭」，第一行是「时间流速」与「特效时间（滑块 + 快捷时段）」左右各半，第二行是「季节 / 日期 / 观测纬度 / 观测经度」四列对齐；窄屏自动折为两列。

非 WE 环境（普通浏览器打开开发服务器或构建产物）默认自动显示调试悬浮窗：页面启动后若约 0.8 秒内没有收到 WE 的 `applyUserProperties` 属性回调，即判定为非 WE 环境并自动开启调试；本地开发（`npm run dev`）无需等待直接展开。`?debug=0` 强制关闭，`?debug=1` 强制开启。

面板可调整季节、日期、特效时间与快捷时段、经纬度、时间流速与加速倍率，并实时显示当前太阳高度 / 方位、月亮高度 / 照面率、日光系数与星空可见度，便于快速预览效果与截图。WE 设置面板提供与调试面板完全对应的一组属性（季节 / 日期 / 特效时间 / 时间流速 / 加速倍率 / 观测纬度 / 观测经度 / 显示调试），两者共用 main.js 中的 `state` 与同一条连续场景时钟：WE 属性改动立即作用于场景（改日期保持时分秒、改时间保持日期、改流速不回跳），调试面板操作在运行期间同样切换这条时钟。不持久化任何参数：季节、经纬度等设置项始终以 Wallpaper Engine 属性面板提供的参数为准（普通浏览器环境使用默认值，可用 URL 参数覆盖），当前日期与时刻同样不存储，每次加载都从系统此刻开始。调试面板的时间流速 / 倍速与场景时刻仅在页面运行期间保存在内存中，收起或重新打开调试面板都不会清空、时间保持连续；刷新页面后回到系统此刻与默认实时 1×。

时间预览：面板提供「实时 / 加速」两种时间流速——「实时」按 1× 真实速度推进当前场景时间，「加速」按所选倍速推进（1× 时 30 秒走完一天，2× / 4× 依次更快，跨过 24:00 自然进入次日）。场景时间始终连续流逝，在「实时」与「加速」之间切换只改变流速、不会回跳；当前流速（含倍速与固定时刻状态）会一直保持，收起调试面板或在 WE 属性面板改其他设置都不会将其重置为实时。「此刻」会跳回系统真实日期与时刻并恢复 1×，拖动特效时间滑块或点快捷时段会停止流逝并锁定为固定时刻。

节气跳转：点击「春 / 夏 / 秋 / 冬」会把日期跳到当年对应节气（二分二至：春分 / 夏至 / 秋分 / 冬至）当天，时分秒保持当前场景不变；节气日期由太阳视黄经（0° / 90° / 180° / 270°）实时求解，随年份自动变化。「自动」只切回按月份判定季节，不改日期。

「日期」输入框始终显示当前选择的具体日期，默认值为当前日期；面板读数只显示场景季节，不再附带日期与时间（时间由「特效时间」与播放控件控制）。

FPS 显示：左上角小徽标与调试面板读数实时显示实际渲染帧率（每 0.5 秒按真正绘制的帧数统计，反映限帧后的真实帧率：实时约 30、加速约 60，WE 环境以 WE 设置为准）。默认随调试模式显隐，保证壁纸正常运行画面干净；也可通过 `?fps=1` 强制常驻显示、`?fps=0` 强制隐藏。

## 技术细节

- **渲染管线**（[src/weatherRenderer.js](src/weatherRenderer.js)）：单块全屏 `<canvas>` + 预乘 alpha 混合（`ONE, ONE_MINUS_SRC_ALPHA`），每帧顺序：
  1. `skyBackdrop.js` 绘制不透明实时物理天空（含太阳圆盘与云层）；
  2. `night.js` 叠加月亮与真实亮星（不清屏，可与白天太阳同帧出现）；
  3. 画布上方的 `#foreground` 内联 SVG 前景剪影层遮挡地平线以下的天体，并随实时天色联动明暗、色温与湖面日月反光。
- **前景地平线对齐**：`skyView.js` 导出 `FOREGROUND_SKY_SCALE = 0.7`（16:9 基准 `FOREGROUND_HORIZON_Y = 0.405`）。`ridgeProfile.js` 从前景远山贝塞尔曲线采样出 256 点高度表，按画布宽高比的 `cover` 缩放换算成屏幕空间山脊轮廓，并将山脊最高点作为 `yBase`；天空着色器逆投影、月亮屏幕位置与星空顶点投影统一使用同一组**保角**重映射：`x' = 0.5 + S·(x − 0.5)`、`y' = yBase + S·y`（x、y 同比例缩放，太阳 / 月亮 / 星座保持圆形与形状不拉伸），因此任意屏幕比例下 `alt = 0°` 都落在山脊最高点上。山脊高度曲线以 256×1 纹理传给天空 / 月亮 / 星点着色器，使地平线辉光、日盘、月亮与星点沿起伏山脊轮廓消失，而不是在半空被一条水平线截断；太阳圆盘额外乘以朝向观察者一侧的掩码，避免球极投影的对跖方向被误判成第二个太阳。WebGL 不可用时保留静态底图 `bg-hills.svg` 作为降级背景。
- **前景与天色联动**：`main.js` 依据日光系数、色温、太阳高度与方位、月相与夜色驱动 `#foreground` 的 CSS 变量——控制山体明暗 / 饱和度 / 暖色、山脊轮廓光、柔光染色，以及随太阳或月亮屏幕方位平移的局部水岸亮线与湖面倒影光柱（白天金橙、夜间银蓝）。加速预览时按 80ms 节流更新，配合 CSS 过渡保持平滑。
- **天文与时间**：`ephemeris.js`（星历）→ `skyView.js`（固定视角球极投影）→ `daylight.js`（日光系数、色温、夜色、月相与可见度）→ `main.js`（每 30 秒刷新、窗口尺寸变化 / 可见性恢复时立即重算）。
- **着色器**：`skyBackdrop.js` 内的 GLSL 包含 Preetham 模型、烘焙梯度噪声云、ACES 与自动曝光；月亮与星空在 `night.js` 中。
- **资源**：月面贴图 `src/weather/assets/moon_map_256.jpg`（256×128，NASA SVS CGI Moon Kit）；完整静态远山底图 `src/assets/bg-hills.svg`（WebGL 降级）；前景剪影 SVG 内联于 `index.html`。
- **属性回调**：监听 `window.wallpaperPropertyListener.applyUserProperties`，对每项输入做类型校验与范围夹取，参数变化立即重算天空状态并平滑过渡。

## 项目结构

```text
skyLiveWallpaper/
├── index.html
├── package.json
├── vite.config.js
├── public/
│   ├── project.json            # Wallpaper Engine 项目定义与属性面板配置
│   └── preview.jpg             # 预览图（1920×1080）
└── src/
    ├── main.js                 # 属性解析 / 场景时间 / 天空状态刷新 / 渲染循环
    ├── weatherRenderer.js      # 实时天空 + 月亮星空渲染器（30fps）
    ├── style.css               # 静态底图、画布与前景剪影层布局
    ├── assets/
    │   └── bg-hills.svg        # 完整静态远山底图（WebGL 降级）
    └── weather/
        ├── skyBackdrop.js      # Preetham 物理天空 + 体积薄云 + HDR 太阳
        ├── night.js            # 月亮（真实月相 / 贴图）与亮星
        ├── stars.js            # 519 颗真实亮星数据
        ├── daylight.js         # 日光 / 夜色 / 月相可见度
        ├── ephemeris.js        # 太阳与月亮星历
        ├── skyView.js          # 固定视角球极天空投影
        ├── ridgeProfile.js     # 前景山脊高度曲线（任意宽高比对齐与遮挡）
        ├── season.js           # 季节索引与自动季节
        └── assets/
            └── moon_map_256.jpg
```

## 来源

本项目的天空、云层、太阳、月相、亮星、星历与季节效果提取自 [simpleWebLiveWallpaper](https://github.com/reverieofnight/simpleWebLiveWallpaper) 中被删除的复杂晴天特效，完整保留了最终物理天空版本（`skyBackdrop.js`、`night.js` 等），并新增了覆盖在画布之上的简约远山剪影前景层（内联于 `index.html`）；作为独立壁纸项目继续保留这份效果。
