# 晴天 · 天空与日月

一个独立的 Wallpaper Engine Web 动态壁纸：把主项目 [simpleWebLiveWallpaper](https://github.com/reverieofnight/simpleWebLiveWallpaper) 中被清理掉的**复杂晴天效果**完整提取出来——真实天文驱动的物理天空、体积薄云、HDR 太阳、真实月相与亮星，以及关闭天空背景时的独立太阳光晕。

![预览](public/preview.jpg)

> 预览图：4 月某日 08:30，太阳与残月同现（日月同天），天空背景开启。

## 特性

- **Preetham 物理天空**：Rayleigh / Mie 散射、臭氧吸收、Kasten-Young 空气透视与 Henyey-Greenstein 相函数，天色完全由太阳真实高度角与方位角驱动；正午深蓝、清晨与傍晚自动转为暖金橙。
- **体积感薄云**：启动时烘焙 256×256 可平铺梯度噪声纹理（带 mipmap），投影在弧形云层壳上；低频宏噪声定形 + 高阶细节勾边 + 朝太阳方向自阴影 + 双叶 HG 前向散射 + Beer-Powder，四季云量 / 云高 / 相位各有变化。
- **HDR 太阳与电影级曝光**：太阳是带临边昏暗的 HDR 圆盘，低空按大气折射纵向压扁约 0.84 倍；ACES filmic 高光滚降 + 随太阳高度变化的自动曝光与正午曝光抑制，过曝处自然溢出为白热核心。
- **真实日月星历**：内置简化 Meeus 太阳 / 月亮星历（JD、LST、赤经赤纬、地平坐标、折射、相位角、照面率、天平动），使用固定朝南 / 朝北的球极天空视窗；默认观测坐标北纬 35°、东经 120°，可在 WE 面板修改。
- **真实月相与 519 颗亮星**：月面使用 NASA SVS CGI Moon Kit 贴图，按真实月相、亮面朝向与潮汐锁定天平动渲染；星点按恒星时绕天极旋转（约 15°/小时），颜色由 B-V 色指数换算、亮度按星等分布。月亮高于地平线即可出现，因此白天也会出现「日月同天」。
- **独立太阳光效**：关闭「天空背景」后切换为壁纸叠加模式，绘制过曝平顶白热核心 + 四层 Moffat 点扩散绽放 + 低空规则橙黄圆盘 + 极轻微暖色色散环，冬季保留幻日；与物理天空中的太阳保持同一视角尺寸、位置与低空压扁。不含飘动粒子、镜头鬼影或图形化星芒。
- **昼夜与四季**：开启「随时间变化」跟随系统时间实时计算天色与日月位置；关闭后由「特效时间」固定场景时刻。季节影响大气浑浊度 / 瑞利 / Mie / 云量 / 云相位与晨昏配色。
- **省电与健壮性**：30fps 限帧；等待 `webglcontextlost` / `webglcontextrestored` 自动重建；WebGL 不可用时保留静态远山背景。

## 设置项

| 设置 | 说明 | 默认 |
| --- | --- | --- |
| 开启晴天效果 | 总开关；关闭后隐藏天空、太阳、月亮与星空，只保留静态背景 | 开启 |
| 天空背景（遮盖壁纸） | 开启时绘制完整不透明天空（物理天空 + 云层 + 太阳 + 夜间月亮星空）；关闭后改为壁纸叠加模式，显示远山背景与独立太阳光晕 | 开启 |
| 光效亮度（%） | 20 ~ 200，调节太阳 / 月亮 / 星空整体亮度；夜间会随日光系数自动衰减 | 100 |
| 特效强度（%） | 10 ~ 300，映射晴天环境泛光强度（与主项目相同映射） | 100 |
| 季节 | 自动 / 春 / 夏 / 秋 / 冬；自动按当前月份判定 | 自动 |
| 随时间变化 | 开启后跟随系统时间；关闭后固定为「特效时间」对应的时刻 | 开启 |
| 特效时间（HH:MM） | 仅关闭「随时间变化」时显示，格式非法时回退 `13:30` | 13:30 |
| 观测纬度（-90~90） | 决定日月高度、方位、昼长与星空可见范围；留空或非法回退 35 | 35 |
| 观测经度（-180~180） | 决定地方恒星时与日出日落时刻；留空或非法回退 120 | 120 |

## 开发与构建

```bash
npm install
npm run dev     # 本地预览，默认 http://localhost:5173
npm run build   # 构建并直接输出到 Wallpaper Engine myprojects 目录
```

构建输出路径写在 [vite.config.js](vite.config.js)：

```js
outDir: 'D:/SteamLibrary/steamapps/common/wallpaper_engine/projects/myprojects/simpleSunnySky/'
```

如果你的 Wallpaper Engine 库不在该位置，把 `outDir` 改成自己的 `.../wallpaper_engine/projects/myprojects/simpleSunnySky/` 后重新 `npm run build` 即可。构建会清空并覆盖该输出目录，并把 `public/project.json` 与 `public/preview.jpg` 一并复制过去；在 Wallpaper Engine 中重新加载项目即可。

### 开发 / 调试用 URL 参数

预览页支持用查询参数覆盖设置（便于截图或对比不同时刻）：

```text
?enabled=1
?skyBackdrop=0                              # 关闭天空背景，显示壁纸叠加模式
?brightness=120
?intensity=200
?season=summer                              # auto | spring | summer | autumn | winter
?daylight=0&effectTime=08:30                # 固定场景时刻（HH:MM）
?date=2026-04-15                            # 固定日期 YYYY-MM-DD（仅预览 / 截图用）
?latitude=35&longitude=120
```

例如生成预览图使用的地址：

```text
http://localhost:5173/?daylight=0&effectTime=08:30&date=2026-04-15&season=spring
```

## 技术细节

- **渲染管线**（[src/weatherRenderer.js](src/weatherRenderer.js)）：单块全屏 `<canvas>` + 预乘 alpha 混合（`ONE, ONE_MINUS_SRC_ALPHA`），每帧顺序：
  1. 天空背景开启：`skyBackdrop.js` 绘制不透明天空（含太阳圆盘与云层），跳过独立太阳着色器；
  2. 天空背景关闭：`sunny.js` 绘制独立太阳光晕；
  3. `night.js` 叠加月亮与真实亮星（不清屏，可与白天太阳同帧出现）。
- **天文与时间**：`ephemeris.js`（星历）→ `skyView.js`（固定视角球极投影）→ `daylight.js`（日光系数、色温、夜色、月相与可见度）→ `main.js`（每 30 秒刷新、窗口尺寸变化 / 可见性恢复时立即重算）。
- **着色器**：`skyBackdrop.js` 内的 GLSL 包含 Preetham 模型、烘焙梯度噪声云、ACES 与自动曝光；独立太阳与月亮星空分别在 `sunny.js` / `night.js` 中。
- **资源**：月面贴图 `src/weather/assets/moon_map_256.jpg`（256×128，NASA SVS CGI Moon Kit）；关闭天空背景时的静态远山底图 `src/assets/bg-hills.svg`。
- **属性回调**：监听 `window.wallpaperPropertyListener.applyUserProperties`，对每项输入做类型校验与范围夹取，参数变化立即重算天空状态并平滑过渡。

## 项目结构

```text
simpleSunnySkyWallpaper/
├── index.html
├── package.json
├── vite.config.js
├── public/
│   ├── project.json            # Wallpaper Engine 项目定义与属性面板配置
│   └── preview.jpg             # 预览图（1920×1080）
└── src/
    ├── main.js                 # 属性解析 / 场景时间 / 天空状态刷新 / 渲染循环
    ├── weatherRenderer.js      # 天空 + 独立太阳 + 月亮星空渲染器（30fps）
    ├── style.css               # 静态底图与画布布局
    ├── assets/
    │   └── bg-hills.svg        # 天空背景关闭时的远山底图
    └── weather/
        ├── skyBackdrop.js      # Preetham 物理天空 + 体积薄云 + HDR 太阳
        ├── sunny.js            # 壁纸叠加模式独立太阳光效
        ├── night.js            # 月亮（真实月相 / 贴图）与亮星
        ├── stars.js            # 519 颗真实亮星数据
        ├── daylight.js         # 日光 / 夜色 / 月相可见度
        ├── ephemeris.js        # 太阳与月亮星历
        ├── skyView.js          # 固定视角球极天空投影
        ├── season.js           # 季节索引与自动季节
        └── assets/
            └── moon_map_256.jpg
```

## 来源

本项目的天空、云层、太阳、月相、亮星、星历与季节效果提取自 [simpleWebLiveWallpaper](https://github.com/reverieofnight/simpleWebLiveWallpaper) 中被删除的复杂晴天特效，完整保留了最终物理天空版本（`skyBackdrop.js`、`sunny.js` 等）；作为独立壁纸项目继续保留这份效果。
