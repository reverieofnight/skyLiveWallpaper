import './style.css';
import { createWeatherRenderer } from './weatherRenderer.js';
import {
  getSkyState,
  parseClockMinutes,
  parseLatitudeInput,
  parseLongitudeInput,
  DEFAULT_LATITUDE,
  DEFAULT_LONGITUDE,
} from './weather/daylight.js';
import { SEASON_INDEX, resolveAutoSeason } from './weather/season.js';
import { FOREGROUND_SKY_SCALE, getSunScreenRadius, getDefaultSkyYaw } from './weather/skyView.js';
import { buildRidgeProfile, sampleRidgeAt, sampleForegroundOcclusion } from './weather/ridgeProfile.js';
import { getSunEquatorial, signedDegrees } from './weather/ephemeris.js';
import { createDebugButton, createDebugPanel, isDevDebugDefault } from './debugPanel.js';

// 与 Wallpaper Engine project.json 对应的属性默认值
const DEFAULTS = {
  season: 'auto',
  date: '',
  effectTime: '13:30',
  flowMode: 'live',
  playSpeed: 1,
  latitude: '35',
  longitude: '120',
  debug: false,
};

// 太阳圆盘开始提前淡出的余量（屏幕高度归一化单位）：日盘底缘接近山脊时逐步减弱，
// 完全沉入山脊（被前景完全遮住）后停止渲染
const SUN_FADE_LEAD = 0.02;
// 太阳圆盘与眩光可见度：固定为原 100% 强度对应的档位（15 / 36），夜间随日光系数衰减为 0
const SUN_VISIBILITY = 15 / 36;
// 帧率策略：WE 环境按 WE「性能 → FPS」上报值限帧（未收到时用官方建议的 30）；
// 浏览器等非 WE 环境也主动限帧——实时天空变化极慢，30fps 足够顺滑且省电；
// 仅调试面板「加速」预览时提到 60fps，保证快速推进昼夜时画面连续不跳帧。
const BROWSER_REALTIME_FPS = 30;
const BROWSER_ACCEL_FPS = 60;
const WE_DEFAULT_FPS = 30;
const WE_FPS_MIN = 2;
const WE_FPS_MAX = 240;
const SKY_REFRESH_MS = 30 * 1000;
const FPS_SAMPLE_MS = 500;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function toBool(raw) {
  return raw === true || raw === 'true' || raw === 1 || raw === '1';
}

function normalize(key, raw) {
  switch (key) {
    case 'debug':
      return toBool(raw);
    case 'season':
      return raw === 'auto' || raw in SEASON_INDEX ? raw : 'auto';
    case 'date': {
      const text = String(raw ?? '').trim();
      return parseDateOnly(text) ? text : '';
    }
    case 'effectTime': {
      const minutes = parseClockMinutes(raw);
      return minutes === null ? DEFAULTS.effectTime : minutesToClockText(minutes);
    }
    case 'flowMode':
      return raw === 'accel' || raw === 'fixed' ? raw : 'live';
    case 'playSpeed': {
      const n = Number(raw);
      return n === 2 || n === 4 ? n : 1;
    }
    case 'latitude':
    case 'longitude':
      return String(raw ?? '').trim();
    default:
      return raw;
  }
}

// 场景时刻（分钟）→ HH:MM 文本
function minutesToClockText(minutes) {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

// 解析 URL 中的日期参数 YYYY-MM-DD（仅用于预览 / 截图固定日期）
function parseDateOnly(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
}

const state = { ...DEFAULTS };

// 开发 / 预览时可用 URL 参数覆盖（?season=summer&date=2026-06-21&effectTime=08:30&flowMode=fixed&latitude=35&debug=1）
const query = new URLSearchParams(window.location.search);
for (const key of Object.keys(DEFAULTS)) {
  if (query.has(key)) {
    state[key] = normalize(key, query.get(key));
  }
}

const canvas = document.getElementById('sky');
let renderer = null;
let skyState = null;
let currentLocation = { latitude: DEFAULT_LATITUDE, longitude: DEFAULT_LONGITUDE };
let rafId = 0;
let lastDrawTime = 0;
let nextPacedAt = 0;
let lastRefreshTime = 0;
let destroyed = false;
// 连续场景时钟：当前场景时刻 = clockAnchorScene + 真实经过时间 × 场景流速。
// 实时（1×）/ 加速 / 固定时刻（0）只改变流速，切换时先以当前时刻重新锚定、不回跳；
// 只有「此刻」、初始加载与 WE 首次属性回调会把场景对齐到指定时刻。调试面板与 WE 属性共用这一时钟。
const DAY_PLAY_SECONDS = 30; // 加速 1× 时 30 秒走完 24 小时
const ACCEL_BASE_SPEED = (1440 * 60) / DAY_PLAY_SECONDS; // 加速 1× 的场景倍速（2880×）
const ACCEL_CLOUD_BOOST = 69; // 加速 1× 时的云速倍率
let clockAnchorScene = Date.now();
let clockAnchorPerf = performance.now();

function sceneSpeed() {
  if (state.flowMode === 'fixed') return 0;
  if (state.flowMode === 'accel') return ((1440 * 60) / DAY_PLAY_SECONDS) * state.playSpeed;
  return 1;
}

function currentSceneMs(nowPerf = performance.now()) {
  const speed = sceneSpeed();
  if (speed <= 0) return clockAnchorScene;
  return clockAnchorScene + Math.max(0, nowPerf - clockAnchorPerf) * speed;
}

function anchorClock(sceneMs = currentSceneMs()) {
  clockAnchorScene = sceneMs;
  clockAnchorPerf = performance.now();
}

// 由日期文本 YYYY-MM-DD（空则今天）与分钟数构造本地时间戳
function makeSceneMs(dateText, minutes) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateText || ''));
  const now = new Date();
  const year = match ? Number(match[1]) : now.getFullYear();
  const month = match ? Number(match[2]) - 1 : now.getMonth();
  const day = match ? Number(match[3]) : now.getDate();
  const date = new Date(year, month, day, 0, 0, 0, 0);
  const mm = ((Number(minutes) || 0) % 1440 + 1440) % 1440;
  date.setMinutes(Math.floor(mm), Math.floor((mm % 1) * 60), 0);
  return date.getTime();
}

// 按 state 初始化场景时刻：实时用系统此刻（若指定日期则只替换日期部分）；
// 加速 / 固定时刻从「日期 + 特效时间」开始
function initSceneClockFromState() {
  const now = new Date();
  const dateText = state.date || formatDateOnly(now);
  const minutes = state.flowMode === 'live'
    ? now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60 + now.getMilliseconds() / 60000
    : parseClockMinutes(state.effectTime) ?? parseClockMinutes(DEFAULTS.effectTime);
  anchorClock(makeSceneMs(dateText, minutes));
}
// 随画布宽高比同步的前景山脊曲线与地平线基准（对齐山脊最高点，非 16:9 下也不漂移）
let ridgeProfile = buildRidgeProfile(16 / 9);
let horizonBase = 0.405;
const fgEl = document.getElementById('foreground');
const fgGlintEl = fgEl ? fgEl.querySelector('.fg-glint') : null;
const fgVars = new Map();
let lastFgUpdateAt = 0;

function setFgVar(name, value) {
  if (fgVars.get(name) === value) return;
  fgVars.set(name, value);
  fgEl.style.setProperty(name, value);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

// 前景剪影随实时天色联动：明暗、色温、山脊轮廓光与湖面日月反光
function updateForeground(s) {
  if (!fgEl) return;
  // 加速预览时按 80ms 节流，配合 CSS 过渡保持平滑，避免每帧写 DOM / 重算 SVG 滤镜
  const now = performance.now();
  if (now - lastFgUpdateAt < 80) return;
  lastFgUpdateAt = now;
  const day = s.daylight.factor;
  const warmth = s.daylight.warmth;
  const night = s.night.factor;
  const sunAlt = s.sun.apparentAlt;
  const sunX = 0.5 + FOREGROUND_SKY_SCALE * (s.sun.x - 0.5);
  const moonX = 0.5 + FOREGROUND_SKY_SCALE * (s.moon.x - 0.5);
  const sunInFrame = clamp(1 - Math.max(0, Math.abs(sunX - 0.5) - 0.42) / 0.26, 0, 1);
  const moonInFrame = clamp(1 - Math.max(0, Math.abs(moonX - 0.5) - 0.42) / 0.26, 0, 1);

  // 主体明暗：深夜压暗到 0.30，日出日落 0.7 左右，正午 1.0；低空加暖色
  const brightness = (0.24 + 0.76 * Math.pow(day, 0.58)) * (1 - 0.18 * warmth * day);
  const saturate = 0.72 + 0.36 * day;
  // 暖色：整体 sepia 会把蓝灰山体染成浑浊的褐红（真实暮色里的远山仍是冷蓝灰），
  // 因此只留很轻的一层，暖调主要交给与太阳真实消光色一致的 soft-light 叠加
  const sepia = 0.16 * warmth * clamp(day * 4, 0, 1);

  // 反光色：白天由金橙随太阳升高转暖白，夜间转为银蓝月光
  const sunWarm = clamp(1 - Math.max(sunAlt, 0) / 26, 0, 1);
  const dayWeight = clamp(day * 2.2, 0, 1);
  const glintColor = `rgb(${Math.round(lerp(198, 255, dayWeight))}, ${Math.round(lerp(220, lerp(248, 214, sunWarm), dayWeight))}, ${Math.round(lerp(255, lerp(232, 148, sunWarm), dayWeight))})`;

  // 湖面反光位置与强度：白天太阳主导（低空最强），夜间月亮照面率主导
  const sunGlint = dayWeight * sunInFrame * clamp((sunAlt + 2) / 7, 0, 1)
    * (0.50 + 0.50 * (1 - clamp(sunAlt / 55, 0, 1)));
  const moonGlint = (1 - dayWeight) * moonInFrame * clamp((s.moon.apparentAlt + 1) / 10, 0, 1)
    * (0.22 + 0.72 * s.moon.illumination);
  const glintAlpha = clamp(Math.max(sunGlint, moonGlint) * 1.35, 0, 1);
  const glintX = clamp(dayWeight >= 0.5 ? sunX : moonX, 0.08, 0.92) * 1920;

  const rimBase = clamp(glintAlpha * 0.48 * (0.4 + 0.6 * clamp((sunAlt + 2) / 12, 0, 1)) + (1 - dayWeight) * moonGlint * 0.25, 0, 1);
  // 轮廓光跟随太阳方位：太阳偏西（画面右）亮右侧山脊，偏东（画面左）亮左侧山脊
  const sunSide = clamp((sunX - 0.5) / 0.2, -1, 1);
  const rimAlpha = rimBase * Math.max(0, sunSide);
  const rimLeftAlpha = rimBase * Math.max(0, -sunSide);
  const mistAlpha = clamp(0.55 + 0.45 * day - 0.25 * night, 0, 1);
  const tintWarm = 0.42 * warmth * dayWeight;
  const tintCool = 0.28 * night;

  // 远山大气透视：白天被天空的雾洗淡，日落偏暖，夜间几乎无雾
  const hazeCool = [220, 232, 246];
  const hazeWarm = [246, 206, 170];
  const hazeRgb = hazeCool.map((c, i) => Math.round(lerp(c, hazeWarm[i], warmth)));
  setFgVar('--fg-haze-color', `rgb(${hazeRgb[0]}, ${hazeRgb[1]}, ${hazeRgb[2]})`);
  setFgVar('--fg-haze-alpha', clamp(day * 0.24, 0, 0.3).toFixed(3));

  setFgVar('--fg-brightness', brightness.toFixed(3));
  setFgVar('--fg-saturate', saturate.toFixed(3));
  setFgVar('--fg-sepia', sepia.toFixed(3));
  setFgVar('--fg-glint-color', glintColor);
  setFgVar('--fg-glint-alpha', glintAlpha.toFixed(3));
  setFgVar('--fg-rim-alpha', rimAlpha.toFixed(3));
  setFgVar('--fg-rim-left-alpha', rimLeftAlpha.toFixed(3));
  setFgVar('--fg-mist-alpha', mistAlpha.toFixed(3));
  // 暖色着色用太阳经大气消光后的真实颜色：日落时与天空的橙红调一致，正午接近中性
  const sunTint = s.daylight.tint;
  const warmTint = `rgb(${Math.round(clamp(sunTint[0], 0, 1) * 255)}, ${Math.round(clamp(sunTint[1], 0, 1) * 255)}, ${Math.round(clamp(sunTint[2], 0, 1) * 255)})`;
  setFgVar('--fg-tint-color', tintWarm >= tintCool ? warmTint : '#2a5c9e');
  setFgVar('--fg-tint-alpha', clamp(Math.max(tintWarm, tintCool), 0, 1).toFixed(3));
  if (fgGlintEl) {
    const transform = `translate(${glintX.toFixed(1)} 0)`;
    if (fgGlintEl.getAttribute('transform') !== transform) {
      fgGlintEl.setAttribute('transform', transform);
    }
  }
}

function syncHorizonRemap() {
  ridgeProfile = buildRidgeProfile(getCanvasAspect());
  let peak = 0;
  for (let i = 0; i < ridgeProfile.length; i++) {
    if (ridgeProfile[i] > peak) peak = ridgeProfile[i];
  }
  horizonBase = peak;
  if (renderer) {
    renderer.setRidgeProfile(ridgeProfile);
    renderer.setHorizonRemap(horizonBase, FOREGROUND_SKY_SCALE);
  }
}

// 实际渲染帧率统计：只统计真正执行 renderer.render 的帧（WE 限帧跳过的帧不计入）
let fpsFrames = 0;
let fpsWindowStart = 0;
let currentFps = 0;
let fpsBadge = null;
let fpsValueEl = null;
// ?fps=1 强制显示 / ?fps=0 强制隐藏；未指定时跟随调试模式
const fpsOverride = query.has('fps') ? toBool(query.get('fps')) : null;

function recordFpsFrame(now) {
  if (!fpsWindowStart) fpsWindowStart = now;
  fpsFrames += 1;
  const elapsed = now - fpsWindowStart;
  if (elapsed >= FPS_SAMPLE_MS) {
    currentFps = Math.round((fpsFrames * 1000) / elapsed);
    fpsFrames = 0;
    fpsWindowStart = now;
    if (fpsValueEl) fpsValueEl.textContent = String(currentFps);
  }
}

function syncFpsBadge() {
  const visible = fpsOverride !== null ? fpsOverride : state.debug;
  if (visible && !fpsBadge) {
    fpsBadge = document.createElement('div');
    fpsBadge.id = 'fps-badge';
    fpsBadge.className = 'fps-badge';
    fpsBadge.innerHTML = `<span>FPS</span><b data-role="fps-value">--</b>`;
    document.body.appendChild(fpsBadge);
    fpsValueEl = fpsBadge.querySelector('[data-role="fps-value"]');
  }
  if (fpsBadge) {
    fpsBadge.classList.toggle('is-visible', visible);
    fpsBadge.title = weDetected
      ? `Wallpaper Engine 性能 FPS 上限：${weFps}`
      : `目标 ${getTargetFps()} FPS（${sceneSpeed() > 1 ? '加速预览' : '实时画面'}）`;
    if (fpsValueEl) fpsValueEl.textContent = currentFps ? String(currentFps) : '--';
  }
}

function resolveLocation() {
  return {
    latitude: parseLatitudeInput(state.latitude) ?? DEFAULT_LATITUDE,
    longitude: parseLongitudeInput(state.longitude) ?? DEFAULT_LONGITUDE,
  };
}

// 统一场景时间源：由连续场景时钟驱动（实时 / 加速 / 固定时刻只改变流速，切换不回跳），
// 白天太阳与夜间月亮星空共用这一时间源与真实日月星历
function getSceneDate() {
  return new Date(currentSceneMs());
}

function getCanvasAspect() {
  if (canvas && canvas.clientWidth > 0 && canvas.clientHeight > 0) {
    return canvas.clientWidth / canvas.clientHeight;
  }
  if (window.innerWidth > 0 && window.innerHeight > 0) {
    return window.innerWidth / window.innerHeight;
  }
  return 16 / 9;
}

// 太阳与前景山脊的遮挡判定：日盘露出多少就渲染多少，完全沉入山脊后停止渲染。
// 日盘能量在地平线以下不再塌陷，太阳由「沉入山后」自然消失，而不是在半空凭空不见。
function getSunOcclusion() {
  const s = skyState;
  if (!s) return 0;
  const sunX = 0.5 + FOREGROUND_SKY_SCALE * (s.sun.x - 0.5);
  const sunY = horizonBase + FOREGROUND_SKY_SCALE * s.sun.y;
  const radius = getSunScreenRadius(
    s.sun.apparentAlt,
    s.sun.az,
    currentLocation.latitude,
    getCanvasAspect(),
  );
  if (radius <= 0) return 0;
  return sampleForegroundOcclusion(ridgeProfile, sunX, sunY, radius, SUN_FADE_LEAD);
}

// 把当前天空状态与设置同步到渲染器
function applyRendererState(sceneDate = null) {
  if (!renderer || !skyState) return;
  const s = skyState;
  const date = sceneDate || getSceneDate();
  const seasonKey = state.season === 'auto' ? resolveAutoSeason(date) : state.season;
  renderer.setSeason(SEASON_INDEX[seasonKey] ?? 0);

  // 亮度按场景日光系数衰减（夜间为 0，由月亮星空接管）
  renderer.setBrightness(s.daylight.factor * 100);
  // 实时物理天空始终铺在画布底层
  // 月亮方位与太阳用同一套约定（相对视窗朝向的偏移），夜间云层据此接受月光方向；
  // 月光强度 = 照面率 × 大气消光 × 是否在地平线以上，月亮落下后云只剩城镇光
  const moonAzOff = signedDegrees(s.moon.az - getDefaultSkyYaw(currentLocation.latitude));
  const moonLight = s.moon.aboveHorizon ? clamp(s.moon.illumination * s.moon.visibility, 0, 1) : 0;
  renderer.setSky({
    enabled: true,
    sunAlt: s.sun.apparentAlt,
    sunAzOff: s.sun.azOffset,
    moonAlt: s.moon.apparentAlt,
    moonAzOff,
    moonLight,
  });

  // 天体投影地平线对齐前景剪影最高山脊，画布上方的 #foreground 剪影层遮挡落到山体 / 湖面后的天体；
  // 前景亮度随日光系数平滑变化（夜间自动压暗，与实时夜空协调）
  renderer.setHorizonRemap(horizonBase, FOREGROUND_SKY_SCALE);

  // 太阳圆盘 / 眩光可见度：由前景山脊的遮挡范围决定——日盘露出多少渲染多少，
  // 完全沉入山脊后停止渲染（此时山体已把日盘挡住，日盘不会再半空消失）；切换做 800ms 平滑淡入淡出
  renderer.setSunVisibility(SUN_VISIBILITY * getSunOcclusion());
  updateForeground(s);
}

function refreshSkyState() {
  currentLocation = resolveLocation();
  const date = getSceneDate();
  skyState = getSkyState(date, currentLocation.latitude, currentLocation.longitude, getCanvasAspect());
  lastRefreshTime = performance.now();
  applyRendererState(date);
}

// 月亮 + 星点帧参数：月亮高于地平线即可见，白天按太阳高度与低空消光变淡，星点只在夜间淡入
function getNightParams() {
  if (!skyState) return null;
  const s = skyState;
  // 月亮按屏幕位置与起伏山脊的关系淡出，沉到对应方位的山脊后才消失
  const moonX = 0.5 + FOREGROUND_SKY_SCALE * (s.moon.x - 0.5);
  const moonY = horizonBase + FOREGROUND_SKY_SCALE * s.moon.y;
  const ridgeY = sampleRidgeAt(ridgeProfile, moonX);
  const horizonFade = clamp((moonY - ridgeY + 0.015) / 0.055, 0, 1);
  const moonLight = s.moon.visibility * horizonFade;
  return {
    time: performance.now() / 1000,
    moonX: s.moon.x,
    moonY: s.moon.y,
    night: s.night.factor,
    stars: s.night.skyStars,
    moonLight,
    spin: s.moon.libration,
    sky: (s.celestial.lst * Math.PI) / 180,
    phase: s.moon.phaseAngle,
    phaseDir: s.moon.phaseDir,
    latitude: currentLocation.latitude,
  };
}

// 云层时间倍率：云始终按自己的风速漂移；加速预览时额外叠加一段快进，
// 让云像延时摄影里那样奔跑，而不是与飞驰的太阳脱节（实时模式下倍率恒为 1）
// 加速 1×（2880 倍速）取云速倍率 70：一天之内云横穿画面约四次，正是延时摄影里云的跑法；
// 再高的播放倍速按开方压缩并封顶，避免云纹细演化过快而糊成噪点。
function getCloudRate() {
  const speed = sceneSpeed();
  if (speed <= 1) return 1;
  const k = Math.min(speed / ACCEL_BASE_SPEED, 2.5);
  return 1 + ACCEL_CLOUD_BOOST * Math.pow(k, 0.6);
}

function drawFrame(now) {
  if (destroyed) return;
  rafId = requestAnimationFrame(drawFrame);
  // 按目标 FPS 限帧：用累加目标时刻对齐刷新节拍，平均帧率准确，
  // 且不会因固定阈值在非整数倍刷新率下偏慢（例如 160Hz 屏上限 30fps）
  const interval = 1000 / getTargetFps();
  if (!nextPacedAt || now > nextPacedAt + interval * 4) nextPacedAt = now;
  if (now + 1 < nextPacedAt) return;
  nextPacedAt += interval;
  if (nextPacedAt < now) nextPacedAt = now + interval;
  if (!skyState || sceneSpeed() > 1) {
    // 加速预览时每帧重算，与渲染帧同步，避免画面跳帧
    refreshSkyState();
  }
  if (renderer) {
    const dt = lastDrawTime ? Math.min(0.2, Math.max(0, (now - lastDrawTime) / 1000)) : 0;
    lastDrawTime = now;
    renderer.render(dt, getNightParams(), getCloudRate());
    recordFpsFrame(now);
  }
}

function handleResize() {
  if (renderer) {
    renderer.resize(window.innerWidth, window.innerHeight);
  }
  syncHorizonRemap();
  refreshSkyState();
}

function handleContextRestored() {
  if (destroyed) return;
  const next = createWeatherRenderer({ canvas, onContextRestored: handleContextRestored });
  if (!next) return;
  if (renderer) {
    renderer.destroy();
  }
  renderer = next;
  renderer.resize(window.innerWidth, window.innerHeight);
  syncHorizonRemap();
  refreshSkyState();
}

function init() {
  renderer = createWeatherRenderer({ canvas, onContextRestored: handleContextRestored });
  if (!renderer) {
    console.warn('当前环境不支持 WebGL，仅显示静态背景');
    return;
  }
  renderer.resize(window.innerWidth, window.innerHeight);
  syncHorizonRemap();
  refreshSkyState();
  rafId = requestAnimationFrame(drawFrame);
}

// Wallpaper Engine 属性面板回调
// WE 启动后会很快回调 applyUserProperties，以此识别当前处于 WE 环境；
// 若一段时间内从未收到回调，则视为非 WE 环境（普通浏览器预览），默认显示调试悬浮窗。
let weDetected = false;
let wePropsReady = false;
let weFps = WE_DEFAULT_FPS;

function getTargetFps() {
  return weDetected ? weFps : sceneSpeed() > 1 ? BROWSER_ACCEL_FPS : BROWSER_REALTIME_FPS;
}
const WE_DETECT_TIMEOUT_MS = 800;
window.wallpaperPropertyListener = {
  // WE 通过通用属性上报「性能 → FPS」设置（网页壁纸不会由 WE 自动限帧，需要自己按该值节流）
  applyGeneralProperties(properties) {
    weDetected = true;
    syncFpsBadge();
    if (properties && properties.fps !== undefined && properties.fps !== null) {
      const v = Number(properties.fps);
      if (Number.isFinite(v) && v > 0) {
        weFps = clamp(Math.round(v), WE_FPS_MIN, WE_FPS_MAX);
        nextPacedAt = 0;
        syncFpsBadge();
      }
    }
  },
  applyUserProperties(properties) {
    weDetected = true;
    syncFpsBadge();
    if (!properties) {
      return;
    }
    // 先记录改动前的场景时刻（仍按旧流速计算），后续改日期 / 时间 / 流速都以它为新锚点
    const prevSceneMs = currentSceneMs();
    const changed = [];
    for (const key of Object.keys(DEFAULTS)) {
      if (properties[key] && properties[key].value !== undefined) {
        const next = normalize(key, properties[key].value);
        if (state[key] !== next) {
          state[key] = next;
          changed.push(key);
        }
      }
    }
    if (!wePropsReady) {
      // 首次回调：按 WE 属性初始化场景时刻（实时对齐系统此刻；加速 / 固定从「日期 + 特效时间」开始）
      wePropsReady = true;
      initSceneClockFromState();
      nextPacedAt = 0;
      syncFpsBadge();
    } else {
      applyWeClockChanges(changed, prevSceneMs);
    }
    if (changed.length) {
      syncDebugUI();
      if (debugPanel) debugPanel.sync();
    }
    refreshSkyState();
  },
};

// WE 属性改动作用于共享场景时钟：日期 / 特效时间作为跳转目标（改日期保时分秒、改时间保日期），
// 流速与倍率只改流速；统一从改动前的场景时刻（prevSceneMs）重新锚定，切换流速不回跳
function applyWeClockChanges(changed, prevSceneMs) {
  if (!changed.length) return;
  let sceneMs = prevSceneMs;
  if (changed.includes('date')) {
    const cur = new Date(sceneMs);
    const dateText = state.date || formatDateOnly(cur);
    sceneMs = makeSceneMs(
      dateText,
      cur.getHours() * 60 + cur.getMinutes() + cur.getSeconds() / 60 + cur.getMilliseconds() / 60000,
    );
  }
  if (changed.includes('effectTime')) {
    const cur = new Date(sceneMs);
    sceneMs = makeSceneMs(
      formatDateOnly(cur),
      parseClockMinutes(state.effectTime) ?? parseClockMinutes(DEFAULTS.effectTime),
    );
  }
  const clockKeys = ['date', 'effectTime', 'flowMode', 'playSpeed'];
  if (clockKeys.some((key) => changed.includes(key))) {
    anchorClock(sceneMs);
    nextPacedAt = 0;
    syncFpsBadge();
  }
}

window.addEventListener('resize', handleResize);

// 每 30 秒按当前时间重算日月位置与晨昏；唤醒 / 切回可见时立即刷新
const skyTimer = setInterval(() => {
  if (!destroyed) refreshSkyState();
}, SKY_REFRESH_MS);

function handleVisible() {
  if (document.visibilityState === 'visible') {
    refreshSkyState();
  }
}
document.addEventListener('visibilitychange', handleVisible);
window.addEventListener('focus', handleVisible);
window.addEventListener('pageshow', handleVisible);

window.addEventListener('beforeunload', () => {
  destroyed = true;
  clearInterval(skyTimer);
  cancelAnimationFrame(rafId);
  if (renderer) {
    renderer.destroy();
    renderer = null;
  }
});

initSceneClockFromState();
init();

// ---------------------------------------------------------------------------
// 调试面板：由 WE 面板「显示调试」设置项（state.debug）控制；
// 开启后在页面右下角添加设置按钮，点击弹出 / 收起调试面板悬浮窗。
// 本地开发默认开启并展开（?debug=0 隐藏，?debug=1 开启），方便直接调参。
// 控件直接修改 state 并重算天空，等价于在 WE 面板里拖动设置。
// ---------------------------------------------------------------------------
function formatDateOnly(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function getDebugReadout() {
  if (!skyState) return null;
  const s = skyState;
  const date = getSceneDate();
  const pad = (n) => String(n).padStart(2, '0');
  return {
    clock: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
    seasonKey: state.season === 'auto' ? resolveAutoSeason(date) : state.season,
    sunAlt: s.sun.apparentAlt,
    sunAz: s.sun.az,
    moonAlt: s.moon.apparentAlt,
    moonIllum: s.moon.illumination,
    dayFactor: s.daylight.factor,
    stars: s.night.skyStars,
    fps: currentFps,
  };
}

let debugPanel = null;
let debugButton = null;

// ---------------------------------------------------------------------------
// 四季节气日期：按太阳视黄经求二分二至（春分 0°、夏至 90°、秋分 180°、冬至 270°）的本地日期
// 点击调试面板的季节按钮时跳到对应节气当天，时分秒保持当前场景不变
// ---------------------------------------------------------------------------
const SEASON_TERM_LONGITUDE = { spring: 0, summer: 90, autumn: 180, winter: 270 };
const solarTermCache = new Map();

function findSolarTermDate(year, targetLongitude) {
  const cacheKey = `${year}|${targetLongitude}`;
  if (solarTermCache.has(cacheKey)) return solarTermCache.get(cacheKey);
  const sunLongitudeAt = (ms) => getSunEquatorial(ms / 86400000 + 2440587.5).lambda;
  // 太阳黄经与目标节气的有符号差（-180~180°），黄经每天约增加 0.9856°
  const diffAt = (ms) => ((sunLongitudeAt(ms) - targetLongitude + 540) % 360) - 180;
  let prevT = Date.UTC(year, 0, 1);
  let prev = diffAt(prevT);
  let result = null;
  for (let t = prevT + 86400000; t <= Date.UTC(year + 1, 0, 1); t += 86400000) {
    const cur = diffAt(t);
    if (prev <= 0 && cur > 0 && cur - prev < 10) {
      let lo = prevT;
      let hi = t;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (diffAt(mid) <= 0) lo = mid;
        else hi = mid;
      }
      const instant = new Date((lo + hi) / 2);
      result = new Date(instant.getFullYear(), instant.getMonth(), instant.getDate());
      break;
    }
    prevT = t;
    prev = cur;
  }
  solarTermCache.set(cacheKey, result);
  return result;
}

// 返回该季节在当前场景年份对应的节气日期（本地零点），用于把场景日期跳到节气当天
function getSeasonTermDate(seasonKey) {
  const longitude = SEASON_TERM_LONGITUDE[seasonKey];
  if (longitude === undefined) return null;
  return findSolarTermDate(getSceneDate().getFullYear(), longitude);
}

function destroyDebugUI() {
  if (debugPanel) {
    debugPanel.destroy();
    debugPanel = null;
  }
  if (debugButton) {
    debugButton.remove();
    debugButton = null;
  }
}

// 按 state.debug 增删右下角设置按钮与调试面板；autoOpen 仅在初始加载时使用
function syncDebugUI({ autoOpen = false } = {}) {
  syncFpsBadge();
  if (!state.debug) {
    destroyDebugUI();
    return;
  }
  if (!debugButton) {
    debugButton = createDebugButton({
      onClick() {
        if (debugPanel) debugPanel.toggle();
      },
    });
    document.body.appendChild(debugButton);
  }
  if (!debugPanel) {
    debugPanel = createDebugPanel({
      state,
      normalize,
      getSceneMs: () => currentSceneMs(),
      getReadout: getDebugReadout,
      // 时间流速 / 倍率：只改变流速，先以当前时刻锚定，切换不回跳
      onFlowModeChange(mode) {
        anchorClock();
        state.flowMode = normalize('flowMode', mode);
        nextPacedAt = 0;
        syncFpsBadge();
        refreshSkyState();
      },
      onPlaySpeedChange(speed) {
        anchorClock();
        state.playSpeed = normalize('playSpeed', speed);
        nextPacedAt = 0;
        syncFpsBadge();
        refreshSkyState();
      },
      // 拖动特效时间滑块 / 点快捷时段：停止流逝并锁定为固定时刻
      onFixedTime(minutes) {
        const cur = new Date(currentSceneMs());
        const dateText = formatDateOnly(cur);
        const m = ((Number(minutes) || 0) % 1440 + 1440) % 1440;
        state.flowMode = 'fixed';
        state.date = dateText;
        state.effectTime = minutesToClockText(m);
        anchorClock(makeSceneMs(dateText, m));
        nextPacedAt = 0;
        syncFpsBadge();
        refreshSkyState();
      },
      // 「此刻」是唯一跳回系统真实日期与时刻的入口，并恢复 1× 实时
      onNow() {
        const now = new Date();
        state.flowMode = 'live';
        state.date = formatDateOnly(now);
        state.effectTime = minutesToClockText(now.getHours() * 60 + now.getMinutes());
        anchorClock(now.getTime());
        nextPacedAt = 0;
        syncFpsBadge();
        refreshSkyState();
      },
      // 切换日期保留当前时分秒
      onDateChange(text) {
        const cur = new Date(currentSceneMs());
        const dateText = normalize('date', text) || formatDateOnly(cur);
        state.date = dateText;
        anchorClock(makeSceneMs(
          dateText,
          cur.getHours() * 60 + cur.getMinutes() + cur.getSeconds() / 60 + cur.getMilliseconds() / 60000,
        ));
        nextPacedAt = 0;
        syncFpsBadge();
        refreshSkyState();
      },
      // 点击季节：春 / 夏 / 秋 / 冬 跳到对应节气当天（春分 / 夏至 / 秋分 / 冬至），时分秒保持不变
      onSeasonSelect(seasonKey) {
        state.season = normalize('season', seasonKey);
        if (seasonKey !== 'auto') {
          const target = getSeasonTermDate(seasonKey);
          if (target) {
            const cur = new Date(currentSceneMs());
            const dateText = formatDateOnly(target);
            state.date = dateText;
            anchorClock(makeSceneMs(
              dateText,
              cur.getHours() * 60 + cur.getMinutes() + cur.getSeconds() / 60 + cur.getMilliseconds() / 60000,
            ));
            nextPacedAt = 0;
            syncFpsBadge();
          }
        }
        refreshSkyState();
      },
      onLocationChange() {
        refreshSkyState();
      },
      onReset() {
        const keepDebug = state.debug;
        Object.assign(state, DEFAULTS);
        state.debug = keepDebug;
        anchorClock(Date.now());
        nextPacedAt = 0;
        syncFpsBadge();
        refreshSkyState();
      },
    });
    if (autoOpen) debugPanel.open();
  }
}

// 本地开发默认开启调试并展开；WE 面板打开「显示调试」时只添加按钮，由用户点击弹出面板
const devDebugDefault = isDevDebugDefault(query);
if (devDebugDefault) {
  state.debug = true;
}
syncDebugUI({ autoOpen: state.debug && (devDebugDefault || query.get('debug') === '1') });

// 非 WE 环境（普通浏览器打开构建产物 / 预览页）默认显示调试悬浮窗：
// 等待一小段时间确认没有 WE 的 applyUserProperties 回调后开启并展开；?debug=0 可显式关闭
if (!state.debug && !query.has('debug')) {
  window.setTimeout(() => {
    if (destroyed || weDetected) return;
    state.debug = true;
    syncDebugUI({ autoOpen: true });
  }, WE_DETECT_TIMEOUT_MS);
}
