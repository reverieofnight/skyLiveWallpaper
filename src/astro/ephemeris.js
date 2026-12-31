// 天体历算：Meeus《Astronomical Algorithms》第 25 章（太阳）与第 47 章（月亮）
// 输出赤经赤纬与地平坐标，供新的渲染核心使用

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

export function julianDay(date) {
  return date.getTime() / 86400000 + 2440587.5;
}

function norm360(x) {
  return ((x % 360) + 360) % 360;
}

// 格林尼治平恒星时（度）
function siderealTime(jd, longitude) {
  const t = (jd - 2451545) / 36525;
  const gmst = 280.46061837 + 360.98564736629 * (jd - 2451545)
    + 0.000387933 * t * t - (t * t * t) / 38710000;
  return norm360(gmst + longitude);
}

// 地方恒星时（度）：星表转地平坐标时使用
export function localSiderealTime(date, longitude) {
  return siderealTime(julianDay(date), longitude);
}

// 赤道坐标 → 地平坐标（方位角自北起、向东为正）
function equatorialToHorizontal(ra, dec, jd, latitude, longitude) {
  const lst = siderealTime(jd, longitude) * DEG;
  const hourAngle = lst - ra;
  const sinAlt = Math.sin(latitude * DEG) * Math.sin(dec)
    + Math.cos(latitude * DEG) * Math.cos(dec) * Math.cos(hourAngle);
  const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
  const az = Math.atan2(
    -Math.sin(hourAngle) * Math.cos(dec),
    Math.sin(dec) * Math.cos(latitude * DEG)
      - Math.cos(dec) * Math.sin(latitude * DEG) * Math.cos(hourAngle)
  );
  return {
    ra: ra,
    dec: dec,
    alt: alt * RAD,
    az: norm360(az * RAD),
  };
}

// 太阳位置（视差修正前的地心赤经赤纬）
export function sunPosition(date, latitude, longitude) {
  const jd = julianDay(date);
  const t = (jd - 2451545) / 36525;
  const meanLong = 280.46646 + 36000.76983 * t + 0.0003032 * t * t;
  const meanAnomaly = 357.52911 + 35999.05029 * t - 0.0001537 * t * t;
  const ecc = 0.016708634 - 0.000042037 * t - 0.0000001267 * t * t;
  const mr = meanAnomaly * DEG;
  const center = (1.914602 - 0.004817 * t - 0.000014 * t * t) * Math.sin(mr)
    + (0.019993 - 0.000101 * t) * Math.sin(2 * mr)
    + 0.000289 * Math.sin(3 * mr);
  const trueLong = meanLong + center;
  const omega = 125.04 - 1934.136 * t;
  const lambda = (trueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG)) * DEG;
  const eps0 = 23.43929111 - 0.0130042 * t - 1.64e-7 * t * t + 5.04e-7 * t * t * t;
  const eps = (eps0 + 0.00256 * Math.cos(omega * DEG)) * DEG;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const distanceAU = (1.000001018 * (1 - ecc * ecc)) / (1 + ecc * Math.cos(mr + center * DEG));
  const geo = equatorialToHorizontal(ra, dec, jd, latitude, longitude);
  return {
    ra: norm360(ra * RAD),
    dec: dec * RAD,
    alt: geo.alt,
    az: geo.az,
    distanceAU: distanceAU,
    angularRadius: 0.26667 / distanceAU,
  };
}

// 月亮位置：主要周期项（Meeus 47 的高阶项截断到 0.01° 量级）
export function moonPosition(date, latitude, longitude) {
  const jd = julianDay(date);
  const t = (jd - 2451545) / 36525;
  const D = 297.8501921 + 445267.1114034 * t - 0.0018819 * t * t + (t * t * t) / 545868;
  const M = 357.5291092 + 35999.0502909 * t - 0.0001536 * t * t;
  const Mp = 134.9633964 + 477198.8675055 * t + 0.0087414 * t * t + (t * t * t) / 69699;
  const F = 93.2720950 + 483202.0175233 * t - 0.0036539 * t * t - (t * t * t) / 3526000;
  const Lp = 218.3164477 + 481267.88123421 * t - 0.0015786 * t * t + (t * t * t) / 538841;

  const dr = DEG;
  const sd = Math.sin(D * dr), cd = Math.cos(D * dr);
  const sM = Math.sin(M * dr), cM = Math.cos(M * dr);
  const sMp = Math.sin(Mp * dr), cMp = Math.cos(Mp * dr);
  const sF = Math.sin(F * dr), cF = Math.cos(F * dr);

  // 黄经周期项（单位 1e-6 度）
  const sumL =
    6288774 * sMp
    + 1274027 * Math.sin((2 * D - Mp) * dr)
    + 658314 * Math.sin(2 * D * dr)
    + 213618 * Math.sin(2 * Mp * dr)
    - 185116 * sM
    - 114332 * Math.sin(2 * F * dr)
    + 58793 * Math.sin((2 * D - 2 * Mp) * dr)
    + 57066 * Math.sin((2 * D - Mp - M) * dr)
    + 53322 * Math.sin((2 * D + Mp) * dr)
    + 45758 * Math.sin((2 * D - M) * dr)
    + 40923 * Math.sin((Mp - M) * dr)
    - 34720 * sd
    - 30383 * Math.sin((Mp + M) * dr)
    - 15327 * Math.sin((2 * F - 2 * Mp) * dr)
    - 12528 * Math.sin((M + 2 * F) * dr)
    + 10980 * Math.sin((M - 2 * F) * dr)
    + 10675 * Math.sin((2 * D + M) * dr)
    + 10034 * Math.sin(3 * Mp * dr)
    + 8548 * Math.sin((4 * D - Mp) * dr)
    - 7888 * Math.sin((2 * D + Mp - M) * dr)
    - 6766 * Math.sin((2 * D + 2 * Mp) * dr)
    - 5163 * Math.sin((D + Mp) * dr)
    + 4987 * Math.sin((D - M) * dr);

  // 黄纬周期项
  const sumB =
    5128122 * sF
    + 280602 * Math.sin((Mp + F) * dr)
    - 277693 * Math.sin((F - Mp) * dr)
    - 173237 * Math.sin((F - 2 * D) * dr)
    + 55413 * Math.sin((2 * D + F - Mp) * dr)
    + 46271 * Math.sin((2 * D - F - Mp) * dr)
    + 32573 * Math.sin((2 * D + F) * dr)
    + 17198 * Math.sin((2 * Mp + F) * dr)
    + 9266 * Math.sin((2 * D - Mp + F) * dr)
    + 8822 * Math.sin((2 * Mp - F) * dr)
    + 8216 * Math.sin((2 * D - Mp - F) * dr)
    - 4324 * Math.sin((2 * D - 2 * Mp - F) * dr)
    + 4200 * Math.sin((2 * D + Mp - F) * dr);

  // 地心距周期项（km）
  const sumR =
    -20905355 * cMp
    - 3699111 * Math.cos((2 * D - Mp) * dr)
    - 2955968 * cd
    - 569925 * Math.cos(2 * Mp * dr)
    + 48888 * cM
    - 3149 * Math.cos(2 * F * dr)
    + 246158 * Math.cos((2 * D - 2 * Mp) * dr)
    - 152138 * Math.cos((2 * D + Mp - M) * dr)
    - 170733 * Math.cos((2 * D + Mp) * dr)
    - 204586 * Math.cos((2 * D - Mp) * dr)
    - 129620 * sd
    + 108743 * Math.cos((D + Mp) * dr)
    + 104755 * Math.cos((M + Mp) * dr)
    + 10321 * Math.cos((2 * D - Mp - M) * dr)
    + 79661 * Math.sin((Mp + M) * dr)
    - 34782 * Math.sin((2 * D - M) * dr)
    - 23210 * Math.sin((2 * D + M) * dr)
    - 21636 * Math.sin((2 * D - 2 * M) * dr)
    + 24208 * Math.cos((2 * D + 2 * M) * dr);

  const lambda = (Lp + sumL / 1e6) * DEG;
  const beta = (sumB / 1e6) * DEG;
  const distanceKm = 385000.56 + sumR / 1000;

  const eps = (23.439291 - 0.0130042 * t) * DEG;
  const sinL = Math.sin(lambda), cosL = Math.cos(lambda);
  const sinB = Math.sin(beta), cosB = Math.cos(beta);
  const sinE = Math.sin(eps), cosE = Math.cos(eps);
  const ra = Math.atan2(sinL * cosE - (tanB_safe(beta) * sinE * cosL), cosL);
  const dec = Math.asin(sinB * cosE + cosB * sinE * sinL);
  const geo = equatorialToHorizontal(ra, dec, jd, latitude, longitude);

  // 相位：日月地夹角 → 照面率
  // 单位必须一致：这里的 ra/dec 是弧度（来自黄道坐标转换），
  // 而 sunPosition 返回的是度。混用会得到完全错误的相位角，
  // 月光强度与月相显示都会跟着错。
  const sun = sunPosition(date, latitude, longitude);
  const sunRa = sun.ra * DEG;
  const sunDec = sun.dec * DEG;
  const elongation = Math.acos(Math.max(-1, Math.min(1,
    Math.sin(dec) * Math.sin(sunDec)
    + Math.cos(dec) * Math.cos(sunDec) * Math.cos(ra - sunRa))));
  const phaseAngle = 180 - elongation * RAD;
  const illuminated = (1 + Math.cos(phaseAngle * DEG)) / 2;

  return {
    ra: norm360(ra * RAD),
    dec: dec * RAD,
    alt: geo.alt,
    az: geo.az,
    distanceKm: distanceKm,
    angularRadius: 358473400 / distanceKm,
    phaseAngle: phaseAngle,
    illuminated: illuminated,
    sun: sun,
  };
}

function tanB_safe(beta) {
  const c = Math.cos(beta);
  return Math.abs(c) < 1e-6 ? 0 : Math.sin(beta) / c;
}
