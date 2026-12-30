// 晴天昼夜与真实天空状态：基于 ephemeris.js 的太阳 / 月亮星历与 skyView.js 的桌面视角投影，
// 计算日光强弱、色温、夜色、日月在画布中的位置，以及月相、亮面朝向与大气消光。
// 白天太阳与夜间月亮星空共用同一套时间与坐标来源，因此「日月同天」会自然出现：
// 只要太阳与月亮同时高于地平线且落在视窗内，两者就会同时显示。

import {
  DEFAULT_LATITUDE,
  DEFAULT_LONGITUDE,
  clamp,
  signedDegrees,
  normalizeLatitude,
  normalizeLongitude,
  getCelestialState,
} from './ephemeris.js';
import { projectSkyPosition, getProjectedPhaseDirection, getDefaultSkyYaw, atmosphericExtinction, SKY_VIEW_ASPECT } from './skyView.js';

export { DEFAULT_LATITUDE, DEFAULT_LONGITUDE };

// 民用晨昏蒙影：太阳中心位于地平线下 6°
export const TWILIGHT_ANGLE = 6;
// 晨昏蒙影时段内日光系数的峰值：与白昼曲线在日出 / 日落处衔接。
// 低空日光不再压到几乎不可见：太阳贴地平线时圆盘应已清晰可见，随后随高度快速变亮。
export const TWILIGHT_MAX_FACTOR = 0.3;
// 日出后日光系数上升的特征高度角（度）：太阳高度每升高约 9°，亮度衰减为剩余差距的 e^-1；
// 即 0°→2°→5°→10° 快速变亮，20° 后基本趋近白昼，避免低空长时间停留在暗弱的灰橙圆盘。
const DAYLIGHT_RISE_SCALE = 9;
// 日光色温：正午接近中性偏暖白；低空按大气消光（气团越大蓝绿衰减越强）连续过渡到金橙、深橙红
const TINT_NOON = [1.0, 0.985, 0.94];
// 低空消光增量（相对红通道，单位：每单位气团的光学厚度差，量级对应约 0.03~0.08 的垂直光学厚度）。
// 清晨略偏金橙、傍晚更偏橙红；二者在太阳接近正午（气团≈1）时差异自然消失，切换处由时角平滑混合。
const EXTINCTION_MORNING = { green: 0.0162, blue: 0.0346 };
const EXTINCTION_EVENING = { green: 0.025, blue: 0.052 };
// 旧版暖色指数仅保留给 warmth 字段（外部兼容）
const TINT_WARM_EXPONENT = 1.6;

function smoothstep01(t) {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

// 大气质量（Kasten & Young 1989 经验式）：太阳在地平线处约 38，天顶约 1
function airMass(altitudeDeg) {
  const h = Math.max(altitudeDeg, 0);
  return 1 / (Math.sin((h * Math.PI) / 180) + 0.50572 * Math.pow(h + 6.07995, -1.6364));
}

function localMinutes(date) {
  return date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60 + date.getMilliseconds() / 60000;
}

// 由太阳高度角计算日光系数与色温（0 = 夜间，白昼随高度角上升至 1）
function computeLightState(celestial, date, latitude, longitude) {
  const sunAlt = celestial.sun.apparentAlt;
  let factor = 0;
  if (sunAlt >= 0) {
    // 日出后按指数趋近满亮度：地平线处承接蒙影峰值，随后快速变亮（不再长时间停在 6% 左右的暗弱状态）
    const above = 1 - Math.exp(-sunAlt / DAYLIGHT_RISE_SCALE);
    factor = TWILIGHT_MAX_FACTOR + (1 - TWILIGHT_MAX_FACTOR) * above;
  } else if (sunAlt > -TWILIGHT_ANGLE) {
    factor = TWILIGHT_MAX_FACTOR * smoothstep01((sunAlt + TWILIGHT_ANGLE) / TWILIGHT_ANGLE);
  }
  if (factor <= 0) {
    return { factor: 0, tint: [1, 1, 1], progress: 0, warmth: 0 };
  }
  const warmth = Math.pow(clamp(1 - Math.max(sunAlt, 0) / 32, 0, 1), TINT_WARM_EXPONENT);
  // 时角为负 = 上午（偏晨光），为正 = 下午（偏暮色）；在正午前后 ±10° 内平滑混合两套消光系数
  const hourAngle = signedDegrees(celestial.lst - celestial.sun.ra);
  const eveningMix = smoothstep01((hourAngle + 10) / 20);
  const dGreen = EXTINCTION_MORNING.green + (EXTINCTION_EVENING.green - EXTINCTION_MORNING.green) * eveningMix;
  const dBlue = EXTINCTION_MORNING.blue + (EXTINCTION_EVENING.blue - EXTINCTION_MORNING.blue) * eveningMix;
  // 斜程光学厚度 = 相对增量 × (气团 - 1)：红通道为基准 1，绿 / 蓝按指数衰减，
  // 得到连续的深橙红（贴地平线）→ 金橙 → 暖白（升高后）色温渐变，比线性暖色插值更接近真实日出日落。
  const extraAirMass = Math.max(airMass(sunAlt) - 1, 0);
  const tint = [
    TINT_NOON[0],
    TINT_NOON[1] * Math.exp(-dGreen * extraAirMass),
    TINT_NOON[2] * Math.exp(-dBlue * extraAirMass),
  ];
  const { sunrise, sunset } = getSunTimes(date, latitude, longitude);
  const span = sunset - sunrise;
  const progress = span > 0.001 ? clamp((localMinutes(date) - sunrise) / span, 0, 1) : 0.5;
  return { factor, tint, progress, warmth };
}

// 夜色强度：太阳低于地平线下 6° 后为 1，日出前 / 日落后在蒙影段平滑过渡（控制月晕等夜间元素）
function computeNightFactor(sunAlt) {
  if (sunAlt >= 0) {
    return 0;
  }
  if (sunAlt <= -TWILIGHT_ANGLE) {
    return 1;
  }
  return 1 - smoothstep01((sunAlt + TWILIGHT_ANGLE) / TWILIGHT_ANGLE);
}

// 星光可见度 0~1：与太阳的出现 / 隐去交叉淡出。
// 壁纸背景不会像真实晨光那样整片变亮，若沿用真实蒙影曲线，星星会在太阳升起前就提前隐去；
// 因此让太阳中心贴近地平线时星空仍保持接近满亮，随后在太阳升到约 5° 的过程中平滑淡出，
// 傍晚则对称地在太阳落到 5° 以下时逐渐浮现。
const STAR_FADE_START_ALT = -1; // 低于此高度：星空满亮（太阳尚未真正露面）
const STAR_FADE_END_ALT = 5; // 高于此高度：白昼，星星完全隐去
function computeStarVisibility(sunAlt) {
  return 1 - smoothstep01((sunAlt - STAR_FADE_START_ALT) / (STAR_FADE_END_ALT - STAR_FADE_START_ALT));
}

// 天空背景模式（遮盖壁纸、显示真实天色）下的星光可见度：
// 天空本身会随太阳升高由深蓝泛亮直到天亮，星星因此可以按真实晨昏在太阳露面之前先淡出
// （太阳高度 -8° 时满亮、0° 即日出前后完全隐去），与天空变亮的过程自然一致。
const SKY_STAR_FADE_START_ALT = -8;
const SKY_STAR_FADE_END_ALT = 0;
function computeSkyStarVisibility(sunAlt) {
  return 1 - smoothstep01((sunAlt - SKY_STAR_FADE_START_ALT) / (SKY_STAR_FADE_END_ALT - SKY_STAR_FADE_START_ALT));
}

// 某一天的日出、日落、民用晨昏蒙影起止时刻（单位：当天 0 点起的本地时钟分钟数）
// 通过真实星历的太阳高度角求零点，已包含均时差、黄赤交角、经度与纬度的完整影响
const sunTimesCache = new Map();
export function getSunTimes(date = new Date(), latitude = DEFAULT_LATITUDE, longitude = DEFAULT_LONGITUDE) {
  const lat = normalizeLatitude(latitude);
  const lon = normalizeLongitude(longitude);
  const dayKey = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}|${lat.toFixed(3)}|${lon.toFixed(3)}`;
  const cached = sunTimesCache.get(dayKey);
  if (cached) {
    return cached;
  }
  const base = new Date(date.getTime());
  base.setHours(0, 0, 0, 0);
  const sunAltAt = (minute) => {
    const d = new Date(base.getTime() + minute * 60000);
    return getCelestialState(d, lat, lon).sun.apparentAlt;
  };
  // 在 0~1440 分钟内找太阳高度角穿过 threshold 的时刻（支持极昼 / 极夜）
  const crossings = (threshold) => {
    const hits = [];
    let prev = sunAltAt(0) - threshold;
    for (let m = 5; m <= 1440; m += 5) {
      const curr = sunAltAt(m) - threshold;
      if ((prev <= 0 && curr > 0) || (prev >= 0 && curr < 0)) {
        let lo = m - 5;
        let hi = m;
        for (let k = 0; k < 12; k++) {
          const mid = (lo + hi) / 2;
          const val = sunAltAt(mid) - threshold;
          if ((prev <= 0 && val <= 0) || (prev >= 0 && val >= 0)) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        hits.push((lo + hi) / 2);
      }
      prev = curr;
    }
    return hits;
  };
  const riseSet = crossings(0);
  const twilight = crossings(-TWILIGHT_ANGLE);
  const day0 = sunAltAt(0);
  const alwaysLit = day0 > 0 && sunAltAt(720) > 0 && sunAltAt(1439) > 0;
  const alwaysDark = day0 < -TWILIGHT_ANGLE && sunAltAt(720) < -TWILIGHT_ANGLE && sunAltAt(1439) < -TWILIGHT_ANGLE;
  let sunrise = 720;
  let sunset = 720;
  if (alwaysLit) {
    sunrise = 0;
    sunset = 1440;
  } else if (alwaysDark) {
    sunrise = 720;
    sunset = 720;
  } else if (riseSet.length >= 2) {
    [sunrise, sunset] = riseSet;
  } else if (riseSet.length === 1) {
    // 极昼 / 极夜边界：只有一次穿越时用蒙影时刻兜底
    sunrise = twilight[0] ?? 0;
    sunset = twilight[1] ?? 1440;
  }
  let twilightStart = sunrise;
  let twilightEnd = sunset;
  if (alwaysLit || alwaysDark) {
    twilightStart = alwaysLit ? 0 : 720;
    twilightEnd = alwaysLit ? 1440 : 720;
  } else if (twilight.length >= 2) {
    [twilightStart, twilightEnd] = twilight;
  }
  const startOfYear = Date.UTC(date.getFullYear(), 0, 1);
  const dayStart = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const dayOfYear = Math.round((dayStart - startOfYear) / 86400000) + 1;
  const solarNoon = (sunrise + sunset) / 2;
  const result = { sunrise, sunset, twilightStart, twilightEnd, solarNoon, dayOfYear };
  if (sunTimesCache.size > 32) {
    sunTimesCache.clear();
  }
  sunTimesCache.set(dayKey, result);
  return result;
}

// 完整天空状态：太阳 / 月亮的地平坐标、桌面画布位置、日光 / 夜色、月相与可见度
// aspect：画布宽高比（默认 16:9）；球极天空视窗的水平视场随画布宽高比变化，需与实际画布一致
export function getSkyState(date = new Date(), latitude = DEFAULT_LATITUDE, longitude = DEFAULT_LONGITUDE, aspect = SKY_VIEW_ASPECT) {
  const lat = normalizeLatitude(latitude);
  const lon = normalizeLongitude(longitude);
  const celestial = getCelestialState(date, lat, lon);
  const sunScreen = projectSkyPosition(celestial.sun.apparentAlt, celestial.sun.az, lat, aspect);
  const moonScreen = projectSkyPosition(celestial.moon.apparentAlt, celestial.moon.az, lat, aspect);
  const daylight = computeLightState(celestial, date, lat, lon);
  const nightFactor = computeNightFactor(celestial.sun.apparentAlt);
  const starVisibility = computeStarVisibility(celestial.sun.apparentAlt);
  const skyStarVisibility = computeSkyStarVisibility(celestial.sun.apparentAlt);
  // 夜长进度（日落 → 次日日出）：仅用于星空缓慢闪烁的相位推进
  const { sunrise, sunset } = getSunTimes(date, lat, lon);
  const minutes = localMinutes(date);
  const nightLen = 1440 - sunset + sunrise;
  let nightProgress = 0.5;
  if (nightLen > 0.001) {
    if (minutes >= sunset) {
      nightProgress = (minutes - sunset) / nightLen;
    } else if (minutes <= sunrise) {
      nightProgress = (1440 - sunset + minutes) / nightLen;
    }
  }
  const moonExtinction = atmosphericExtinction(celestial.moon.apparentAlt);
  // 月亮亮度按真实观测：月面自身亮度不随白昼明显减弱，白天照面与高度足够时同样清晰可见；
  // 仅在太阳较高时轻微压低高光（避免比夜间还亮），低空由大气消光自然变暗
  const sunGlare = smoothstep01((celestial.sun.apparentAlt + 2) / 30);
  const moonVisibility = (1 - 0.18 * sunGlare) * (0.25 + 0.75 * moonExtinction);
  const moonAboveHorizon = celestial.moon.apparentAlt > -1.2;

  return {
    celestial,
    // azOffset：太阳方位相对视窗朝向的偏移（-180~180°，画面右方为正），供天空背景着色器绘制晨昏辉光
    sun: { ...celestial.sun, ...sunScreen, azOffset: signedDegrees(celestial.sun.az - getDefaultSkyYaw(lat)) },
    moon: {
      ...celestial.moon,
      ...moonScreen,
      phaseDir: getProjectedPhaseDirection(
        celestial.moon.apparentAlt,
        celestial.moon.az,
        celestial.sun.apparentAlt,
        celestial.sun.az,
        lat,
        aspect
      ),
      extinction: moonExtinction,
      visibility: moonVisibility,
      aboveHorizon: moonAboveHorizon,
    },
    daylight,
    night: { factor: nightFactor, stars: starVisibility, skyStars: skyStarVisibility, progress: clamp(nightProgress, 0, 1) },
  };
}

export function getSunnyDaylightFactor(date = new Date(), latitude = DEFAULT_LATITUDE, longitude = DEFAULT_LONGITUDE) {
  return getSkyState(date, latitude, longitude).daylight.factor;
}

export function getSunnyTint(date = new Date(), latitude = DEFAULT_LATITUDE, longitude = DEFAULT_LONGITUDE) {
  return getSkyState(date, latitude, longitude).daylight.tint;
}

export function getSunnyLightState(date = new Date(), latitude = DEFAULT_LATITUDE, longitude = DEFAULT_LONGITUDE) {
  return getSkyState(date, latitude, longitude).daylight;
}

export function getNightState(date = new Date(), latitude = DEFAULT_LATITUDE, longitude = DEFAULT_LONGITUDE) {
  return getSkyState(date, latitude, longitude).night;
}

// 关闭「随时间变化」时太阳默认位置对应的本地时刻：13:30
export const SUNNY_DEFAULT_CLOCK_MINUTES = 13 * 60 + 30;

// 解析面板「观测纬度」输入：留空或非法（非十进制数字、超范围）返回 null（回退默认值），有效时返回 -90~90 的数值
export function parseLatitudeInput(input) {
  const text = String(input ?? '').trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) {
    return null;
  }
  const value = Number(text);
  return Number.isFinite(value) && Math.abs(value) <= 90 ? value : null;
}

// 解析面板「观测经度」输入：留空或非法返回 null（回退默认值），有效时返回 -180~180 的数值
export function parseLongitudeInput(input) {
  const text = String(input ?? '').trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) {
    return null;
  }
  const value = Number(text);
  return Number.isFinite(value) && Math.abs(value) <= 180 ? value : null;
}

// 解析「特效时间」输入框的 HH:MM（24 小时制，小时可 1~2 位、分钟 2 位）；符合格式返回当天分钟数，否则返回 null
export function parseClockMinutes(input) {
  const text = String(input ?? '').trim();
  const match = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (!match) {
    return null;
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) {
    return null;
  }
  return hours * 60 + minutes;
}

// 生成「指定日期的本地时钟 clockMinutes」对应的 Date（秒 / 毫秒归零），用于固定「特效时间」；
// clockMinutes 非法时回落到 13:30
export function makeClockDate(clockMinutes, baseDate = new Date()) {
  const n = Number(clockMinutes);
  const minutes = Number.isFinite(n) ? clamp(n, 0, 1439) : SUNNY_DEFAULT_CLOCK_MINUTES;
  const date = new Date(baseDate.getTime());
  date.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  return date;
}

// 固定时刻的太阳画布位置：由真实星历 + 桌面视角投影得出
export function getSunnyDefaultPosition(date = new Date(), latitude = DEFAULT_LATITUDE, longitude = DEFAULT_LONGITUDE, clockMinutes = SUNNY_DEFAULT_CLOCK_MINUTES, aspect = SKY_VIEW_ASPECT) {
  const minutes = Number.isFinite(clockMinutes) ? clamp(clockMinutes, 0, 1440) : SUNNY_DEFAULT_CLOCK_MINUTES;
  return getSkyState(makeClockDate(minutes, date), latitude, longitude, aspect).sun;
}
// 默认日期（模块加载时）与默认经纬度下的默认位置常量（与 effect.js / effectWebgl.js 的回落值一致）
export const SUNNY_DEFAULT_POSITION = getSunnyDefaultPosition();

// 校验经纬度是否有效（用于系统定位与本地缓存）
export function isValidGeoLocation(latitude, longitude) {
  const lat = Number(latitude);
  const lon = Number(longitude);
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}
