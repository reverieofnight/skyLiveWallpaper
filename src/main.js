import './style.css';
import { createWeatherRenderer } from './weatherRenderer.js';
import {
  getSkyState,
  parseLatitudeInput,
  parseLongitudeInput,
  DEFAULT_LATITUDE,
  DEFAULT_LONGITUDE,
} from './weather/daylight.js';
import { SEASON_INDEX, resolveAutoSeason } from './weather/season.js';
import { FOREGROUND_HORIZON_Y, FOREGROUND_SKY_SCALE } from './weather/skyView.js';
import { getSunEquatorial } from './weather/ephemeris.js';
import { createDebugButton, createDebugPanel, isDevDebugDefault } from './debugPanel.js';

// 与 Wallpaper Engine project.json 对应的属性默认值
const DEFAULTS = {
  season: 'auto',
  latitude: '35',
  longitude: '120',
  debug: false,
};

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
    case 'latitude':
    case 'longitude':
      return String(raw ?? '').trim();
    default:
      return raw;
  }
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
let forcedDate = null;

// 开发 / 预览时可用 URL 参数覆盖（?season=summer&date=2026-06-21&latitude=35&debug=1）
const query = new URLSearchParams(window.location.search);
for (const key of Object.keys(DEFAULTS)) {
  if (query.has(key)) {
    state[key] = normalize(key, query.get(key));
  }
}
if (query.has('date')) {
  forcedDate = parseDateOnly(query.get('date'));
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
// 调试面板维护的连续场景时钟（毫秒时间戳）：实时 / 加速只改变它的流速，切换时不回跳；
// 为 null 时直接跟随系统真实时间
let sceneClockMs = null;
let lastDaylightVar = '';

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
      : `目标 ${getTargetFps()} FPS（${accelPlaying ? '加速预览' : '实时画面'}）`;
    if (fpsValueEl) fpsValueEl.textContent = currentFps ? String(currentFps) : '--';
  }
}

function resolveLocation() {
  return {
    latitude: parseLatitudeInput(state.latitude) ?? DEFAULT_LATITUDE,
    longitude: parseLongitudeInput(state.longitude) ?? DEFAULT_LONGITUDE,
  };
}

// 统一场景时间源：始终跟随系统真实时间连续流逝；调试面板开启时由连续场景时钟驱动
// （实时 / 加速只改变流速，切换不回跳），URL ?date=YYYY-MM-DD 可固定预览日期。
// 白天太阳与夜间月亮星空共用这一时间源与真实日月星历
function getSceneDate() {
  if (sceneClockMs !== null) {
    return new Date(sceneClockMs);
  }
  const now = new Date();
  if (forcedDate) {
    const date = new Date(forcedDate.getTime());
    date.setHours(now.getHours(), now.getMinutes(), now.getSeconds(), 0);
    return date;
  }
  return now;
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
  renderer.setSky({ enabled: true, sunAlt: s.sun.apparentAlt, sunAzOff: s.sun.azOffset });

  // 天体投影地平线对齐前景剪影最高山脊，画布上方的 #foreground 剪影层遮挡落到山体 / 湖面后的天体；
  // 前景亮度随日光系数平滑变化（夜间自动压暗，与实时夜空协调）
  renderer.setHorizonRemap(FOREGROUND_HORIZON_Y, FOREGROUND_SKY_SCALE);
  // 只在值变化时写 DOM，避免无谓的样式重算
  const daylightText = s.daylight.factor.toFixed(3);
  if (daylightText !== lastDaylightVar) {
    document.documentElement.style.setProperty('--sky-daylight', daylightText);
    lastDaylightVar = daylightText;
  }

  // 太阳圆盘 / 眩光可见度：夜间随日光系数衰减为 0，由月亮星空接管；日夜切换做 800ms 平滑淡入淡出
  renderer.setSunVisibility(s.daylight.factor > 0.001 ? SUN_VISIBILITY : 0);
}

// sceneTime 传 Date / 毫秒时间戳时更新连续场景时钟（每帧调用）；传 null 退出连续时刻；省略则沿用当前时刻
function refreshSkyState(sceneTime) {
  if (sceneTime !== undefined) {
    sceneClockMs = sceneTime === null
      ? null
      : sceneTime instanceof Date
        ? sceneTime.getTime()
        : Number(sceneTime);
  }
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
  const horizonFade = clamp((s.moon.apparentAlt + 1.5) / 3.5, 0, 1);
  const moonLight = s.moon.aboveHorizon ? s.moon.visibility * horizonFade : 0;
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
  if (!skyState) {
    refreshSkyState();
  }
  if (renderer) {
    const dt = lastDrawTime ? Math.min(0.2, Math.max(0, (now - lastDrawTime) / 1000)) : 0;
    lastDrawTime = now;
    renderer.render(dt, getNightParams());
    recordFpsFrame(now);
  }
}

function handleResize() {
  if (renderer) {
    renderer.resize(window.innerWidth, window.innerHeight);
  }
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
  refreshSkyState();
}

function init() {
  renderer = createWeatherRenderer({ canvas, onContextRestored: handleContextRestored });
  if (!renderer) {
    console.warn('当前环境不支持 WebGL，仅显示静态背景');
    return;
  }
  renderer.resize(window.innerWidth, window.innerHeight);
  refreshSkyState();
  rafId = requestAnimationFrame(drawFrame);
}

// Wallpaper Engine 属性面板回调
// WE 启动后会很快回调 applyUserProperties，以此识别当前处于 WE 环境；
// 若一段时间内从未收到回调，则视为非 WE 环境（普通浏览器预览），默认显示调试悬浮窗。
let weDetected = false;
let weFps = WE_DEFAULT_FPS;
let accelPlaying = false;

function getTargetFps() {
  return weDetected ? weFps : accelPlaying ? BROWSER_ACCEL_FPS : BROWSER_REALTIME_FPS;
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
    let changed = false;
    for (const key of Object.keys(DEFAULTS)) {
      if (properties[key] && properties[key].value !== undefined) {
        const next = normalize(key, properties[key].value);
        if (state[key] !== next) {
          state[key] = next;
          changed = true;
        }
      }
    }
    if (changed) {
      syncDebugUI();
      if (debugPanel) debugPanel.sync();
      refreshSkyState();
    }
  },
};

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
      defaults: DEFAULTS,
      normalize,
      onChange: refreshSkyState,
      onDateChange(text) {
        forcedDate = parseDateOnly(text);
        refreshSkyState();
      },
      // 点击季节：把日期跳到该季节的节气当天（春分 / 夏至 / 秋分 / 冬至），时刻保持不变
      onSeasonSelect(seasonKey) {
        const target = getSeasonTermDate(seasonKey);
        if (!target) return '';
        forcedDate = target;
        return formatDateOnly(target);
      },
      initialDate: forcedDate ? formatDateOnly(forcedDate) : '',
      getReadout: getDebugReadout,
      onFlowStateChange(fast) {
        accelPlaying = fast;
        nextPacedAt = 0;
        syncFpsBadge();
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
