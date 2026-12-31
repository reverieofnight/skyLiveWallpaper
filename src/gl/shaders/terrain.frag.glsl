// 地形层：远山剪影 + 近岸水面
// 输出 rgb = 地表辐亮度，a = 覆盖度（1 = 完全遮挡天空）
// 水面反射直接采样天空 / 天体 / 云三层，夕阳与月光会在水面留下倒影光带
in vec2 v_uv;
out vec4 outColor;

precision highp sampler3D;

uniform sampler2D u_sky;
uniform sampler2D u_celestial;
uniform sampler2D u_clouds;
uniform float u_angularScale;
uniform float u_horizonV;
uniform float u_yaw;
uniform float u_aspect;
uniform vec3 u_sunDir;
uniform vec3 u_moonDir;
uniform vec3 u_sunIrradiance;
uniform vec3 u_moonIrradiance;
uniform vec3 u_sunTransmittance;
uniform vec3 u_moonTransmittance;
uniform vec3 u_ambient;
uniform float u_camHeight;
uniform float u_time;

// 山脊轮廓：方位角 → 高度角（弧度）
// 用整数倍频的正弦叠加，保证绕一圈无缝
float ridgeElevation(float az, float seed, float base, float amp) {
  float a = az / (2.0 * PI);
  float h = 0.0;
  h += sin(a * 2.0 * PI * 2.0 + seed) * 0.45;
  h += sin(a * 2.0 * PI * 5.0 + seed * 2.3) * 0.28;
  h += sin(a * 2.0 * PI * 9.0 + seed * 4.1) * 0.16;
  h += sin(a * 2.0 * PI * 17.0 + seed * 1.7) * 0.08;
  h += sin(a * 2.0 * PI * 31.0 + seed * 5.3) * 0.04;
  return base + amp * h;
}

// 地表法线：用轮廓的坡度近似
vec3 ridgeNormal(float az, float slope) {
  vec3 tangent = vec3(cos(az), 0.0, -sin(az));
  return normalize(vec3(0.0, 1.0, 0.0) - tangent * slope);
}

// 采样某个方向上的天空（含云与日月），用于水面反射与大气透视
vec3 sampleScene(vec3 dir) {
  vec2 uv = directionToUv(dir, u_angularScale, u_horizonV, u_yaw, u_aspect);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return vec3(0.0);
  vec4 cl = texture(u_clouds, uv);
  vec3 sky = texture(u_sky, uv).rgb * cl.a + cl.rgb;
  vec3 cel = texture(u_celestial, uv).rgb * cl.a;
  return sky + cel;
}

void main() {
  vec3 ro = vec3(0.0, R_GROUND + u_camHeight, 0.0);
  vec3 rd = viewDirection(v_uv, u_angularScale, u_horizonV, u_yaw, u_aspect);

  float az = atan(rd.x, rd.z);
  float elev = asin(clamp(rd.y, -1.0, 1.0));

  // 三层山脊：越远轮廓越高、越被大气散射冲淡。
  // 用 max 强制保持 eFar > eMid > eNear：否则两层轮廓会交叉，
  // 出现"远山盖在中山前面"的错乱。
  float eNear = ridgeElevation(az, 4.7, 0.006, 0.004);
  float eMid = max(ridgeElevation(az, 2.1, 0.016, 0.009), eNear + 0.003);
  float eFar = max(ridgeElevation(az, 0.0, 0.030, 0.016), eMid + 0.005);

  vec3 haze = sampleScene(vec3(rd.x, 0.0, rd.z));
  vec3 color = vec3(0.0);
  float alpha = 1.0;

  // 地表受光：太阳落到地平线以下就不再有直射光，
  // 否则夜间的水面会被"落日余晖"染成橙色
  vec3 sunLight = u_sunIrradiance * u_sunTransmittance * max(u_sunDir.y, 0.0);
  vec3 moonLight = u_moonIrradiance * u_moonTransmittance * max(u_moonDir.y, 0.0);

  if (elev > eFar) {
    // 高于最远的山脊：仍是天空，不遮挡
    outColor = vec4(0.0);
    return;
  } else if (elev > eMid) {
    // 远山：几乎只剩大气散射的颜色
    color = haze * 0.72;
  } else if (elev > eNear) {
    // 中山
    float e0 = ridgeElevation(az - 0.01, 2.1, 0.016, 0.009);
    float e1 = ridgeElevation(az + 0.01, 2.1, 0.016, 0.009);
    vec3 n = ridgeNormal(az, (e1 - e0) * 0.02);
    float ndl = max(dot(n, u_sunDir), 0.0);
    vec3 lit = vec3(0.10, 0.11, 0.10) * (sunLight * ndl + u_ambient) * 0.3183099;
    color = mix(lit, haze, 0.62);
  } else if (elev > 0.0) {
    // 近山
    float e0 = ridgeElevation(az - 0.01, 4.7, 0.006, 0.004);
    float e1 = ridgeElevation(az + 0.01, 4.7, 0.006, 0.004);
    vec3 n = ridgeNormal(az, (e1 - e0) * 0.02);
    float ndl = max(dot(n, u_sunDir), 0.0);
    vec3 lit = vec3(0.07, 0.08, 0.07) * (sunLight * ndl + u_ambient) * 0.3183099;
    color = mix(lit, haze, 0.30);
  } else {
    // 水面：平面求交 + 波动法线 + 菲涅耳反射
    // 与水面求交；远处波纹的角度尺寸趋近于零，按距离衰减避免出现高频噪点
    float t = min(u_camHeight / max(-rd.y, 1e-4), 26.0);
    vec3 hit = ro + rd * t;
    // 两组不同尺度的波纹叠加
    vec2 p = hit.xz;
    // u_time 以 100 秒为周期回绕，所以漂移必须严格同周期：
    // 直线漂移在回绕那一瞬会整片跳到另一个位置（加速模式下每秒跳 29 次）。
    // 改成圆周运动：速度不变，但首尾相接。
    const float TIME_OMEGA = 0.0628319;   // 2π / 100s
    vec2 drift1 = vec2(cos(u_time * TIME_OMEGA), sin(u_time * TIME_OMEGA)) * 0.80;
    vec2 drift2 = vec2(cos(u_time * TIME_OMEGA * 2.0 + 1.7), sin(u_time * TIME_OMEGA * 2.0 + 1.7)) * 0.40;
    vec2 drift3 = vec2(cos(u_time * TIME_OMEGA + 0.6), sin(u_time * TIME_OMEGA + 0.6)) * 0.16;
    float w1 = noise2(p * 22.0 + drift1);
    float w2 = noise2(p * 47.0 - drift2);
    float w3 = noise2(p * 9.0 + drift3);
    float rippleFade = exp(-t * 0.22);
    vec2 slope = (vec2(w1 - 0.5, w2 - 0.5) * 0.10 + vec2(w3 - 0.5) * 0.05) * rippleFade;
    vec3 n = normalize(vec3(slope.x, 1.0, slope.y));
    vec3 rdir = reflect(rd, n);
    rdir = normalize(rdir);
    if (rdir.y < 0.0) rdir = vec3(rdir.x, 0.001, rdir.z);
    vec3 reflected = sampleScene(rdir);
    float cosTheta = clamp(dot(-rd, n), 0.0, 1.0);
    float fresnel = 0.02 + 0.98 * pow(1.0 - cosTheta, 5.0);
    // 水体自身的散射（深蓝绿）
    vec3 body = vec3(0.02, 0.05, 0.07) * (u_ambient + (sunLight + moonLight) * 0.05);
    color = mix(body, reflected, clamp(fresnel, 0.0, 1.0));
  }

  outColor = vec4(max(color, vec3(0.0)), alpha);
}
