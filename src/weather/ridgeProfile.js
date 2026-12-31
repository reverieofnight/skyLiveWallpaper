// 前景剪影远山山脊轮廓：与 index.html 中内联前景 SVG 首条远山 path 的三次贝塞尔逐控制点一致。
// 由此得到任意屏幕宽高比下「山脊在屏幕上的真实高度曲线」，供天空着色器与日月星遮挡共用，
// 保证地平线、日盘 / 月亮 / 星点的消失位置严格贴合起伏山脊，而不是一条水平直线。

export const SVG_WIDTH = 1920;
export const SVG_HEIGHT = 1080;
export const RIDGE_SAMPLES = 256;

// [x0,y0, cx1,cy1, cx2,cy2, x1,y1]，SVG 坐标系（y 向下）
const FAR_RIDGE_SEGMENTS = [
  [0, 706, 150, 672, 280, 622, 430, 652],
  [430, 652, 565, 679, 660, 712, 780, 701],
  [780, 701, 930, 688, 1030, 638, 1180, 668],
  [1180, 668, 1320, 696, 1450, 738, 1600, 724],
  [1600, 724, 1725, 712, 1830, 690, 1920, 706],
];

function cubic(p0, p1, p2, p3, t) {
  const mt = 1 - t;
  return mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3;
}

// 给定 SVG 横坐标，返回远山山脊的 SVG 纵坐标（y 向下）
export function sampleRidgeSvgY(svgX) {
  const x = Math.min(SVG_WIDTH, Math.max(0, svgX));
  let seg = FAR_RIDGE_SEGMENTS[FAR_RIDGE_SEGMENTS.length - 1];
  for (const s of FAR_RIDGE_SEGMENTS) {
    if (x <= s[6]) {
      seg = s;
      break;
    }
  }
  const [x0, y0, cx1, cy1, cx2, cy2, x1, y1] = seg;
  // 先按 x 参数做二分求 t（贝塞尔 x(t) 单调）
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const t = (lo + hi) * 0.5;
    if (cubic(x0, cx1, cx2, x1, t) < x) lo = t;
    else hi = t;
  }
  return cubic(y0, cy1, cy2, y1, (lo + hi) * 0.5);
}

// 屏幕空间山脊高度曲线：返回长度 RIDGE_SAMPLES 的 Float32Array，
// 每项为屏幕归一化横坐标 x∈[0,1] 处山脊自画布底部起的高度（0~1）。
// #foreground 使用 background-size: cover + center，与这里的缩放 / 裁切完全一致。
export function buildRidgeProfile(aspect = 16 / 9) {
  const a = Number.isFinite(aspect) && aspect > 0.05 ? aspect : 16 / 9;
  const scale = Math.max(a / SVG_WIDTH, 1 / SVG_HEIGHT);
  const offsetX = (SVG_WIDTH * scale - a) * 0.5;
  const offsetY = (SVG_HEIGHT * scale - 1) * 0.5;
  const profile = new Float32Array(RIDGE_SAMPLES);
  for (let i = 0; i < RIDGE_SAMPLES; i++) {
    const screenX = ((i + 0.5) / RIDGE_SAMPLES) * a;
    const svgX = (screenX + offsetX) / scale;
    const svgY = sampleRidgeSvgY(svgX);
    const screenY = svgY * scale - offsetY; // 自顶归一化（画布高按 1 计）
    profile[i] = Math.min(1, Math.max(0, 1 - screenY));
  }
  return profile;
}

// 前景山脊对天体圆盘的遮挡判定：返回圆盘露出前景的比例
// 1 = 圆盘完全露在山脊之上，0 = 圆盘已完全沉入山后（此时应停止渲染该天体）。
// screenY 为圆盘中心的屏幕高度（自底 0~1），radius 为圆盘半径，lead 为提前开始淡出的余量。
export function sampleForegroundOcclusion(profile, screenX, screenY, radius, lead = 0.02) {
  const ridgeY = sampleRidgeAt(profile, screenX);
  const depth = ridgeY - screenY; // >0 表示圆盘中心已在山脊之下
  const r = Math.max(Number(radius) || 0, 1e-4);
  const span = r + Math.max(0, lead);
  return Math.min(1, Math.max(0, (r - depth) / span));
}

// 采样屏幕横坐标 x∈[0,1] 处的山脊高度（自底 0~1）
export function sampleRidgeAt(profile, x) {
  if (!profile || !profile.length) return 0.405;
  const t = Math.min(1, Math.max(0, x)) * (profile.length - 1);
  const i = Math.floor(t);
  const j = Math.min(profile.length - 1, i + 1);
  return profile[i] + (profile[j] - profile[i]) * (t - i);
}
