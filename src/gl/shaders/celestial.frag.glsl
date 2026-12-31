// 天体层：太阳盘、月亮盘（带相位与地照）、银河带
// 与大气 pass 分开渲染到全分辨率 HDR 目标，保证日盘边缘锐利
//
// 圆盘单独在"显示域"里计算：日盘比夜空亮 5~6 个数量级，
// 若把物理辐亮度直接送进全局色调映射，整块会糊成纯白圆盘——
// 月相看不见，落日也会被洗成白色（逐通道压缩会把三个通道一起压到白点）。
// 所以这里只压总量、不动色相：大气透过率决定颜色，幂律决定月相层次。
// 输出时统一除以曝光，合成阶段会乘回来，于是圆盘与天空仍在同一量纲，
// 水面反射也因此保持一致。

in vec2 v_uv;
out vec4 outColor;

uniform float u_angularScale;
uniform float u_horizonV;
uniform float u_yaw;
uniform float u_aspect;
uniform vec3 u_sunDir;
uniform vec3 u_moonDir;
uniform vec3 u_sunIrradiance;
uniform vec3 u_moonSolarIrradiance;
uniform vec3 u_sunTransmittance;
uniform float u_sunRadius;
uniform float u_moonRadius;
// 曝光：圆盘在显示域计算，输出时除以它
uniform float u_exposure;
// 圆盘亮部在显示域的目标亮度
uniform float u_sunTarget;
uniform float u_moonTarget;
// 月盘暗部（地照）在显示域的亮度
uniform float u_moonEarthLevel;
// 满照度月面辐亮度（逐通道），把月面亮度归一化到 0~1
uniform vec3 u_moonFullRadiance;
// 日盘外围柔光在显示域的强度
uniform float u_sunGlowLevel;
// 调试通道：0 正常，1 只画银河，2 只画太阳，3 只画月亮
uniform int u_debugChannel;

// 地照：地球反照照亮月面暗部。物理上只有亮面的 1/12000
// （地球反照率 0.3 × 从月球看地球的立体角 8.6e-4 sr），
// 夜里照搬物理值会让月面暗部比夜空还暗、月相完全看不见，
// 所以暗部亮度单独在显示域给（见 u_moonEarthLevel）。
const float EARTHSHINE_RATIO = 8.3e-5;

// 赤道坐标 → 银道坐标（IAU 定义：银心方向为银道 x，北银极为银道 z）
const mat3 EQUATORIAL_TO_GALACTIC = mat3(
  -0.0548755604, 0.4941094275, -0.8676661490,
  -0.8734370902, -0.4448296300, -0.1980763734,
  -0.4838350155, 0.7469822445, 0.4559837762);

// 月面反照率：高月海（暗）+ 中频起伏 + 陨石坑
vec3 moonAlbedo(vec3 n) {
  float maria = smoothstep(0.42, 0.62, noise3(n * 2.2 + vec3(11.3, 4.1, 7.7)));
  float relief = noise3(n * 9.0) * 0.6 + noise3(n * 26.0) * 0.4;
  // 陨石坑：高频噪声取阈值形成坑缘
  float crater = smoothstep(0.62, 0.78, noise3(n * 18.0));
  float base = mix(0.085, 0.145, maria);
  base *= 0.82 + 0.28 * relief;
  base *= 1.0 - 0.22 * crater;
  return vec3(base * 1.02, base * 1.0, base * 0.96);
}

void main() {
  vec3 rd = viewDirection(v_uv, u_angularScale, u_horizonV, u_yaw, u_aspect);
  vec3 milkyWayColor = vec3(0.0);
  vec3 sunColor = vec3(0.0);
  vec3 moonColor = vec3(0.0);

  // ---- 银河：沿银道面的弥散辉光 ----
  {
    vec3 gal = EQUATORIAL_TO_GALACTIC * rd;
    float galacticLat = asin(clamp(gal.z, -1.0, 1.0));
    float galacticLon = atan(gal.y, gal.x);
    // 主带：离银道面越远越暗
    float band = exp(-pow(galacticLat / 0.125, 2.0));
    // 银心方向（银经 0）有明显隆起
    float bulge = pow(max(0.0, cos(galacticLon)), 2.0);
    // 暗尘带：银心附近把主带从中切开
    float dustLane = smoothstep(0.015, 0.085, abs(galacticLat + 0.028)) * bulge;
    // 云絮结构：多倍频噪声，避免出现块状噪点
    float clouds = 0.40 + 0.80 * fbm3(rd * 6.5, 4);
    float milkyWay = band * (0.30 + 1.05 * bulge) * clouds * (1.0 - 0.72 * dustLane);
    milkyWayColor = vec3(0.93, 0.95, 1.0) * milkyWay * 2.2e-4;
  }

  // ---- 太阳盘 ----
  {
    // 用真实夹角判断圆盘：若用 sin(夹角) 会在对跖点处同样归零，
    // 把日盘与光晕错误地画到天空正对面
    float angle = acos(clamp(dot(rd, u_sunDir), -1.0, 1.0));
    float r = angle / u_sunRadius;
    if (r < 1.0) {
      float mu = sqrt(max(0.0, 1.0 - r * r));
      // 临边昏暗：越靠近边缘越暗
      float limb = 0.32 + 0.68 * pow(mu, 0.42);
      // 日面辐亮度 = 辐照度 / 立体角；再乘大气透过率，
      // 于是落日是橙红色而不是白热（色相在这里保住）
      float solidAngle = PI * u_sunRadius * u_sunRadius;
      vec3 ratio = u_sunTransmittance * limb;   // 满照度日面 = 1
      sunColor = ratio * u_sunTarget;
    }
    // 日盘外围的柔光（米氏近场散射的补充）
    float glow = exp(-angle / (u_sunRadius * 6.0));
    sunColor += u_sunTransmittance * glow * u_sunGlowLevel
      * smoothstep(-0.06, 0.02, u_sunDir.y);
  }

  // ---- 月亮盘 ----
  {
    float angle = acos(clamp(dot(rd, u_moonDir), -1.0, 1.0));
    if (angle < u_moonRadius) {
      // 月面法线：月球是个球，法线要带曲率项。
      // 由球面几何（视线与球面交点）直接得到：
      //   n ∝ -(sin²θ + s·cosθ)·u + (cosθ - s)·sinθ·切向方向
      // θ 为视线与月心方向的夹角，s = sqrt(sin²α - sin²θ)，α 为月面角半径。
      // 旧写法 normalize(rd - u_moonDir*cosθ) 丢掉了朝观察者的那一份，
      // 月面几乎变成一张平板：月相位置、月海纹理全都错。
      float sinA = sin(angle);
      float cosA = cos(angle);
      float s = sqrt(max(0.0,
        sin(u_moonRadius) * sin(u_moonRadius) - sinA * sinA));
      vec3 tangent = rd - u_moonDir * dot(rd, u_moonDir);
      float tlen = length(tangent);
      vec3 tHat = tlen > 1e-6 ? tangent / tlen : vec3(0.0);
      vec3 n = normalize(-u_moonDir * (sinA * sinA + s * cosA)
        + tHat * ((cosA - s) * sinA));
      // 月面坐标系：z 指向观察者
      vec3 zAxis = -u_moonDir;
      vec3 xAxisRaw = u_sunDir - zAxis * dot(u_sunDir, zAxis);
      vec3 xAxis = length(xAxisRaw) > 1e-4 ? normalize(xAxisRaw) : normalize(cross(vec3(0.0, 1.0, 0.0), zAxis));
      float elongation = acos(clamp(dot(u_moonDir, u_sunDir), -1.0, 1.0));
      // 满月时太阳在观察者身后（伸直角 180°），新月时在对面
      vec3 sunInMoon = -cos(elongation) * zAxis + sin(elongation) * xAxis;
      float lambert = max(0.0, dot(n, sunInMoon));
      vec3 albedo = moonAlbedo(n);
      // 亮面：物理辐亮度归一化到"满月亮度 = 1"，再乘显示域目标亮度
      vec3 litRatio = albedo * lambert * u_moonSolarIrradiance * 0.3183099 / u_moonFullRadiance;
      // 暗面（地照）：显示域亮度按反照率纹理分布
      vec3 earth = albedo * (u_moonEarthLevel / 0.115);
      moonColor = litRatio * u_moonTarget + earth * (1.0 - lambert);
    }
  }

  vec3 color = milkyWayColor + sunColor + moonColor;
  // 地平线以下属于地面，天体层不该继续绘制
  color *= smoothstep(-0.03, 0.015, rd.y);

  bool debug = u_debugChannel != 0;
  // 调试通道输出的是 HDR 辐亮度：合成阶段会再乘一次曝光，
  // 显示域的数值（日月盘）必须先除回曝光，否则调试视图会过曝 350 倍
  if (u_debugChannel == 1) color = milkyWayColor;
  else if (u_debugChannel == 2) color = sunColor / u_exposure;
  else if (u_debugChannel == 3) color = moonColor / u_exposure;

  // 圆盘在显示域，除以曝光交回 HDR 缓冲（合成阶段会乘回来）
  outColor = vec4(max(color, vec3(0.0)) / (debug ? 1.0 : u_exposure), 1.0);
}
