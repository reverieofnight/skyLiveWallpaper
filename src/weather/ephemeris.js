// 天文星历：按真实日期、本地时间与观测经纬度计算太阳 / 月亮的地平坐标与月相。
// 采用 Meeus《Astronomical Algorithms》低精度解析级数（太阳 Ch.25，月亮 Ch.47 简化项），
// 位置误差约 0.01°（太阳）/ 0.1°~0.3°（月亮）；对壁纸天空视窗已足够精确，且无需外部星历文件或依赖。
// 坐标约定：高度角 alt（地平线 0°、天顶 90°）、方位角 az（正北 0°、正东 90°、正南 180°、正西 270°）。

export const DEFAULT_LATITUDE = 35;
export const DEFAULT_LONGITUDE = 120;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const J2000 = 2451545.0;
const AU_KM = 149597870.7;

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function toRadians(degrees) {
  return degrees * DEG_TO_RAD;
}

export function normalizeDegrees(degrees) {
  return ((degrees % 360) + 360) % 360;
}

export function signedDegrees(degrees) {
  const n = normalizeDegrees(degrees);
  return n > 180 ? n - 360 : n;
}

export function normalizeLatitude(latitude) {
  const n = Number(latitude);
  if (!Number.isFinite(n)) {
    return DEFAULT_LATITUDE;
  }
  return clamp(n, -89.5, 89.5);
}

export function normalizeLongitude(longitude) {
  const n = Number(longitude);
  return Number.isFinite(n) ? n : DEFAULT_LONGITUDE;
}

// 儒略日：Date.getTime() 为 UTC 毫秒，直接换算得到对应 UTC 瞬间的 JD
export function toJulianDay(date) {
  return date.getTime() / 86400000 + 2440587.5;
}

// 本地恒星时（度）：GMST + 东经（Meeus 12.4）
export function getLocalSiderealTime(jd, longitude = DEFAULT_LONGITUDE) {
  const T = (jd - J2000) / 36525;
  const gmst = normalizeDegrees(
    280.46061837 +
      360.98564736629 * (jd - J2000) +
      0.000387933 * T * T -
      (T * T * T) / 38710000
  );
  return normalizeDegrees(gmst + normalizeLongitude(longitude));
}

// 太阳地心黄道 / 赤道坐标（Meeus Ch.25，误差 < 0.01°）
export function getSunEquatorial(jd) {
  const n = jd - J2000;
  const L = normalizeDegrees(280.460 + 0.9856474 * n);
  const g = toRadians(normalizeDegrees(357.528 + 0.9856003 * n));
  const lambda = normalizeDegrees(L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g));
  const eps = toRadians(23.439 - 0.0000004 * n);
  const lamRad = toRadians(lambda);
  const ra = normalizeDegrees(Math.atan2(Math.cos(eps) * Math.sin(lamRad), Math.cos(lamRad)) * RAD_TO_DEG);
  const dec = Math.asin(Math.sin(eps) * Math.sin(lamRad)) * RAD_TO_DEG;
  const distanceAU = 1.00014 - 0.01671 * Math.cos(g) - 0.00014 * Math.cos(2 * g);
  return { ra, dec, lambda, distanceAU };
}

// 月亮地心黄道 / 赤道坐标（Meeus Ch.47 简化级数，主要 20 项黄经 + 7 项黄纬 + 距离）
export function getMoonEquatorial(jd) {
  const T = (jd - J2000) / 36525;
  const T2 = T * T;
  const T3 = T2 * T;
  const T4 = T3 * T;
  const Lp = normalizeDegrees(218.3164477 + 481267.88123421 * T - 0.0015786 * T2 + T3 / 538841 - T4 / 65194000);
  const D = normalizeDegrees(297.8501921 + 445267.1114034 * T - 0.0018819 * T2 + T3 / 545868 - T4 / 113065000);
  const M = normalizeDegrees(357.5291092 + 35999.0502909 * T - 0.0001536 * T2 + T3 / 24490000);
  const Mp = normalizeDegrees(134.9633964 + 477198.8675055 * T + 0.0087414 * T2 + T3 / 69699 - T4 / 14712000);
  const F = normalizeDegrees(93.2720950 + 483202.0175233 * T - 0.0036539 * T2 - T3 / 3526000 + T4 / 863310000);

  const d = toRadians(D);
  const m = toRadians(M);
  const mp = toRadians(Mp);
  const f = toRadians(F);
  const sin = Math.sin;

  // 黄经修正（度）与地心距离（km）的对应周期项
  const lonDistanceTerms = [
    [6.288774, mp, -20905.355],
    [1.274027, 2 * d - mp, -3699.111],
    [0.658314, 2 * d, -2955.968],
    [0.213618, 2 * mp, -569.925],
    [-0.185116, m, 488.88],
    [-0.114332, 2 * f, -31.49],
    [0.058793, 2 * d - 2 * mp, -246.158],
    [0.057066, 2 * d - m - mp, -152.138],
    [0.053322, 2 * d + mp, -170.733],
    [0.045758, 2 * d - m, -204.586],
    [-0.040923, m - mp, -129.62],
    [-0.034720, d, 108.743],
    [-0.030383, m + mp, 104.755],
    [0.015327, 2 * d - 2 * f, 10.321],
    [-0.012528, 2 * f + mp, 0],
    [0.010980, mp - 2 * f, 79.661],
    [0.010675, 4 * d - mp, -34.782],
    [0.010034, 3 * mp, -23.21],
    [0.008548, 4 * d - 2 * mp, -21.636],
    [-0.007888, 2 * d + mp - m, 24.208],
    [-0.006766, 2 * d + m, 30.824],
    [-0.005163, mp - d, -8.379],
    [0.004987, m + mp, -16.675],
    [0.004036, 2 * d - mp + m, -12.831],
    [0.003994, 2 * d + 2 * mp, -10.445],
    [0.003861, 4 * d, -11.65],
    [0.003665, 2 * d - 3 * mp, 14.403],
    [-0.002689, 2 * d - 2 * m, -7.003],
    [-0.002602, 2 * d - mp + 2 * f, 0],
    [0.002390, 2 * d - 2 * mp - m, 10.056],
    [-0.002348, d + mp, 6.322],
    [0.002236, 2 * d - 2 * m - mp, -9.884],
    [-0.002120, 2 * d + 2 * m - mp, 5.751],
    [-0.002069, 3 * m, 0],
    [0.002048, 2 * d - 2 * mp + m, -4.95],
    [-0.001773, 2 * d - mp - 2 * f, 4.13],
    [-0.001595, 2 * d + 2 * f, 0],
    [0.001215, 4 * d - m - mp, -3.958],
    [-0.001110, 2 * mp + 2 * f, 0],
    [-0.000892, 3 * d - mp, 3.258],
    [-0.000810, 2 * d + mp + m, 2.616],
    [0.000759, 4 * d - m - 2 * mp, -1.897],
    [-0.000713, 2 * d - 2 * m + mp, -2.117],
    [-0.000700, 2 * d + 2 * m - mp, 2.354],
    [0.000691, 2 * d + m - 2 * mp, 0],
    [0.000596, 2 * d - m - 2 * f, 0],
    [0.000549, 4 * d + mp, -1.423],
    [0.000537, 4 * f, -1.117],
    [0.000520, 4 * d - m, -1.571],
    [-0.000487, d - 2 * mp, -1.739],
    [-0.000399, 2 * d + m - 2 * f, 0],
    [-0.000381, 2 * mp - 2 * f, -4.421],
    [0.000351, m + mp + f, 0],
    [-0.000340, 3 * d - 2 * mp, 0],
    [0.000330, 4 * d - 3 * mp, 0],
    [0.000327, 2 * d - mp + 2 * f, 0],
    [-0.000323, 2 * d + mp, 1.165],
    [0.000299, m + mp - f, 0],
    [0.000294, 2 * d + 3 * mp, 0],
  ];
  let dLambda = 0;
  let distanceKm = 385000.56;
  for (const [coef, arg, rCoef] of lonDistanceTerms) {
    dLambda += coef * sin(arg);
    distanceKm += rCoef * Math.cos(arg);
  }
  const lambda = normalizeDegrees(Lp + dLambda);

  const latTerms = [
    [5.128122, f],
    [0.280602, mp + f],
    [0.277693, mp - f],
    [0.173237, 2 * d - f],
    [0.055413, 2 * d + mp - f],
    [0.046271, 2 * d - mp - f],
    [0.032573, 2 * d + f],
    [0.017198, 2 * mp + f],
    [0.009266, 2 * d + mp - m - f],
    [0.008822, 2 * d - m - f],
    [0.008216, 2 * d + mp + f],
    [0.004324, 2 * d - mp - 2 * f],
    [0.004200, 2 * d - m - mp + f],
    [0.003359, 2 * d + m - f],
    [0.002463, 2 * d - 2 * mp - f],
    [0.002211, 2 * d - m + f],
    [0.002065, 2 * d - mp + f],
    [0.001870, 4 * d - mp - f],
    [0.001828, m - mp - f],
    [0.001794, 4 * d - 2 * mp - f],
    [-0.001749, 2 * d + m + f],
    [-0.001565, m + f],
    [0.001491, 2 * d + m - mp + f],
    [0.001409, 2 * d - m + mp + f],
    [-0.001356, 2 * d + 2 * mp + f],
    [-0.001261, 4 * d + f],
  ];
  let beta = 0;
  for (const [coef, arg] of latTerms) {
    beta += coef * sin(arg);
  }

  // 黄道 → 赤道（ε 取当刻平黄赤交角）
  const eps = toRadians(23.439291 - 0.0000004 * (jd - J2000));
  const lamRad = toRadians(lambda);
  const betRad = toRadians(beta);
  const sinDec = sin(betRad) * Math.cos(eps) + Math.cos(betRad) * Math.sin(eps) * sin(lamRad);
  const dec = Math.asin(clamp(sinDec, -1, 1)) * RAD_TO_DEG;
  const ra = normalizeDegrees(
    Math.atan2(sin(lamRad) * Math.cos(eps) - Math.tan(betRad) * Math.sin(eps), Math.cos(lamRad)) * RAD_TO_DEG
  );
  // 光学天平动（经度方向，约 ±7.9°）：潮汐锁定下月面仍会轻微左右摆动
  const libration = 0.138 * sin(mp);
  return { ra, dec, lambda, beta, distanceKm, libration };
}

// 赤道坐标 → 地平坐标（正北 0°、顺时针），代入观测纬度与本地恒星时
export function equatorialToHorizontal(ra, dec, latitude, lst) {
  const lat = toRadians(normalizeLatitude(latitude));
  const decRad = toRadians(dec);
  const H = toRadians(lst - ra); // 时角（西正）
  const sinAlt = Math.sin(lat) * Math.sin(decRad) + Math.cos(lat) * Math.cos(decRad) * Math.cos(H);
  const alt = Math.asin(clamp(sinAlt, -1, 1)) * RAD_TO_DEG;
  const y = -Math.cos(decRad) * Math.sin(H);
  const x = Math.sin(decRad) * Math.cos(lat) - Math.cos(decRad) * Math.sin(lat) * Math.cos(H);
  const az = normalizeDegrees(Math.atan2(y, x) * RAD_TO_DEG);
  return { alt, az };
}

// 地平线附近大气折射抬升（角分，Meeus Ch.16 简化式）；仅用于目视地平位置，不影响星历本身
export function atmosphericRefraction(alt) {
  if (alt < -1.5 || alt > 85) {
    return 0;
  }
  const rArcmin = 1.02 / Math.tan(toRadians(alt + 10.3 / (alt + 5.11)));
  return Math.max(0, rArcmin) / 60;
}

// 计算某时刻太阳与月亮的完整天文状态（含月相角、照面率、亮面方向）
// phaseAngle：0=满月、π=新月；illumination：0~1 的照面率；waxing：true 为盈月（上弦前后）
export function getCelestialState(date = new Date(), latitude = DEFAULT_LATITUDE, longitude = DEFAULT_LONGITUDE) {
  const jd = toJulianDay(date);
  const lst = getLocalSiderealTime(jd, longitude);
  const sun = getSunEquatorial(jd);
  const moon = getMoonEquatorial(jd);
  const sunHoriz = equatorialToHorizontal(sun.ra, sun.dec, latitude, lst);
  const moonHoriz = equatorialToHorizontal(moon.ra, moon.dec, latitude, lst);

  // 日月地心黄经差 → 相位角 i = atan2(R·sinψ, Δ - R·cosψ)
  const R = sun.distanceAU * AU_KM;
  const delta = moon.distanceKm;
  const psi = Math.acos(
    clamp(Math.cos(toRadians(moon.beta)) * Math.cos(toRadians(moon.lambda - sun.lambda)), -1, 1)
  );
  const phaseAngle = Math.atan2(R * Math.sin(psi), delta - R * Math.cos(psi));
  const illumination = (1 + Math.cos(phaseAngle)) / 2;
  // 盈月：月亮黄经领先太阳黄经（0°→180°），上弦月在下午/傍晚可见
  const waxing = signedDegrees(moon.lambda - sun.lambda) > 0;

  return {
    jd,
    lst,
    // ra / dec 一并带出：daylight.js 用太阳时角（lst - ra）判断上午 / 下午，选择晨光或暮色消光系数
    sun: {
      ...sunHoriz,
      ra: sun.ra,
      dec: sun.dec,
      distanceAU: sun.distanceAU,
      apparentAlt: sunHoriz.alt + atmosphericRefraction(sunHoriz.alt),
    },
    moon: {
      ...moonHoriz,
      distanceKm: delta,
      libration: moon.libration,
      apparentAlt: moonHoriz.alt + atmosphericRefraction(moonHoriz.alt),
      phaseAngle,
      illumination,
      waxing,
    },
  };
}

// 月亮亮面在屏幕上的朝向（弧度，x 右、y 上）：由太阳相对月亮的地平切平面方向决定
export function getMoonPhaseDirection(celestial) {
  const dEast = signedDegrees(celestial.sun.az - celestial.moon.az) * Math.cos(toRadians(celestial.moon.alt));
  const dUp = celestial.sun.alt - celestial.moon.alt;
  return Math.atan2(dUp, dEast);
}
