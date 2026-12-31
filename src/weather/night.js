// 真实天空特效（月亮 + 真实亮星）：单次全屏片元绘制月亮 + 月晕，再以点精灵绘制真实亮星，
// 与晴天镜头光效共用同一 WebGL 画布。
// 月亮采用 NASA CGI Moon Kit 真实月面贴图（assets/moon_map_256.jpg）做球面映射；
// 月面朝向由潮汐锁定基本固定（仅微小天平动），明暗由真实月相角 u_phase 与亮面方向 u_phaseDir 决定，
// 因此上弦 / 下弦 / 盈凸 / 亏凸在白天与夜间都呈现真实相位；亮度由 u_moonLight 按低空大气消光等调制，
// 月晕只在夜间显现（让白天月亮保持真实清晰的轮廓，不出现蓝色光晕）。
// 星星使用内置的约 500 颗真实亮星（视星等 ≤ 4.0，J2000 赤道坐标）：顶点着色器按本地恒星时与观测纬度
// 算出每颗星在地平坐标系中的真实三维方向，再经与太阳 / 月亮相同的球极平面投影（投影中心为面向的
// 地平线方向：北半球朝南、南半球朝北）定位，随季节与夜晚时间沿圆弧真实东升西落、绕天极旋转，
// 星座形状保持不被拉伸，呈现穹顶旋转感而不是平面平移；
// 颜色由 B-V 色指数换算，亮度由星等、低空消光、与太阳出没的交叉淡出及月光压制共同决定，并保留极轻微的闪烁。
// 贴图未加载完成时退回程序化占位月面，加载完成后自动切换。
// 生产构建由 Vite 把贴图作为独立文件输出；预览构建由 esbuild 的 dataurl loader 内联为 Base64。
import MOON_MAP_URL from './assets/moon_map_256.jpg';
import { STAR_DATA, STAR_COUNT } from './stars.js';
import { normalizeLatitude } from './ephemeris.js';

const NIGHT_VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const NIGHT_FRAG_SRC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v_uv;
uniform vec2 u_res;      // 画布像素尺寸
uniform vec2 u_moon;     // 月亮中心：归一化坐标，x 向右、y 向上，以画布宽 / 高为 1（与太阳轨迹同一坐标系）
uniform float u_yBase;   // 屏幕 y 重映射：screenY = u_yBase + u_yScale * u_moon.y（地平线对齐前景剪影最高山脊）
uniform float u_yScale;
uniform float u_night;      // 夜色 0~1（仅控制月晕在拂晓 / 黄昏的淡出；星星另由 u_starVis 控制）
uniform float u_dpr;        // 设备像素比（星点与抗锯齿按设备无关像素保持视觉大小一致）
uniform float u_spin;       // 月球天平动经度偏移（弧度，±0.14 左右），潮汐锁定下的轻微摆动
uniform float u_phase;      // 月相角 i（0 = 满月，π = 新月），决定明暗界线与照面率
uniform float u_phaseDir;   // 亮面朝向角（弧度，x 右、y 上）：由太阳相对月亮的地平切平面方向算出
uniform float u_moonLight;  // 月亮整体亮度系数 0~1（含高太阳轻微压暗、低空消光与地平线淡入淡出）
uniform float u_mapReady;   // 真实月面贴图是否已就绪（0 = 程序化占位月面，1 = 真实贴图）
uniform sampler2D u_map; // 等距圆柱投影月面贴图（居中 0° 经线，上北下南）
uniform sampler2D u_ridge; // 256×1 前景山脊高度曲线（R 通道：自画布底部起的屏幕高度）

const float MOON_RADIUS = 0.034;  // 月亮半径（画布高度倍数）
const float MOON_AXIS_TILT = 0.34;// 自转轴相对画面竖直线的倾角（弧度，约 19.5°，北极略向右倾）

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    s += a * vnoise(p);
    p = p * 2.03 + vec2(17.1, 9.2);
    a *= 0.5;
  }
  return s;
}

void main() {
  vec2 uv = v_uv;
  float aspect = u_res.x / u_res.y;
  float hpx = u_res.y;
  vec3 col = vec3(0.0);

  // ---- 月亮：圆盘（真实月面贴图做球面映射 + 真实月相照明）+ 双层月晕 ----
  vec2 mpos = vec2((0.5 + u_yScale * (u_moon.x - 0.5)) * aspect, u_yBase + u_yScale * u_moon.y);
  vec2 p = vec2(uv.x * aspect, uv.y);
  float R = MOON_RADIUS;
  vec2 dq = (p - mpos) / R;
  float r = length(dq);
  if (r < 12.0) {
    float rpx = R * hpx;
    float aa = 1.3 * u_dpr / rpx;
    float disk = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, r);

    // 球面映射：圆盘坐标 (x 右, y 上, z 朝向观察者) → 先绕视线方向倾斜自转轴，再取经纬度采样等距圆柱贴图
    float z = sqrt(max(1.0 - r * r, 0.0));
    vec3 sn = vec3(dq.x, dq.y, z);
    float ct = cos(MOON_AXIS_TILT);
    float st = sin(MOON_AXIS_TILT);
    vec3 q = vec3(ct * sn.x + st * sn.y, -st * sn.x + ct * sn.y, sn.z);
    float lat = asin(clamp(q.y, -1.0, 1.0));
    float lon = atan(q.x, q.z) + u_spin;
    vec2 tuv = vec2(lon / 6.2831853 + 0.5, 0.5 - lat / 3.14159265);
    // 贴图颜色偏灰、对比偏低：绕中灰提对比并略偏冷白，使月海与高地层次清晰（球面明暗另行叠加）
    // 高光用软肩压缩：避免高地反照率被裁切成纯白，满月时仍保留月海与辐射纹层次
    vec3 albedo = texture2D(u_map, tuv).rgb;
    vec3 g = (albedo - 0.62) * 1.70 + 0.56;
    albedo = mix(g, 0.90 + 0.10 * (1.0 - exp(-(g - 0.90) / 0.10)), step(0.90, g));
    float nz = z;
    float limb = 0.86 + 0.14 * pow(nz, 0.55);
    float lit = 0.96 + 0.05 * dot(dq, vec2(-0.35, 0.45));
    vec3 surfaceMap = albedo * vec3(0.94, 0.96, 1.0) * limb * lit * 1.06;

    // 程序化占位月面（贴图未就绪时）
    float n1 = fbm(dq * 2.15 + vec2(4.3, 1.7));
    float n2 = fbm(dq * 5.30 + vec2(9.1, 3.3));
    float mare = smoothstep(0.46, 0.66, n1 * 0.76 + n2 * 0.24);
    float limbP = 0.80 + 0.20 * pow(nz, 0.55);
    float litP = 0.95 + 0.07 * dot(dq, vec2(-0.35, 0.45));
    vec3 surfaceProc = mix(vec3(0.93, 0.95, 1.0), vec3(0.58, 0.62, 0.72), mare * 0.52) * limbP * litP;
    vec3 surface = mix(surfaceProc, surfaceMap, u_mapReady);

    // 真实月相照明：太阳方向 S 与视线夹角为相位角 u_phase，在屏幕切平面的投影方向为 u_phaseDir。
    // dot(sn, S) 给出球面每点受光，明暗界线自然为椭圆（上弦 / 下弦为直线），照面率与真实天文一致。
    vec3 S = vec3(sin(u_phase) * cos(u_phaseDir), sin(u_phase) * sin(u_phaseDir), cos(u_phase));
    float sunLit = dot(sn, S);
    float earthshine = 0.025; // 地照：暗面极微弱可见，避免新月前后圆盘边缘完全消失
    float illum = earthshine + (1.0 - earthshine) * smoothstep(-0.055, 0.055, sunLit);
    float phaseFraction = 0.5 * (1.0 + cos(u_phase)); // 月晕随照面率增强
    float far = max(r - 1.0, 0.0);
    float halo = (0.22 * exp(-far * 1.9) + 0.055 * exp(-far * 0.55)) * phaseFraction;
    vec3 haloCol = vec3(0.60, 0.72, 1.0);
    vec3 moonLayer = (surface * illum * disk + haloCol * halo * (1.0 - disk) * u_night) * u_moonLight;
    col = col * (1.0 - disk) + moonLayer;
  }

  // 沿起伏山脊遮挡月亮与月晕：低于山脊处平滑淡出，由前景剪影层真实挡住
  float ridge = texture2D( u_ridge, vec2( uv.x, 0.5 ) ).r;
  col *= smoothstep( ridge - 0.002, ridge + 0.004, uv.y );

  vec3 lit3 = col;
  float a = clamp(max(lit3.r, max(lit3.g, lit3.b)), 0.0, 1.0);
  // 8 位量化抖动：打散月晕与暗星在深色背景上的同心色阶（预乘 alpha，抖动同时作用于颜色与 alpha）
  float dither = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  vec3 outRgb = clamp(lit3 + dither * max(a, 0.02), 0.0, 1.0);
  float outA = clamp(a + dither, 0.0, 1.0);
  outRgb = min(outRgb, vec3(outA));
  gl_FragColor = vec4(outRgb, outA);
}
`;

// 真实亮星：每颗星一个点精灵，顶点属性来自内置星表（赤经、赤纬、颜色、视星等）。
// 先在观测者地平坐标系（东、北、天顶）里得到星星的真实三维方向，再按与太阳 / 月亮相同的
// 球极平面投影（投影中心为面向的地平线方向：北半球正南、南半球正北）映射到画布：
// 天球绕天极旋转时，星星在画面中沿圆弧成组移动，靠近天顶自然收拢放大、两侧沿弧线升起落下，
// 星座形状保持不被拉伸，呈现真正的穹顶旋转感而不是平面平移。
const STAR_VERT_SRC = `
precision highp float;
attribute vec2 a_sky;    // 赤经、赤纬（度，J2000）
attribute vec3 a_color;  // 按 B-V 色指数换算的星点颜色
attribute float a_mag;   // 视星等
uniform vec2 u_res;      // 画布像素尺寸（宽高比决定水平视场，与 skyView.js 一致）
uniform float u_sky;     // 本地恒星时（弧度）
uniform float u_lat;     // 观测纬度（度）
uniform float u_yaw;     // 视窗朝向方位角（度）
uniform float u_starVis; // 星空整体可见度 0~1（太阳贴近地平线及以下时保持 1，升起过程中与太阳交叉淡出）
uniform float u_time;    // 秒（极轻微闪烁）
uniform float u_dpr;     // 设备像素比
uniform float u_moonLight; // 月光强度 0~1，满月附近会压低星空
uniform float u_yBase;     // 屏幕 y 重映射：screenY = u_yBase + u_yScale * sy
uniform float u_yScale;
varying vec3 v_color;
varying float v_bright;

void main() {
  float ra = radians(a_sky.x);
  float dec = radians(a_sky.y);
  float lat = radians(u_lat);
  float H = u_sky - ra; // 时角（西正）
  float cosDec = cos(dec);
  // 赤道坐标 → 观测者地平坐标系：east 东、north 北、up 天顶（均为单位方向分量）
  float east = -cosDec * sin(H);
  float north = sin(dec) * cos(lat) - cosDec * sin(lat) * cos(H);
  float up = sin(dec) * sin(lat) + cosDec * cos(lat) * cos(H);
  float alt = degrees(asin(clamp(up, -1.0, 1.0))); // 高度角（度）
  // 旋转到视窗坐标系：yaw 方向为前方，右方为面向 yaw 时的顺时针 90°（面向南时右方为西）
  float yaw = radians(u_yaw);
  float along = north * cos(yaw) + east * sin(yaw);
  float right = east * cos(yaw) - north * sin(yaw);
  // 球极平面投影（与 projectSkyPosition 相同）：
  // 投影中心在正前方地平线，地平线落在下沿 y=0，天顶位于 80% 高度处（顶端留一点越过天顶的北侧高空）；
  // 平移与横纵使用同一缩放系数 0.8（保角、等比例），星过天顶不会被顶边截断
  float denom = 1.0 + along;
  float safeDenom = max(denom, 0.02);
  float aspect = u_res.x / max(u_res.y, 1.0);
  float sx = 0.5 + 0.8 * (right / safeDenom) / aspect;
  float sy = 0.8 * (up / safeDenom);
  // 与天空一致的前景地平线重映射：x 绕 0.5 缩放、y 抬到前景山脊并同比例缩放（保角）
  sx = 0.5 + u_yScale * (sx - 0.5);
  sy = u_yBase + u_yScale * sy;
  float visible = step(0.02, denom) * step(0.0, up)
    * step(0.0, sx) * step(sx, 1.0) * step(0.0, sy) * step(sy, 1.0);
  if (visible > 0.5) {
    gl_Position = vec4(sx * 2.0 - 1.0, sy * 2.0 - 1.0, 0.0, 1.0);
    // 星等 → 相对亮度（每差 5 等亮度 100 倍），柔和压缩到屏幕可呈现的范围
    float flux = pow(10.0, -0.4 * a_mag);
    gl_PointSize = u_dpr * (2.6 + 2.6 * pow(flux, 0.38));
    // 低空大气消光与地平淡出，与日月保持同一套观感
    float ext = clamp(0.18 + 0.82 * (1.0 - exp(-max(alt, 0.0) / 9.5)), 0.0, 1.0);
    float horizonFade = smoothstep(0.0, 1.0, alt);
    // 星空随太阳的出现 / 隐去交叉淡出：亮星比暗星多留一会儿，模拟真实观测里亮星在微光中最后消失；
    // 星光系数在夜间为满值（不再用蒙影提前压低），月亮越亮，星空越暗
    float dusk = smoothstep(0.0, 1.0, clamp(u_starVis * (1.18 - 0.06 * min(a_mag, 4.0)), 0.0, 1.0));
    float moonDim = 1.0 - 0.55 * clamp(u_moonLight, 0.0, 1.0);
    float seed = fract(sin(dot(a_sky, vec2(12.9898, 78.233))) * 43758.5453);
    float twinkle = 1.0 + 0.08 * sin(u_time * (0.6 + seed * 1.2) + seed * 6.2831853);
    v_bright = clamp(0.25 + 0.75 * pow(flux, 0.4), 0.2, 1.35)
      * ext * horizonFade * dusk * moonDim * twinkle;
    v_color = a_color;
  } else {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    gl_PointSize = 0.0;
    v_color = vec3(0.0);
    v_bright = 0.0;
  }
}
`;

const STAR_FRAG_SRC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec3 v_color;
varying float v_bright;
uniform vec2 u_res;      // 画布像素尺寸
uniform vec2 u_moon;     // 月亮中心（归一化坐标，y 向上）
uniform float u_moonLight; // 月亮是否可见（>0 时星点在月面圆盘内被遮挡）
uniform float u_yBase;   // 与月亮着色器相同的屏幕 y 重映射
uniform float u_yScale;
uniform sampler2D u_ridge; // 256×1 前景山脊高度曲线
const float MOON_RADIUS = 0.034;

void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  // 低于山脊的星点不显示
  float ridge = texture2D( u_ridge, vec2( gl_FragCoord.x / u_res.x, 0.5 ) ).r;
  if ( gl_FragCoord.y / u_res.y < ridge ) discard;
  // 月面圆盘遮挡：月亮整体用半透明叠加绘制，暗面接近透明，需要单独把圆盘内的星点剔除
  if (u_moonLight > 0.001) {
    float aspect = u_res.x / u_res.y;
    vec2 mpos = vec2((0.5 + u_yScale * (u_moon.x - 0.5)) * aspect, u_yBase + u_yScale * u_moon.y);
    vec2 sp = vec2(gl_FragCoord.x / u_res.y, gl_FragCoord.y / u_res.y);
    if (length(sp - mpos) < MOON_RADIUS * 1.01) discard;
  }
  float core = exp(-r2 * 4.5);
  float glow = 0.16 * exp(-r2 * 1.4);
  float a = clamp(v_bright * (core + glow), 0.0, 1.0);
  gl_FragColor = vec4(v_color * a, a);
}
`;

// 月相角、亮面朝向、天平动与月亮亮度均由调用方按真实星历传入；
// 不传时默认满月正对亮面，保证暂停 / 拖动时间轴时月面相位与所选时刻严格对应

function compileShader(gl, type, src) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error('夜间特效着色器编译失败：' + log);
  }
  return shader;
}

// B-V 色指数 → 星点 RGB（先按黑体温度近似换算，再略微向白色柔和并归一化到最大通道 1）
function bvToRgb(bv) {
  const b = Math.max(-0.4, Math.min(2.0, Number.isFinite(bv) ? bv : 0.65));
  const kelvin = 4600 * (1 / (0.92 * b + 1.7) + 1 / (0.92 * b + 0.62));
  const temp = kelvin / 100;
  let r;
  let g;
  let bl;
  if (temp <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(temp) - 161.1195681661;
    bl = temp <= 19 ? 0 : 138.5177312231 * Math.log(temp - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(temp - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(temp - 60, -0.0755148492);
    bl = 255;
  }
  const norm = (v) => Math.max(0, Math.min(255, v)) / 255;
  const white = 0.22;
  let rr = norm(r) * (1 - white) + white;
  let gg = norm(g) * (1 - white) + white;
  let bb = norm(bl) * (1 - white) + white;
  const max = Math.max(rr, gg, bb) || 1;
  rr /= max;
  gg /= max;
  bb /= max;
  return [rr, gg, bb];
}

// 星表 → 顶点缓冲：[raDeg, decDeg, r, g, b, mag] × STAR_COUNT
function buildStarVertices() {
  const vertices = new Float32Array(STAR_COUNT * 6);
  for (let i = 0; i < STAR_COUNT; i++) {
    const ra = STAR_DATA[i * 4] / 100;
    const dec = STAR_DATA[i * 4 + 1] / 100;
    const mag = STAR_DATA[i * 4 + 2] / 100;
    const bv = STAR_DATA[i * 4 + 3] / 100;
    const [r, g, b] = bvToRgb(bv);
    const o = i * 6;
    vertices[o] = ra;
    vertices[o + 1] = dec;
    vertices[o + 2] = r;
    vertices[o + 3] = g;
    vertices[o + 4] = b;
    vertices[o + 5] = mag;
  }
  return vertices;
}

// 夜间绘制层：复用外部已创建的 WebGL 上下文（与天气特效共用同一块画布）。
// 属性由调用方通过 bindAttribs(attrs) 统一绑定（attrs 为 [{ location, buffer, size, stride, offset }]），
// 以便与天气着色器共用属性状态管理；清屏也由调用方统一负责。
// 预览页仍可通过 createNightRenderer 在独立画布上使用。
export function createNightLayer(gl, bindAttribs) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, NIGHT_VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, NIGHT_FRAG_SRC);
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error('夜间特效着色器链接失败：' + log);
  }
  const aPos = gl.getAttribLocation(program, 'a_pos');
  const buffer = gl.createBuffer();
  if (aPos < 0 || !buffer) {
    if (buffer) gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
    throw new Error('夜间特效顶点属性或缓冲初始化失败');
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  const uRes = gl.getUniformLocation(program, 'u_res');
  const uMoon = gl.getUniformLocation(program, 'u_moon');
  const uNight = gl.getUniformLocation(program, 'u_night');
  const uDpr = gl.getUniformLocation(program, 'u_dpr');
  const uSpin = gl.getUniformLocation(program, 'u_spin');
  const uPhase = gl.getUniformLocation(program, 'u_phase');
  const uPhaseDir = gl.getUniformLocation(program, 'u_phaseDir');
  const uMoonLight = gl.getUniformLocation(program, 'u_moonLight');
  const uMapReady = gl.getUniformLocation(program, 'u_mapReady');
  const uMap = gl.getUniformLocation(program, 'u_map');
  const uYBase = gl.getUniformLocation(program, 'u_yBase');
  const uYScale = gl.getUniformLocation(program, 'u_yScale');
  const uRidge = gl.getUniformLocation(program, 'u_ridge');
  gl.useProgram(program);
  gl.uniform1i(uMap, 0);
  gl.uniform1i(uRidge, 1);

  // 真实亮星程序与静态顶点缓冲（519 颗星，坐标 / 颜色 / 星等固定不变，每帧只更新恒星时、纬度等 uniform）
  const starVs = compileShader(gl, gl.VERTEX_SHADER, STAR_VERT_SRC);
  const starFs = compileShader(gl, gl.FRAGMENT_SHADER, STAR_FRAG_SRC);
  const starProgram = gl.createProgram();
  gl.attachShader(starProgram, starVs);
  gl.attachShader(starProgram, starFs);
  gl.linkProgram(starProgram);
  gl.deleteShader(starVs);
  gl.deleteShader(starFs);
  if (!gl.getProgramParameter(starProgram, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(starProgram);
    gl.deleteProgram(starProgram);
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
    throw new Error('亮星着色器链接失败：' + log);
  }
  const aSky = gl.getAttribLocation(starProgram, 'a_sky');
  const aColor = gl.getAttribLocation(starProgram, 'a_color');
  const aMag = gl.getAttribLocation(starProgram, 'a_mag');
  const starBuffer = gl.createBuffer();
  if (aSky < 0 || aColor < 0 || aMag < 0 || !starBuffer) {
    if (starBuffer) gl.deleteBuffer(starBuffer);
    gl.deleteProgram(starProgram);
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
    throw new Error('亮星顶点属性或缓冲初始化失败');
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, starBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, buildStarVertices(), gl.STATIC_DRAW);
  const starU = {
    res: gl.getUniformLocation(starProgram, 'u_res'),
    moon: gl.getUniformLocation(starProgram, 'u_moon'),
    moonLight: gl.getUniformLocation(starProgram, 'u_moonLight'),
    sky: gl.getUniformLocation(starProgram, 'u_sky'),
    lat: gl.getUniformLocation(starProgram, 'u_lat'),
    yaw: gl.getUniformLocation(starProgram, 'u_yaw'),
    night: gl.getUniformLocation(starProgram, 'u_starVis'),
    time: gl.getUniformLocation(starProgram, 'u_time'),
    dpr: gl.getUniformLocation(starProgram, 'u_dpr'),
    yBase: gl.getUniformLocation(starProgram, 'u_yBase'),
    yScale: gl.getUniformLocation(starProgram, 'u_yScale'),
    ridge: gl.getUniformLocation(starProgram, 'u_ridge'),
  };

  // 真实月面贴图：外部 JPG 异步加载后上传为 2 的幂尺寸纹理（256×128：经度方向 REPEAT 无缝、纬度方向 CLAMP、三线性 mipmap）
  let moonMap = null;
  let mapReady = false;
  let destroyed = false;
  const mapImage = new Image();
  mapImage.onload = () => {
    if (destroyed || gl.isContextLost()) return;
    const tex = gl.createTexture();
    if (!tex) return;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mapImage);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
    moonMap = tex;
    mapReady = true;
  };
  mapImage.onerror = () => {
    mapReady = false;
  };
  mapImage.src = MOON_MAP_URL;

  let dpr = 1;
  let pxWidth = 1;
  let pxHeight = 1;

  function setSize(width, height, pixelRatio = 1) {
    pxWidth = Math.max(1, width);
    pxHeight = Math.max(1, height);
    dpr = pixelRatio;
  }

  function render({
    time = 0,
    moonX = 0.5,
    moonY = 0.5,
    night = 0,
    stars = night,
    spin = 0,
    sky = 0,
    phase = 0,
    phaseDir = 0,
    moonLight = 0,
    latitude = 35,
    yBase = 0,
    yScale = 1,
    ridgeTex = null,
  }) {
    if (night <= 0.001 && moonLight <= 0.001 && stars <= 0.001) return;
    if (ridgeTex) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, ridgeTex);
    }
    // 1) 月亮 + 月晕
    gl.useProgram(program);
    bindAttribs([{ location: aPos, buffer, size: 2 }]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, moonMap);
    gl.uniform2f(uRes, pxWidth, pxHeight);
    gl.uniform2f(uMoon, moonX, moonY);
    gl.uniform1f(uYBase, yBase);
    gl.uniform1f(uYScale, yScale);
    gl.uniform1f(uNight, night);
    gl.uniform1f(uDpr, dpr);
    gl.uniform1f(uSpin, spin);
    gl.uniform1f(uPhase, phase);
    gl.uniform1f(uPhaseDir, phaseDir);
    gl.uniform1f(uMoonLight, moonLight);
    gl.uniform1f(uMapReady, mapReady ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // 2) 真实亮星：绘制在月亮之后，片元着色器里剔除月面圆盘内的星点
    if (stars > 0.001) {
      const lat = normalizeLatitude(latitude);
      gl.useProgram(starProgram);
      bindAttribs([
        { location: aSky, buffer: starBuffer, size: 2, stride: 24, offset: 0 },
        { location: aColor, buffer: starBuffer, size: 3, stride: 24, offset: 8 },
        { location: aMag, buffer: starBuffer, size: 1, stride: 24, offset: 20 },
      ]);
      gl.uniform2f(starU.res, pxWidth, pxHeight);
      gl.uniform2f(starU.moon, moonX, moonY);
      gl.uniform1f(starU.yBase, yBase);
      gl.uniform1f(starU.yScale, yScale);
      gl.uniform1f(starU.moonLight, moonLight);
      gl.uniform1f(starU.sky, sky);
      gl.uniform1f(starU.lat, lat);
      gl.uniform1f(starU.yaw, lat >= 0 ? 180 : 0);
      gl.uniform1f(starU.night, stars);
      gl.uniform1f(starU.time, time);
      gl.uniform1f(starU.dpr, dpr);
      gl.uniform1i(starU.ridge, 1);
      gl.drawArrays(gl.POINTS, 0, STAR_COUNT);
    }
  }

  function destroy(skipCleanup = false) {
    destroyed = true;
    mapImage.onload = null;
    mapImage.onerror = null;
    if (!skipCleanup && !gl.isContextLost()) {
      if (moonMap) gl.deleteTexture(moonMap);
      if (starBuffer) gl.deleteBuffer(starBuffer);
      gl.deleteProgram(starProgram);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    }
    moonMap = null;
  }

  return { setSize, render, destroy };
}

// 预览页专用：独立画布 / 独立 WebGL 上下文（生产 WE 已与天气特效共用同一画布，走 createNightLayer）
export function createNightRenderer({ canvas }) {
  const gl = canvas.getContext('webgl', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'low-power',
  });
  if (!gl) {
    throw new Error('当前环境不支持 WebGL，无法显示夜间特效');
  }
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.CULL_FACE);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);

  let activeAttribs = [];
  const layer = createNightLayer(gl, (attrs) => {
    activeAttribs.forEach((loc) => gl.disableVertexAttribArray(loc));
    activeAttribs = [];
    for (const attr of attrs) {
      gl.bindBuffer(gl.ARRAY_BUFFER, attr.buffer);
      gl.enableVertexAttribArray(attr.location);
      gl.vertexAttribPointer(attr.location, attr.size, gl.FLOAT, false, attr.stride || 0, attr.offset || 0);
      activeAttribs.push(attr.location);
    }
  });

  function resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    canvas.width = w;
    canvas.height = h;
    layer.setSize(w, h, dpr);
    gl.viewport(0, 0, w, h);
  }

  function clear() {
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  function render(params) {
    clear();
    layer.render(params);
  }

  function destroy() {
    layer.destroy();
    activeAttribs.forEach((loc) => gl.disableVertexAttribArray(loc));
    activeAttribs = [];
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  return { resize, render, clear, destroy };
}
