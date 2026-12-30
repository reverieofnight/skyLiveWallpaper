// 晴天天阳光效（关闭天空背景 / 壁纸叠加模式使用）：只绘制太阳本体与大气/镜头绽放，
// 不再包含任何飘动粒子、镜头鬼影或图形化星芒；天空背景开启时由 skyBackdrop.js 的物理天空统一绘制太阳与云层。
// 晴天自然光照（真实相机镜头对着太阳拍摄的观感）：
//   1. sunBody：过曝白热核心用「平顶超高斯 + 极柔边缘」模拟传感器过曝饱和与光晕扩散（不再是硬边白圆），
//      叠加四层 Moffat 点扩散绽放（紧贴核心 → 大范围压低对比的遮光眩光，角向轻微不对称）+ 极轻微暖色色散环。
//   2. 高悬采用 filmic 高光滚降（1 - exp(-x)）：核心自然过曝为白热、暖色边缘平滑过渡，避免硬截断产生贴片感。
//   3. 不再绘制镜头鬼影、图形化星芒或任何飘动粒子；冬季保留幻日（太阳两侧低空冷光斑）。
//   4. 太阳视角半径与 skyBackdrop.js 的物理太阳共用同一常量，并按球极投影的局部缩放换算到画布高度单位，
//      保证开关「天空背景」时太阳的屏幕尺寸、位置与低空压扁完全一致。
// 所有动态仅为极缓呼吸，角频率取 2π 整数倍 / 3600s，循环回绕处完全无缝。
// ---------------------------------------------------------------------------

// ambientTime 每 3600 秒回绕一次；把角速度取整为「3600 秒内恰好转整数圈」，回绕处相位连续
const SUNNY_LOOP_SECONDS = 3600;

function sunnyLoopRate(radPerSec) {
  const turns = Math.round((radPerSec * SUNNY_LOOP_SECONDS) / (Math.PI * 2));
  return (turns * Math.PI * 2) / SUNNY_LOOP_SECONDS;
}

function glslRate(radPerSec) {
  return sunnyLoopRate(radPerSec).toFixed(7);
}

function glslFloat(value) {
  return Number(value).toFixed(5);
}

export const SUNNY_GLOW_FRAG_SRC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 u_res;
uniform float u_active;
uniform float u_brightness;
uniform float u_time; // 驱动光晕的极缓呼吸
uniform vec2 u_sun; // 太阳（光源）中心在画布中的归一化坐标：x 从左到右 0~1，y 从下到上 0~1
uniform float u_sunAlt; // 太阳真实高度角（度）
uniform vec3 u_tint; // 日光色温：正午中性偏暖白，清晨偏暖金，傍晚偏暖橙
uniform float u_season; // 0 春，1 夏，2 秋，3 冬
varying vec2 v_uv;
const float PI = 3.14159265;
const float TWO_PI = 6.2831853;

// ---- 动态角频率（rad/s）：均取整到 3600 秒内整数圈，与 ambientTime 回绕无缝（仅极缓呼吸） ----
const float T_SUN_BREATH = ${glslRate(0.18)};
const float T_SUN_BREATH2 = ${glslRate(0.35)};
// 太阳视角半径（弧度）：与 skyBackdrop.js 物理太阳一致（sunAngularRadius 0.009308389 × sunSize 3.6）
const float SUN_ANGULAR_RADIUS = 0.0335102;
// 环境泛光与冬季幻日以太阳半径为基准（sunN 相对太阳半径坐标，与 SUN_RADIUS 取值无关）
const float SUN_GLOW_FALLOFF = 0.0065;
const float SUN_HALO_FALLOFF = 0.0040;
const float SUN_DOG_FALLOFF = 0.225;
const float SUN_DOG_OFFSET_X = 2.84444;
const float SUN_DOG_OFFSET_Y = 0.4;

// ===========================================================================
// 太阳本体：真实照片里过曝的太阳 —— 平顶饱和白热核心 + 极柔边缘 + 多层 Moffat 绽放
// （与天空背景模式下的物理太阳保持同一套视觉语言，不再绘制星芒/鬼影等图形化元素）
// ===========================================================================
vec3 sunBody(vec2 sp, float t, float R, vec3 sunTint, float sunHigh, float sunAltDeg) {
  float lowSun = 1.0 - smoothstep(0.0, 12.0, sunAltDeg);
  vec2 q = sp / R;
  // 大气折射压扁：贴近地平线时视圆面纵向压扁约 0.84 倍
  float flatten = 1.0 - smoothstep(0.0, 3.2, max(sunAltDeg, 0.0));
  q.y /= 1.0 - 0.16 * flatten;
  float r = length(q);
  if (r > 14.0) return vec3(0.0);
  float ang = atan(q.y, q.x + 0.00001);
  vec3 acc = vec3(0.0);

  // 过曝边缘的轻微不规则（固定形状，极缓地浮动；低空收敛为规则圆盘）
  float jit = 0.032 * sin(ang * 2.0 + 0.8) + 0.020 * sin(ang * 3.0 - 1.2) + 0.012 * sin(ang * 5.0 + 2.4);
  jit *= 0.94 + 0.06 * sin(t * T_SUN_BREATH);
  float rw = r / (1.0 + jit * sunHigh);

  // 白热核心：高悬 = 平顶软肩的过曝饱和团（没有可辨认的圆弧硬边）；低空 = 边界较清晰的落日圆盘
  float coreSoft = exp(-pow(rw / 0.95, 3.6));
  float coreCrisp = 1.0 - smoothstep(0.78, 1.12, rw);
  float core = mix(coreCrisp, coreSoft, sunHigh);
  float coreHot = exp(-pow(rw / 0.72, 3.0));
  float coreGain = mix(1.9, 3.4, sunHigh) + 2.4 * lowSun;
  // 高悬核心：中心纯白、边缘略带暖白（色散与高光溢出）；低空：中心金橙、边缘偏红（临边昏暗 + 大气消光）
  vec3 coreColHigh = mix(vec3(1.0, 0.955, 0.865), vec3(1.0, 0.998, 0.985), coreHot);
  vec3 coreColLow = mix(vec3(0.86, 0.66, 0.46), vec3(1.0, 1.28, 1.05), coreHot);
  vec3 coreCol = mix(coreColHigh, coreColLow, lowSun);
  acc += coreCol * sunTint * core * coreGain;

  // 核心边缘的极轻微暖色色散圈（真实镜头色差 + 过曝溢出的暖边）
  float fringe = exp(-pow((rw - 0.93) / 0.10, 2.0)) * (0.07 + 0.12 * lowSun);
  acc += vec3(1.0, 0.72, 0.42) * sunTint * fringe;

  // 大气与镜头的点扩散函数（PSF）绽放：四层 Moffat 光晕（紧贴核心 → 大范围压低对比的遮光眩光）
  // 角向轻微不对称，避免完美圆形光晕带来的「矢量图形」感
  float asym = 1.0 + 0.07 * sin(ang + 0.6) + 0.04 * sin(2.0 * ang - 1.1);
  float r2 = r * r;
  float b1 = 0.55 * pow(1.0 + r2 / 0.72, -1.90);
  float b2 = 0.34 * pow(1.0 + r2 / 3.40, -1.65);
  float b3 = 0.13 * pow(1.0 + r2 / 18.0, -1.45);
  float b4 = 0.045 * pow(1.0 + r2 / 72.0, -1.35);
  float breath = 1.0 + 0.015 * sin(t * T_SUN_BREATH) + 0.008 * sin(t * T_SUN_BREATH2 + 1.3);
  float wideGain = mix(0.65, 1.0, sunHigh);
  float haloGain = mix(0.85, 1.0, sunHigh) * breath * asym;
  vec3 haloNear = vec3(1.0, 0.93, 0.80);
  vec3 haloMid = vec3(1.0, 0.96, 0.88);
  vec3 haloFar = vec3(0.97, 0.965, 0.98);
  // 低空太阳在无天空背景模式下需要更饱满的暖色光晕，避免变成纯黑上的一个橙色小圆点
  float lowBloom = 1.0 + 1.6 * lowSun;
  acc += haloNear * sunTint * b1 * 0.90 * haloGain * (1.0 + 0.5 * lowSun);
  acc += haloMid * sunTint * b2 * 0.90 * mix(0.75, 1.0, sunHigh) * haloGain * lowBloom;
  acc += haloFar * sunTint * (b3 * 0.95 + b4 * 0.85) * wideGain * haloGain * lowBloom;

  // 最外围平滑淡出，避免截断半径处出现可见边界
  acc *= 1.0 - smoothstep(7.5, 14.0, r);
  return acc;
}

void main() {
  float t = u_time;
  float aspect = u_res.x / max(u_res.y, 1.0);
  vec2 p = vec2(v_uv.x * aspect, v_uv.y);
  vec2 cPos = vec2(0.5 * aspect, 0.5);

  // ---- 光源位置由 u_sun 直接给出（日出→日落的天空弧线，起落点可在屏幕之外） ----
  float focal = max(aspect, 1.0);
  vec2 sunPos = vec2(u_sun.x * aspect, u_sun.y);
  vec2 sp = p - sunPos;
  vec2 sOff = sunPos - cPos;
  // u_active 为粒子数量比例，这里归一化为「特效开启强度」，使四季采用同一系数、只随开关与亮度变化
  float glowVis = clamp(u_active * 6.0, 0.0, 1.0);
  float bright = clamp(u_brightness, 0.0, 1.6);
  float sunAltDeg = clamp(u_sunAlt, -6.0, 90.0);
  // 太阳升高系数：0 = 刚出地平线（低光强），1 = 高悬（强光）。随高度缓慢变化（0° → 30°）
  float sunHigh = smoothstep(0.0, 30.0, sunAltDeg);
  // 贴地平线横向大气散射辉光权重
  float horizonLow = 1.0 - smoothstep(2.0, 20.0, sunAltDeg);
  vec2 hOff = p - sunPos;
  vec2 hQ = vec2(hOff.x / 0.55, hOff.y / 0.105);
  float horizonGlow = exp(-dot(hQ, hQ) * 1.6) * horizonLow;

  // 与 skyBackdrop.js 相同的球极投影：太阳的屏幕半径 = 投影局部缩放 × 视角半径（1 = 画布高度）
  // 球极平面坐标 u = ((x - 0.5) * aspect) / 0.8，v = y / 0.8，局部缩放 = 0.4 * (1 + u² + v²)
  float su = (u_sun.x - 0.5) * aspect / 0.8;
  float sv = u_sun.y / 0.8;
  float sunR = 0.4 * (1.0 + su * su + sv * sv) * SUN_ANGULAR_RADIUS;
  vec2 sunN = sp / max(sunR, 0.00001);
  float n2 = dot(sunN, sunN);

  // ---- 四季基调：季节光强系数与日光色 ----
  float lensSeason = 0.95;
  vec3 srcTint = vec3(1.0, 0.97, 0.93);
  vec3 sunTint = vec3(1.0, 0.97, 0.93);
  float ambA = 0.0;
  vec3 ambCol = vec3(1.0, 0.96, 0.84);
  vec2 gdN = sunN * vec2(1.0, 1.15);
  float sunGlow = exp(-dot(gdN, gdN) * SUN_GLOW_FALLOFF);
  if (u_season < 0.5) {
    lensSeason = 0.94;
    srcTint = vec3(1.0, 0.975, 0.94);
    sunTint = vec3(1.0, 0.975, 0.94);
    ambA = u_active * (sunGlow * 0.11);
    ambCol = mix(vec3(1.0, 0.97, 0.88), vec3(0.96, 1.0, 0.9), 0.35);
  } else if (u_season < 1.5) {
    lensSeason = 1.04;
    srcTint = vec3(1.0, 0.955, 0.885);
    sunTint = vec3(1.0, 0.965, 0.90);
    ambA = u_active * (sunGlow * 0.15);
    ambCol = vec3(1.0, 0.92, 0.70);
  } else if (u_season < 2.5) {
    lensSeason = 0.98;
    srcTint = vec3(1.0, 0.905, 0.79);
    sunTint = vec3(1.0, 0.925, 0.81);
    ambA = u_active * (sunGlow * 0.125);
    ambCol = vec3(1.0, 0.83, 0.54);
  } else {
    lensSeason = 0.76;
    srcTint = vec3(0.84, 0.93, 1.0);
    sunTint = vec3(1.0, 0.975, 0.945);
    vec2 dog1 = (sunN - vec2(-SUN_DOG_OFFSET_X, -SUN_DOG_OFFSET_Y)) * vec2(1.0, 1.4);
    vec2 dog2 = (sunN - vec2(SUN_DOG_OFFSET_X, -SUN_DOG_OFFSET_Y)) * vec2(1.0, 1.4);
    float halo = exp(-dot(gdN, gdN) * SUN_HALO_FALLOFF);
    float dogs = exp(-dot(dog1, dog1) * SUN_DOG_FALLOFF) + exp(-dot(dog2, dog2) * SUN_DOG_FALLOFF);
    ambA = u_active * (sunGlow * 0.075 + halo * 0.03 + dogs * 0.075);
    ambCol = vec3(0.84, 0.93, 1.0);
  }
  ambCol *= u_tint;
  float ambOpacity = clamp(ambA * bright, 0.0, 0.40);
  vec3 srcCol = srcTint * u_tint;
  float lensGain = glowVis * bright * lensSeason;

  // ---- 2D 叠层的透视换算 ----
  vec2 tanOff = sOff / focal;
  float kappa = sqrt(1.0 + dot(tanOff, tanOff));

  vec3 flareL = vec3(0.0);
  // 太阳本体 + PSF 绽放
  flareL += sunBody(sp, t, sunR, sunTint * u_tint, sunHigh, sunAltDeg);

  // 镜头前组的大气前向散射 / 遮光眩光（在 PSF 之外再补一层极柔的画面整体提亮）
  float veil = 0.018 * exp(-n2 * 0.004) + 0.045 * exp(-sqrt(n2) * 0.28);
  flareL += vec3(1.0, 0.965, 0.90) * sunTint * u_tint * veil * mix(0.55, 1.0, sunHigh);

  // ---- 合成：高悬 filmic 高光滚降（核心自然过曝、暖边平滑过渡），低空保色压缩 ----
  vec3 rawFlare = flareL * lensGain;
  float peak = max(rawFlare.r, max(rawFlare.g, rawFlare.b));
  vec3 hueFlare = rawFlare / max(peak, 1.0);
  vec3 mappedFlare = 1.0 - exp(-rawFlare * 1.75);
  float heat = smoothstep(0.12, 0.85, sunHigh);
  vec3 flare = mix(hueFlare, mappedFlare, heat);
  float flareA = clamp(max(flare.r, max(flare.g, flare.b)), 0.0, 1.0);
  // 低空横向大气散射辉光 + 四季环境泛光
  float horizonA = clamp(u_active * horizonGlow * 0.42 * bright, 0.0, 0.46);
  vec3 horizonCol = clamp(mix(ambCol, vec3(1.0, 0.62, 0.36) * u_tint, 0.65), 0.0, 1.0);
  vec3 ambientRGB = ambCol * ambOpacity + horizonCol * horizonA * (1.0 - ambOpacity);
  float ambientA = clamp(ambOpacity + horizonA * (1.0 - ambOpacity), 0.0, 1.0);
  vec3 outRgb = flare + ambientRGB * (1.0 - flareA);
  float outA = clamp(flareA + ambientA * (1.0 - flareA), 0.0, 1.0);
  outRgb = min(outRgb, vec3(outA));
  // 8 位量化抖动
  float dither = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  gl_FragColor = vec4(clamp(outRgb + dither, 0.0, 1.0), clamp(outA + dither, 0.0, 1.0));
}
`;
