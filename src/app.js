// 应用外壳：场景时钟、观测参数、WE 属性桥与主循环
// 渲染全部交给新的 WebGL2 核心（src/gl）
import { createRenderer } from './gl/renderer.js';
import { sunPosition, moonPosition, localSiderealTime } from './astro/ephemeris.js';
import { createWeBridge } from './we.js';
import { createDebugPanel, showShortcutHint } from './debugPanel.js';

const DEFAULT_LATITUDE = 35;
const DEFAULT_LONGITUDE = 120;

// 太阳辐照度（地外大气上沿，W/m²）
const SUN_IRRADIANCE = 1361;
// 月球几何反照率（阿波罗号测得的可见光波段）
const MOON_ALBEDO = 0.115;
// 太阳到达月球处的辐照度（日地距离 ~1AU，月球稍远）
const SUN_IRRADIANCE_AT_MOON = 1354;
// 加速模式：1 倍速下 30 秒走完一天
const ACCEL_BASE_SPEED = 2880;
// 日月盘视觉放大倍数：真实角直径只有 0.5°，整屏壁纸里只有几个像素，
// 看不出月相与临边昏暗，放大后才有"天体"的存在感
const BODY_VISUAL_SCALE = 3.6;
// 自动曝光的两个端点
const DAY_EXPOSURE = 0.006;
const NIGHT_EXPOSURE = 350;
// 圆盘在显示域的目标亮度（1.0 接近纯白）。
// 日月盘比夜空亮 5~6 个数量级，若把物理辐亮度直接送进色调映射，
// 整块会糊成纯白圆盘：月相看不见，落日也会被洗成白色。
// 所以圆盘单独在显示域计算，这里给亮部的目标亮度
const DISC_TARGET = 4.0;
// 月盘目标亮度比日盘更高：夜里月盘是画面里最亮的东西，
// 要接近纯白，地照才显得出对比
const MOON_DISC_TARGET = 6.0;
// 日盘外围柔光在显示域的强度
const DISC_GLOW_LEVEL = 0.22;
// 月盘暗部（地照）在显示域的亮度上限：夜里要能看出月相
const MOON_EARTH_LEVEL = 0.18;
// 月面名义反照率，与着色器里的月海/陨石坑反照率对应
const MOON_ALBEDO_NOMINAL = 0.115;

const params = new URLSearchParams(window.location.search);

function numberParam(name, fallback) {
  const raw = params.get(name);
  if (raw === null) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

const state = {
  latitude: numberParam('lat', DEFAULT_LATITUDE),
  longitude: numberParam('lon', DEFAULT_LONGITUDE),
  // 场景时刻（毫秒时间戳）：固定时刻用于预览，实时模式按真实时钟推进
  anchorScene: Date.now(),
  anchorPerf: performance.now(),
  speed: 1,
  // 视窗：等角投影（水平与垂直同尺度），地平线落在画面下方 1/3 处
  angularScale: numberParam('scale', 1.15),
  horizonV: numberParam('hv', 0.34),
  // 视窗朝向（方位角，度）：默认朝南
  yaw: numberParam('yaw', 180) * Math.PI / 180,
  // 云层
  cloudCoverage: numberParam('coverage', 0.45),
  cloudAltitude: numberParam('cloudAlt', 1.6),
  // 云随风平移的累计偏移（km）
  wind: [0, 0],
  // 上一帧的真实时刻，用来算风位移（毫秒）
  lastRealMs: performance.now(),
};

const CLOUD_THICKNESS = 1.8;

// 调试通道：0 全部，1 银河，2 太阳，3 月亮
// 注意：它只切换渲染通道，与调试面板的显隐是两件事
const debugChannel = numberParam('debug', 0);
// 调试面板显隐：浏览器里唯一的入口是 D 键，URL 参数可以一步打开
const panelVisible = numberParam('panel', 0) !== 0;
// 时间流速：live 实时 / accel 加速 / fixed 固定时刻
// 加速倍率沿用 WE 属性的档位（1 / 2 / 4），speed 参数直接给倍率
const flowParam = params.get('flow');
const flowSpeedParam = numberParam('speed', 1);
// 云层调试通道：0 正常，1 密度场，2 噪声体切片
const cloudDebugChannel = numberParam('cloudDebug', 0);
// 曝光覆盖（调试用）：>0 时直接使用该值，便于标定自动曝光曲线
const exposureOverride = numberParam('exp', 0);

function sceneMs() {
  return state.anchorScene + Math.max(0, performance.now() - state.anchorPerf) * state.speed;
}

function sceneDate() {
  return new Date(sceneMs());
}

// ---- Wallpaper Engine 属性桥 ------------------------------------------------

// WE 属性的初值：URL 参数优先，其次是默认值
const weValues = {
  date: params.get('date') || '',
  effectTime: params.get('time') || '13:30',
  flowMode: 'live',
  playSpeed: 1,
  latitude: state.latitude,
  longitude: state.longitude,
  cloudCoverage: state.cloudCoverage,
  cloudAltitude: state.cloudAltitude,
  // 视窗参数必须来自 URL 默认值：属性桥的默认值是 180° / 1.15，
  // 若在这里写死，URL 里的 yaw / scale 就会被静默覆盖
  viewYaw: numberParam('yaw', 180),
  viewScale: numberParam('scale', 1.15),
  // WE 的「显示调试面板」开关；浏览器里则由 ?panel=1 决定
  debug: panelVisible,
};

let weFps = 30;
let nextFrameAt = 0;
// 调试面板在属性桥之后创建，但 WE 回调可能立刻触发，需要先占位
let debugPanel = null;

function parseDateTime(dateText, timeText) {
  const now = new Date();
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText || '');
  const time = /^(\d{1,2}):(\d{2})$/.exec(timeText || '');
  const y = parts ? Number(parts[1]) : now.getFullYear();
  const m = parts ? Number(parts[2]) - 1 : now.getMonth();
  const d = parts ? Number(parts[3]) : now.getDate();
  const hh = time ? Number(time[1]) : now.getHours();
  const mm = time ? Number(time[2]) : now.getMinutes();
  return new Date(y, m, d, clamp(hh, 0, 23), clamp(mm, 0, 59), 0, 0).getTime();
}

// 依据时间流速模式重设场景时钟
// anchorOverride 用来"从当前时刻接着走"：从实时切到加速时画面不该跳回起始点
function applySceneClock(anchorOverride) {
  const mode = weValues.flowMode;
  if (mode === 'fixed') {
    state.anchorScene = parseDateTime(weValues.date, weValues.effectTime);
    state.speed = 0;
  } else if (mode === 'accel') {
    const base = parseDateTime(weValues.date, weValues.effectTime);
    // 固定日期时以该时刻为起点加速；未指定日期则以当前时刻为起点
    state.anchorScene = anchorOverride !== undefined
      ? anchorOverride
      : (weValues.date ? base : Date.now());
    state.speed = ACCEL_BASE_SPEED * weValues.playSpeed;
  } else {
    state.anchorScene = anchorOverride !== undefined ? anchorOverride : Date.now();
    state.speed = 1;
  }
  state.anchorPerf = performance.now();
  state.lastRealMs = state.anchorPerf;
}

const bridge = createWeBridge({
  values: weValues,
  onChange: (name, value, values) => {
    switch (name) {
      case 'latitude':
        state.latitude = value;
        break;
      case 'longitude':
        state.longitude = value;
        break;
      case 'viewYaw':
        state.yaw = value * Math.PI / 180;
        if (debugPanel) debugPanel.setValue('viewYaw', value);
        break;
      case 'viewScale':
        state.angularScale = value;
        if (debugPanel) debugPanel.setValue('viewScale', value);
        break;
      case 'cloudCoverage':
        state.cloudCoverage = value;
        if (debugPanel) debugPanel.setValue('cloudCoverage', value);
        break;
      case 'cloudAltitude':
        state.cloudAltitude = value;
        break;
      case 'debug':
        if (debugPanel) debugPanel.setVisible(value);
        break;
      case 'flowMode':
      case 'date':
      case 'effectTime':
        applySceneClock();
        if (debugPanel) debugPanel.setValue('flowMode', flowOption());
        break;
      case 'playSpeed':
        // 倍率只影响加速模式：实时模式的速度必须仍是 1。
        // 这里只改速率、不重设时钟锚点，否则改一下倍率画面就跳回起始时刻
        weValues.playSpeed = value;
        if (weValues.flowMode === 'accel') state.speed = ACCEL_BASE_SPEED * value;
        if (debugPanel) debugPanel.setValue('flowMode', flowOption());
        break;
      default:
        break;
    }
    void values;
  },
  onGeneral: (properties) => {
    if (properties && properties.fps) weFps = properties.fps;
  },
});

// URL 参数在非 WE 环境下直接生效。
// 这里必须重新读原始参数，不能用 weValues：属性桥会按 WE 属性面板的取值区间
// 归一化（视窗视角被钳到 0.5~2），而 URL 参数是调试用的，
// 不该被属性区间限制——否则 ?scale=0.15 会被静默改成 0.5。
if (!bridge.detected()) {
  state.latitude = numberParam('lat', DEFAULT_LATITUDE);
  state.longitude = numberParam('lon', DEFAULT_LONGITUDE);
  state.angularScale = numberParam('scale', 1.15);
  state.yaw = numberParam('yaw', 180) * Math.PI / 180;
  state.cloudCoverage = numberParam('coverage', 0.45);
  state.cloudAltitude = numberParam('cloudAlt', 1.6);
  state.horizonV = numberParam('hv', 0.34);
  // 日期与时刻先落到属性值上：加速模式用它当起点
  const dateParam = params.get('date') || '';
  const timeParam = params.get('time') || '';
  if (dateParam || timeParam) {
    weValues.date = dateParam;
    weValues.effectTime = timeParam || '13:30';
  }
  // 显式给了 flow 就用它；否则带了 date/time 就固定在那一刻
  if (flowParam === 'live' || flowParam === 'accel' || flowParam === 'fixed') {
    weValues.flowMode = flowParam;
    weValues.playSpeed = flowSpeedParam;
  } else if (dateParam || timeParam) {
    weValues.flowMode = 'fixed';
  }
  applySceneClock();
} else {
  applySceneClock();
}

// ---- 渲染 -------------------------------------------------------------------

const canvas = document.getElementById('sky');
const renderer = createRenderer(canvas);
if (!renderer) {
  document.body.classList.add('no-webgl2');
}

function resize() {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
  const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
    renderer.resize(width, height);
  }
}

// 高度角 / 方位角 → 行星坐标系方向（y 为天顶）
function toDirection(altDeg, azDeg) {
  const alt = altDeg * Math.PI / 180;
  const az = azDeg * Math.PI / 180;
  const ca = Math.cos(alt);
  return [Math.sin(az) * ca, Math.sin(alt), Math.cos(az) * ca];
}

// 自动曝光：真实天空的动态范围超过 6 个数量级（正午天顶 ~50，
// 无月夜天 ~1e-5），单一曝光不可能同时罩住白天与黑夜，
// 所以像相机一样按太阳高度角在"日光"与"夜间长曝光"之间切换。
// 曝光量在对数域插值，因为人眼与相机的响应对亮度近似对数。
function autoExposure(sunAlt) {
  // sunAlt = -16° 视为完全入夜，+8° 视为白昼
  const t = smoothstep(-16, 8, sunAlt);
  return NIGHT_EXPOSURE * Math.pow(DAY_EXPOSURE / NIGHT_EXPOSURE, t);
}

// 夜色程度：0 = 白昼，1 = 深夜
function nightness(sunAlt) {
  return 1 - smoothstep(-14, 0, sunAlt);
}

// 太阳或月亮穿过大气后的透过率（Kasten-Young 大气质量 + 垂直柱光学厚度）
// 云层在大气层之上，必须单独乘上这个衰减，否则日落时云会被照得像正午
function atmosphericTransmittance(altDeg) {
  const sinAlt = Math.sin(altDeg * Math.PI / 180);
  const airmass = altDeg > -1
    ? 1 / (Math.max(sinAlt, 0) + 0.50572 * Math.pow(Math.max(altDeg, 0) + 6.07995, -1.6364))
    : 40;
  const rayleigh = [5.802e-3 * 8.0, 13.558e-3 * 8.0, 33.1e-3 * 8.0];
  const mie = 4.40e-3 * 1.2 * 1.1;
  const ozone = [0.650e-3 * 15.0, 1.881e-3 * 15.0, 0.085e-3 * 15.0];
  return [
    Math.exp(-(rayleigh[0] + mie + ozone[0]) * airmass),
    Math.exp(-(rayleigh[1] + mie + ozone[1]) * airmass),
    Math.exp(-(rayleigh[2] + mie + ozone[2]) * airmass),
  ];
}

// ---- 调试面板 ---------------------------------------------------------------

let fpsValue = 0;
let frameCount = 0;
let fpsClock = performance.now();

debugPanel = createDebugPanel({
  getInfo: () => ({
    time: sceneDate().toLocaleString('zh-CN', { hour12: false }),
    sunAlt: lastSun.alt,
    sunAz: lastSun.az,
    moonAlt: lastMoon.alt,
    moonAz: lastMoon.az,
    moonIllumination: lastMoon.illuminated,
    exposure: currentExposure,
    fps: fpsValue,
    width: canvas.width,
    height: canvas.height,
  }),
  onControl: (name, value) => {
    if (name === 'viewYaw') {
      state.yaw = value * Math.PI / 180;
      weValues.viewYaw = value;
    } else if (name === 'viewScale') {
      state.angularScale = value;
      weValues.viewScale = value;
    } else if (name === 'cloudCoverage') {
      state.cloudCoverage = value;
      weValues.cloudCoverage = value;
    } else if (name === 'preset') {
      applyPreset(value);
    } else if (name === 'flowMode') {
      setFlowMode(value);
    }
  },
});

let lastSun = { alt: 0, az: 0 };
let lastMoon = { alt: 0, az: 0, illuminated: 0 };
let currentExposure = DAY_EXPOSURE;

// 在当天的时间轴上找太阳高度角穿过目标值的时刻。
// descending 为 true 取下降沿（日落方向），false 取上升沿。
// 太阳位置每天都在变，写死钟点的预设换个季节就名不副实：
// 19:20 在六月的华北是黄昏，在十二月的华北太阳已经落到地平线下 28°。
function findSunAltitudeTime(targetAlt, descending) {
  const base = new Date();
  base.setHours(0, 0, 0, 0);
  const stepMs = 4 * 60 * 1000;
  let prevAlt = null;
  let prevT = 0;
  for (let i = 0; i <= 360; i++) {
    const t = base.getTime() + i * stepMs;
    const alt = sunPosition(new Date(t), state.latitude, state.longitude).alt;
    if (prevAlt !== null) {
      const a = prevAlt - targetAlt;
      const b = alt - targetAlt;
      if (a === 0 || (a < 0) !== (b < 0)) {
        const rising = b > a;
        if (rising !== descending) {
          const f = a === b ? 0 : a / (a - b);
          return new Date(prevT + f * (t - prevT));
        }
      }
    }
    prevAlt = alt;
    prevT = t;
  }
  return null;
}

// 当天太阳高度角最大的时刻（当地真太阳时正午）
function findSolarNoon() {
  const base = new Date();
  base.setHours(0, 0, 0, 0);
  const stepMs = 4 * 60 * 1000;
  let best = null;
  let bestAlt = -Infinity;
  for (let i = 0; i <= 360; i++) {
    const t = base.getTime() + i * stepMs;
    const alt = sunPosition(new Date(t), state.latitude, state.longitude).alt;
    if (alt > bestAlt) {
      bestAlt = alt;
      best = new Date(t);
    }
  }
  return best;
}

// 时间流速的统一入口：调试台、URL 参数与 WE 属性都走这里。
// 调试台的选项值直接对齐 WE 的两个属性（flowMode + playSpeed），
// 所以面板上看到的档位和 WE 属性面板里是一一对应的。
function setFlowMode(option) {
  const table = {
    live: { mode: 'live', speed: 1 },
    accel1: { mode: 'accel', speed: 1 },
    accel2: { mode: 'accel', speed: 2 },
    accel4: { mode: 'accel', speed: 4 },
    fixed: { mode: 'fixed', speed: 1 },
  };
  const pick = table[option];
  if (!pick) return;
  // 切到加速时保持当前时刻：不然画面会跳回起始日期再重新加速
  const current = sceneMs();
  weValues.flowMode = pick.mode;
  weValues.playSpeed = pick.speed;
  applySceneClock(pick.mode === 'accel' ? current : undefined);
  if (debugPanel) debugPanel.setValue('flowMode', option);
}

// 当前流速在调试台里对应的选项值
function flowOption() {
  if (weValues.flowMode === 'fixed') return 'fixed';
  if (weValues.flowMode === 'accel') return 'accel' + weValues.playSpeed;
  return 'live';
}

// 预设场景：切换场景时刻并暂停时钟
// 三个预设都按太阳高度角定义，与季节和纬度无关：
// 白天 = 当天太阳最高点；暮色 = 日落后太阳高度角 -2°（民用暮光）；
// 深夜 = 太阳高度角 -18°（天文暮光结束，天完全黑下来）
function applyPreset(preset) {
  let when = null;
  if (preset === 'day') when = findSolarNoon();
  else if (preset === 'dusk') when = findSunAltitudeTime(-2, true);
  else if (preset === 'night') when = findSunAltitudeTime(-18, true);
  if (!when) return;
  const pad = (v) => String(v).padStart(2, '0');
  weValues.flowMode = 'fixed';
  weValues.date = when.getFullYear() + '-' + pad(when.getMonth() + 1) + '-' + pad(when.getDate());
  weValues.effectTime = pad(when.getHours()) + ':' + pad(when.getMinutes());
  applySceneClock();
  // 预设会把场景钉在固定时刻上，调试台的流速下拉要跟着变
  if (debugPanel) debugPanel.setValue('flowMode', flowOption());
}

if (weValues.debug && debugPanel) debugPanel.setVisible(true);
// 浏览器里没有 WE 属性面板，调试台只能靠键盘唤出：给一条会自动淡出的提示，
// 否则用户根本不知道有调试台这回事
if (!bridge.detected() && !panelVisible) showShortcutHint();
// 面板滑块初值与当前场景对齐（URL 参数或 WE 属性都可能改过视窗参数）
if (debugPanel) {
  debugPanel.setValue('viewYaw', weValues.viewYaw);
  debugPanel.setValue('viewScale', weValues.viewScale);
  debugPanel.setValue('cloudCoverage', weValues.cloudCoverage);
  debugPanel.setValue('flowMode', flowOption());
}

// 调试钩子：随时读出当前场景时刻，不必等下一帧
// （验证时间流速切换是否跳变时需要立刻取样）
window.__sceneNow = () => sceneMs();

// ---- 主循环 -----------------------------------------------------------------

function frame() {
  resize();
  const now = performance.now();

  // 按 WE 指定的 FPS 限帧
  const minInterval = 1000 / Math.max(1, weFps);
  if (now < nextFrameAt) {
    requestAnimationFrame(frame);
    return;
  }
  nextFrameAt = now + minInterval;

  const date = sceneDate();
  const sun = sunPosition(date, state.latitude, state.longitude);
  const moon = moonPosition(date, state.latitude, state.longitude);
  lastSun = sun;
  lastMoon = moon;

  // 月亮角半径在历算里是角秒，太阳是度，两者都换算成弧度
  const moonRadiusRad = (moon.angularRadius / 3600) * Math.PI / 180;
  const sunRadiusRad = sun.angularRadius * Math.PI / 180;
  // 满月盘面辐亮度：反照率 × 月球处太阳辐照度 / π（朗伯球）
  const moonDiscRadiance = MOON_ALBEDO * SUN_IRRADIANCE_AT_MOON / Math.PI;
  // 月光在地面上的等效辐照度：盘面辐亮度 × 立体角 × 照面率
  const moonSolidAngle = Math.PI * moonRadiusRad * moonRadiusRad;
  const moonSkyIrradiance = moonDiscRadiance * moonSolidAngle * moon.illuminated;

  // 日月穿过大气后的透过率，以及云层受到的天空环境光
  const sunTransmittance = atmosphericTransmittance(sun.alt);
  const moonTransmittance = atmosphericTransmittance(moon.alt);
  const ambientScale = [0.0016, 0.0030, 0.0060];
  // 环境光必须按光源是否还在天上分别开关：
  // 太阳落山后直射光为零，只剩月光与气辉，
  // 否则会用"日落余晖"的暖色把夜间的云染成橙色
  // 阈值要和太阳高度角同单位（度）。原来的 -0.16/0.04 是弧度量级，
  // 套到度数上只剩 0.2° 的过渡带：太阳一落山，地面与云立刻变黑，
  // 而天空还亮着，前景与背景的亮度就脱节了
  const sunUp = smoothstep(-9.0, 1.0, sun.alt);
  const moonUp = smoothstep(-6.0, 1.0, moon.alt);
  const ambient = [0, 1, 2].map((i) => (
    (SUN_IRRADIANCE * sunTransmittance[i] * sunUp
      + moonSkyIrradiance * moonTransmittance[i] * moonUp) * ambientScale[i]
  ));
  // 云随风缓慢平移（10 m/s 量级）：按场景时间增量累加，
  // 绝不能用绝对时间戳，否则噪声坐标会大到 float 精度失效。
  // 加速模式下场景时钟跑得快，风必须跟着一起加速，
  // 所以先取真实时间增量再乘场景速率；
  // 真实增量封顶 1 秒，标签页挂起再回来时云不会瞬移。
  const deltaReal = clamp((now - state.lastRealMs) / 1000, 0, 1);
  state.lastRealMs = now;
  const deltaScene = deltaReal * state.speed;
  state.wind[0] += deltaScene * 0.010;
  state.wind[1] += deltaScene * 0.004;

  currentExposure = exposureOverride > 0 ? exposureOverride : autoExposure(sun.alt);

  // ---- 圆盘的显示域参数 ----
  // 日盘满照度辐亮度 = 辐照度 / 立体角
  const sunSolidAngle = Math.PI * Math.pow(sunRadiusRad * BODY_VISUAL_SCALE, 2);
  const sunFullRadiance = SUN_IRRADIANCE / sunSolidAngle;
  // 场景够亮时目标就是物理显示值，否则压到 DISC_TARGET：
  // 夜里拍月亮本来就会过曝，这是相机的常态，只是月相不该因此消失
  const sunTarget = Math.min(DISC_TARGET, sunFullRadiance * currentExposure);
  const moonFullPeak = MOON_ALBEDO_NOMINAL * SUN_IRRADIANCE_AT_MOON / Math.PI;
  const moonTarget = Math.min(MOON_DISC_TARGET, moonFullPeak * currentExposure);
  // 天空的显示亮度：白天天顶辐亮度约 22，夜间天顶约 1.5e-5
  const night = nightness(sun.alt);
  const skyDisplay = (22.0 * (1 - night) + 1.5e-5 * night) * currentExposure;
  // 地照（暗部）亮度：夜里抬到 MOON_EARTH_LEVEL 让月相看得见；
  // 白天抬到与天空同量级，否则月亮暗部会在天空上留下一个黑洞
  const moonEarthLevel = Math.max(skyDisplay, MOON_EARTH_LEVEL * night);
  // 满照度月面辐亮度（逐通道）：反照率 × 月球处太阳辐照度 / π
  const moonFullRadiance = [
    MOON_ALBEDO_NOMINAL * 1.02 * SUN_IRRADIANCE_AT_MOON,
    MOON_ALBEDO_NOMINAL * 1.0 * SUN_IRRADIANCE_AT_MOON * 0.96,
    MOON_ALBEDO_NOMINAL * 0.96 * SUN_IRRADIANCE_AT_MOON * 0.88,
  ].map((value) => value / Math.PI);

  renderer.render({
    angularScale: state.angularScale,
    horizonV: state.horizonV,
    yaw: state.yaw,
    aspect: canvas.width / canvas.height,
    pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    latitude: state.latitude,
    siderealTime: localSiderealTime(date, state.longitude),
    // 星光总增益：星等 → 辐亮度的换算常数。
    // 无月夜里的暗星只有肉眼极限附近，夜天光抬高后需要更高的增益
    // 才能让 6 等星仍然从夜空背景里跳出来
    starGain: 0.011,
    // 动画时钟以 100 秒为周期回绕（着色器里的水面与星星闪烁都按这个周期设计），
    // 回绕必须落在相位完全相同的位置，否则会看到整片跳变
    time: (date.getTime() / 1000) % 100,
    camHeight: 0.06,
    sunDir: toDirection(sun.alt, sun.az),
    moonDir: toDirection(moon.alt, moon.az),
    sunIrradiance: [SUN_IRRADIANCE * 1.0, SUN_IRRADIANCE * 0.97, SUN_IRRADIANCE * 0.93],
    // 月光作为大气散射光源：地面等效辐照度
    moonIrradiance: [
      moonSkyIrradiance * 1.0,
      moonSkyIrradiance * 0.95,
      moonSkyIrradiance * 0.86,
    ],
    // 月盘本身由"月球处的太阳辐照度"照明，几何终结线自然给出相位
    moonSolarIrradiance: [
      SUN_IRRADIANCE_AT_MOON * 1.0,
      SUN_IRRADIANCE_AT_MOON * 0.96,
      SUN_IRRADIANCE_AT_MOON * 0.88,
    ],
    // 太阳角半径在历算里是度，月亮是角秒，两者都换算成弧度
    sunRadius: sunRadiusRad * BODY_VISUAL_SCALE,
    moonRadius: moonRadiusRad * BODY_VISUAL_SCALE,
    // 圆盘的显示域参数
    sunTarget: sunTarget,
    moonTarget: moonTarget,
    moonEarthLevel: moonEarthLevel,
    moonFullRadiance: moonFullRadiance,
    sunGlowLevel: DISC_GLOW_LEVEL,
    moonPhaseAngle: moon.phaseAngle,
    moonIllumination: moon.illuminated,
    moonDistance: moon.distanceKm,
    exposure: currentExposure,
    gamma: 1 / 2.2,
    saturation: 1.28 - 0.22 * nightness(sun.alt),
    // 高光软压缩的白点：日月盘辐亮度比夜空高 5~6 个数量级
    highlightWhite: 4.0,
    debugChannel: debugChannel,
    cloudDebugChannel: cloudDebugChannel,
    // 云层参数
    cloudBase: state.cloudAltitude,
    cloudTop: state.cloudAltitude + CLOUD_THICKNESS,
    cloudCoverage: state.cloudCoverage,
    cloudDensityScale: 18.0,
    wind: state.wind,
    sunTransmittance: sunTransmittance,
    moonTransmittance: moonTransmittance,
    ambient: ambient,
    sun: sun,
    moon: moon,
  });

  // 调试采样：外部设置 __sampleRequest 即可拿到本帧指定像素的 8bit 值
  window.__renderState = {
    sunAlt: sun.alt, sunAz: sun.az, moonAlt: moon.alt, moonAz: moon.az,
    moonIllumination: moon.illuminated, moonAngularRadiusArcsec: moon.angularRadius,
    sunAngularRadiusDeg: sun.angularRadius,
    moonRadiusRad: moonRadiusRad, sunRadiusRad: sunRadiusRad,
    moonRadiusVisual: moonRadiusRad * BODY_VISUAL_SCALE,
    moonDir: toDirection(moon.alt, moon.az),
    angularScale: state.angularScale, horizonV: state.horizonV, yaw: state.yaw,
    viewScaleParam: numberParam('scale', 1.15),
    moonSolarIrradiance: SUN_IRRADIANCE_AT_MOON,
    exposure: currentExposure,
    moonSkyIrradiance: moonSkyIrradiance,
    moonDiscRadiance: moonDiscRadiance,
    sceneMs: date.getTime(),
    debugChannel: debugChannel,
    panelVisible: debugPanel ? debugPanel.isVisible() : false,
    flowMode: weValues.flowMode,
    wind: state.wind,
    playSpeed: weValues.playSpeed,
    speed: state.speed,
  };
  if (window.__sampleRequest) {
    window.__sampleResult = renderer.samplePixels(window.__sampleRequest);
    window.__sampleRequest = null;
  }
  if (window.__hdrRequest) {
    const targets = renderer.targets();
    window.__hdrResult = renderer.sampleHDR(targets[window.__hdrRequest.target || 'sky'], window.__hdrRequest.points);
    window.__hdrRequest = null;
  }

  // FPS 统计与面板刷新
  frameCount++;
  if (now - fpsClock >= 500) {
    fpsValue = (frameCount * 1000) / (now - fpsClock);
    frameCount = 0;
    fpsClock = now;
  }
  debugPanel.update();

  requestAnimationFrame(frame);
}

window.addEventListener('resize', resize);
resize();
requestAnimationFrame(frame);
