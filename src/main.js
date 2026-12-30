import './style.css';
import { createWeatherRenderer } from './weatherRenderer.js';
import {
  getSkyState,
  parseClockMinutes,
  parseLatitudeInput,
  parseLongitudeInput,
  makeClockDate,
  SUNNY_DEFAULT_CLOCK_MINUTES,
  DEFAULT_LATITUDE,
  DEFAULT_LONGITUDE,
} from './weather/daylight.js';
import { SEASON_INDEX, resolveAutoSeason } from './weather/season.js';

// 与 Wallpaper Engine project.json 对应的属性默认值
const DEFAULTS = {
  enabled: true,
  skyBackdrop: true,
  brightness: 100,
  intensity: 100,
  season: 'auto',
  daylight: true,
  effectTime: '13:30',
  latitude: '35',
  longitude: '120',
};

// 与主项目一致的晴天强度到光效比例映射：10% ~ 300% 对应 6 ~ 36 的粒子比例
const SUNNY_COUNT_MIN = 6;
const SUNNY_COUNT_MAX = 36;
const BRIGHTNESS_MIN = 20;
const BRIGHTNESS_MAX = 200;
const INTENSITY_MIN = 10;
const INTENSITY_MAX = 300;
const FPS_LIMIT = 30;
const SKY_REFRESH_MS = 30 * 1000;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function toBool(raw) {
  return raw === true || raw === 'true' || raw === 1 || raw === '1';
}

function normalize(key, raw) {
  switch (key) {
    case 'enabled':
    case 'skyBackdrop':
    case 'daylight':
      return toBool(raw);
    case 'brightness': {
      const n = Number(raw);
      return Number.isFinite(n) ? clamp(n, BRIGHTNESS_MIN, BRIGHTNESS_MAX) : DEFAULTS.brightness;
    }
    case 'intensity': {
      const n = Number(raw);
      return Number.isFinite(n) ? clamp(n, INTENSITY_MIN, INTENSITY_MAX) : DEFAULTS.intensity;
    }
    case 'season':
      return raw === 'auto' || raw in SEASON_INDEX ? raw : 'auto';
    case 'effectTime': {
      const text = String(raw ?? '').trim();
      return parseClockMinutes(text) != null ? text : DEFAULTS.effectTime;
    }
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

// 开发 / 预览时可用 URL 参数覆盖（?skyBackdrop=0&daylight=0&effectTime=12:00&date=2026-06-21&season=summer）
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
let lastPacedDraw = 0;
let lastRefreshTime = 0;
let destroyed = false;

function isSkyBackdropActive() {
  return state.enabled && state.skyBackdrop;
}

function resolveLocation() {
  return {
    latitude: parseLatitudeInput(state.latitude) ?? DEFAULT_LATITUDE,
    longitude: parseLongitudeInput(state.longitude) ?? DEFAULT_LONGITUDE,
  };
}

// 统一场景时间源：开启「随时间变化」取当前时刻；关闭后取「特效时间」对应的时刻（无效回退 13:30）。
// 白天太阳与夜间月亮星空共用这一时间源与真实日月星历
function getSceneDate() {
  if (!state.daylight) {
    const minutes = parseClockMinutes(state.effectTime) ?? SUNNY_DEFAULT_CLOCK_MINUTES;
    return makeClockDate(minutes, forcedDate ?? new Date());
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

function resolveSunnyActive(intensity) {
  const t = (clamp(intensity, INTENSITY_MIN, INTENSITY_MAX) - INTENSITY_MIN) / (INTENSITY_MAX - INTENSITY_MIN);
  const count = Math.round(SUNNY_COUNT_MIN + (SUNNY_COUNT_MAX - SUNNY_COUNT_MIN) * t);
  return count / SUNNY_COUNT_MAX;
}

// 把当前天空状态与设置同步到渲染器
function applyRendererState() {
  if (!renderer || !skyState) return;
  const s = skyState;
  const date = getSceneDate();
  const seasonKey = state.season === 'auto' ? resolveAutoSeason(date) : state.season;
  renderer.setSeason(SEASON_INDEX[seasonKey] ?? 0);

  // 与主项目一致：面板亮度按场景日光系数衰减（夜间为 0，由月亮星空接管）
  const appliedBrightness = state.enabled ? state.brightness * s.daylight.factor : 0;
  renderer.setBrightness(appliedBrightness);
  renderer.setSunAnchor(s.sun.x, s.sun.y, s.sun.apparentAlt);
  renderer.setSunTint(s.daylight.tint);

  const skyActive = isSkyBackdropActive();
  if (skyActive) {
    renderer.setSkyBackdrop({
      enabled: true,
      sunAlt: s.sun.apparentAlt,
      sunAzOff: s.sun.azOffset,
    });
  } else {
    renderer.setSkyBackdrop({ enabled: false });
  }

  // 夜间晴天停掉太阳光效但保留月亮星空；天空背景开启时仍由物理天空绘制夜色
  const sunnyActive = state.enabled && appliedBrightness > 0.001 ? resolveSunnyActive(state.intensity) : 0;
  renderer.setSunnyActive(sunnyActive);
}

function refreshSkyState() {
  currentLocation = resolveLocation();
  skyState = getSkyState(getSceneDate(), currentLocation.latitude, currentLocation.longitude, getCanvasAspect());
  lastRefreshTime = performance.now();
  applyRendererState();
}

// 月亮 + 星点帧参数：月亮高于地平线即可见，白天按太阳高度与低空消光变淡，星点只在夜间淡入
function getNightParams() {
  if (!state.enabled || !skyState) return null;
  const s = skyState;
  const skyActive = isSkyBackdropActive();
  const horizonFade = clamp((s.moon.apparentAlt + 1.5) / 3.5, 0, 1);
  const moonLight = s.moon.aboveHorizon ? s.moon.visibility * horizonFade : 0;
  return {
    time: performance.now() / 1000,
    moonX: s.moon.x,
    moonY: s.moon.y,
    night: s.night.factor,
    stars: skyActive ? s.night.skyStars : s.night.stars,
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
  // 晴天光效与云层变化缓慢，限制到 30 帧省电
  if (lastPacedDraw && now - lastPacedDraw < 1000 / FPS_LIMIT - 4) {
    return;
  }
  if (!skyState) {
    refreshSkyState();
  }
  if (renderer) {
    const dt = lastDrawTime ? Math.min(0.2, Math.max(0, (now - lastDrawTime) / 1000)) : 0;
    lastDrawTime = now;
    lastPacedDraw = now;
    renderer.render(dt, getNightParams());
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
window.wallpaperPropertyListener = {
  applyUserProperties(properties) {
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
