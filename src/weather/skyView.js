// 桌面视角窗口：把地平坐标（高度角 alt、方位角 az）投影到桌面画布的归一化坐标。
// 约定：x 从左到右 0~1，y 从下到上 0~1；北半球默认朝正南（南半球朝正北），不额外增加 WE 面板参数。
//
// 采用以「观测者面向地平线方向（yaw）的球极平面投影（stereographic）」把天空当作包裹在四周的球面穹顶：
//   · 投影中心是正前方地平线（alt 0°、az = yaw），等价于观察者站在天球中心、把整个可见天穹收进一扇视窗；
//     下沿正好是地平线（alt = 0°），天顶在画布约 80% 高度处，顶端留一小片越过天顶的北侧高空；
//   · 它是保角投影：星座形状在画面任何位置都不被拉扁 / 剪切，横纵像素角度比例一致（按画布宽高比）
//     （16:9 时下沿地平线可看到前方约 ±96°，二分 / 冬至的日出日落都完整落在画面内）；
//   · 天球上的圆在画面里仍是圆：星星绕天极旋转时沿一段段圆弧成组移动，靠近天顶时自然收拢放大、
//     靠近两侧地平线时沿弧线升起 / 落下——是整片穹顶在转，而不是所有星星在同一个平面上平移。
// 太阳、月亮、星星共用这一套三维方向投影。

import { normalizeLatitude } from './ephemeris.js';

const DEG = Math.PI / 180;

export const SKY_VIEW_FOV_Y = 90; // 竖直视场角（度）：下沿地平线 0° → 天顶 90°（天顶略低于画布上沿）
export const SKY_VIEW_ASPECT = 16 / 9; // 未提供画布宽高比时的默认值（与常见显示器一致）
// 俯仰缩放：球极投影平面到画布的缩放系数（1 时天顶正好在画布上沿，顶边会切掉天顶附近的星；
// 0.8 时天顶位于 80% 高度处，画布顶端多留一小片北侧高空的余量，星过天顶不会被截断，
// 同时 16:9 下沿地平线可看到前方约 ±96°，二分 / 冬至的日出日落都完整落在画面内）
export const SKY_VIEW_SCALE = 0.8;

// 前景剪影层（index.html 内联 SVG：远山 / 湖面 / 松林）在 16:9 下的最高山脊约在自画布底部 40.5% 高度处。
// 天体投影的地平线（alt = 0°）对齐到山脊最高点，并按统一比例 S 缩放（x、y 同一比例，保持球极投影保角、日月星为圆形不变形）：
// 屏幕坐标 (x', y') = (0.5 + S·(x - 0.5), yBase + S·y)。
// 实际 yBase 由 ridgeProfile.js 按画布宽高比动态计算并对齐当前山脊最高点；
// 起伏山脊的高度曲线以 256×1 纹理传给天空 / 日月星着色器，使地平线辉光与天体消失沿山脊轮廓而非水平直线。
// S 取 0.70：画面顶部对应中心高度角约 80°（覆盖夏至正午 78.4° 的太阳并留出余量），水平视场约 ±103°；
// 落到山体 / 湖面后的太阳、月亮与星点由画布上方的 #foreground 层真实遮挡。
export const FOREGROUND_HORIZON_Y = 0.405;
export const FOREGROUND_SKY_SCALE = 0.7;

// 太阳视半径（弧度，约 0.533°）与日盘放大倍数：与天空着色器保持一致，
// 用于把「日盘在画布上的半径」换算出来，供前景山脊遮挡判定使用
export const SUN_ANGULAR_RADIUS = 0.009308389071322325;
export const SUN_DISK_SCALE = 3.6;

// 默认相机朝向：北半球面朝正南（180°，太阳中天在正前方），南半球面朝正北（0°）
export function getDefaultSkyYaw(latitude) {
  return normalizeLatitude(latitude) >= 0 ? 180 : 0;
}

// 地平坐标 → 画布归一化坐标；允许越界（天体刚出视野时仍在视窗附近，不能夹取到 [0,1]，
// 否则太阳 / 月亮会在屏幕边缘被钉住）。inView 表示天体中心是否落在可视窗口内。
export function projectSkyPosition(alt, az, latitude, aspect = SKY_VIEW_ASPECT) {
  const yaw = getDefaultSkyYaw(latitude);
  const altR = alt * DEG;
  const off = (az - yaw) * DEG;
  const cosAlt = Math.cos(altR);
  const along = cosAlt * Math.cos(off); // 朝向前方地平线的分量
  const right = cosAlt * Math.sin(off); // 画面右方分量（面向南时右方为西，方位角增大方向）
  const up = Math.sin(altR); // 天顶分量
  const denom = 1 + along; // 球极投影分母：0 对应正后方（北侧）地平线的对跖点

  if (!(denom > 0.02)) {
    // 天体位于正后方地平线附近（投影发散）：推到视窗之外，仍返回有限坐标供着色器安全处理
    return { x: right >= 0 ? 2.5 : -1.5, y: -1.5, inView: false };
  }

  const safeAspect = Number.isFinite(aspect) && aspect > 0.05 ? aspect : SKY_VIEW_ASPECT;
  const u = right / denom;
  const v = up / denom;
  // 球极投影平面到画布的缩放（横纵使用同一系数，保持保角 / 等比例）：
  // 地平线 v=0 落在画布下沿，天顶 v=1 落在 80% 高度处；画布上沿对应天顶再往北侧越过的少量区域
  let x = 0.5 + (SKY_VIEW_SCALE * u) / safeAspect;
  let y = SKY_VIEW_SCALE * v;
  // 限制在视窗外不远的范围内：正后方分母趋近 0 时数值会急剧放大，夹到足够远且着色器安全的范围
  x = Math.min(3.5, Math.max(-2.5, x));
  y = Math.min(3, Math.max(-2, y));
  const inView = x >= 0 && x <= 1 && y >= 0 && y <= 1;
  return { x, y, inView };
}

// 日盘在画布上的半径（屏幕高度归一化单位）：球极投影在低空会被压缩，
// 因此用高度角 ±0.5° 的投影差值求出「每弧度对应多少屏幕高度」，再乘日盘视半径。
// 返回 0 表示太阳位于视窗背面（投影发散），此时不做遮挡判定。
export function getSunScreenRadius(alt, az, latitude, aspect = SKY_VIEW_ASPECT) {
  const p0 = projectSkyPosition(alt, az, latitude, aspect);
  const p1 = projectSkyPosition(alt + 0.5, az, latitude, aspect);
  const dy = p1.y - p0.y;
  if (!Number.isFinite(dy) || Math.abs(dy) < 1e-9) return 0;
  const perRadian = dy / (0.5 * DEG);
  const radius = SUN_ANGULAR_RADIUS * SUN_DISK_SCALE * perRadian * FOREGROUND_SKY_SCALE;
  if (!Number.isFinite(radius) || radius <= 0) return 0;
  return Math.min(0.05, radius);
}

// 月亮亮面在屏幕上的朝向角（弧度，x 右、y 上）：由三维空间中「月亮处指向太阳的切向」经同一套
// 球极投影换算到画布方向，自动适配投影弯曲、南北半球视角与任意宽高比。
export function getProjectedPhaseDirection(moonAlt, moonAz, sunAlt, sunAz, latitude, aspect = SKY_VIEW_ASPECT) {
  const toVec = (altDeg, azDeg) => {
    const a = altDeg * DEG;
    const z = azDeg * DEG;
    return [Math.cos(a) * Math.sin(z), Math.cos(a) * Math.cos(z), Math.sin(a)]; // [东, 北, 天顶]
  };
  const m = toVec(moonAlt, moonAz);
  const s = toVec(sunAlt, sunAz);
  const dot = Math.min(1, Math.max(-1, m[0] * s[0] + m[1] * s[1] + m[2] * s[2]));
  let t = [s[0] - dot * m[0], s[1] - dot * m[1], s[2] - dot * m[2]];
  const len = Math.hypot(t[0], t[1], t[2]);
  if (!(len > 1e-9)) {
    return 0; // 日月几乎同方向（新月 / 满月附近）：亮面朝向没有意义
  }
  t = [t[0] / len, t[1] / len, t[2] / len];
  // 从月亮方向沿切向朝太阳走一小步，再反算回高度角 / 方位角并投影，得到屏幕上的局部方向
  const step = 0.01; // 弧度（约 0.57°）
  const cosStep = Math.cos(step);
  const sinStep = Math.sin(step);
  const d = [
    m[0] * cosStep + t[0] * sinStep,
    m[1] * cosStep + t[1] * sinStep,
    m[2] * cosStep + t[2] * sinStep,
  ];
  const alt2 = Math.asin(Math.min(1, Math.max(-1, d[2]))) / DEG;
  const az2 = ((Math.atan2(d[0], d[1]) / DEG) + 360) % 360;
  const p0 = projectSkyPosition(moonAlt, moonAz, latitude, aspect);
  const p1 = projectSkyPosition(alt2, az2, latitude, aspect);
  const dx = (p1.x - p0.x) * aspect; // 换算成像素等比例坐标
  const dy = p1.y - p0.y;
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (Math.abs(dx) < 1e-12 && Math.abs(dy) < 1e-12)) {
    return 0;
  }
  return Math.atan2(dy, dx);
}

// 地平线附近大气消光系数（0~1）：低空天体变暗，贴地平线时进一步衰减
export function atmosphericExtinction(alt) {
  if (alt <= 0) {
    return 0;
  }
  // 0° → 0.18，10° → 0.68，30° 以上趋近 1
  return Math.min(1, 0.18 + 0.82 * (1 - Math.exp(-alt / 9.5)));
}
