#version 300 es
precision highp float;

// 大气物理常量与密度模型（单位：km）
// 参考 Bruneton & Neyret / Hillaire《A Practical Guide to Volumetric Clouds》的天空部分，
// 以及 Lague 的实时大气散射系列。

#define PI 3.141592653589793

#define R_GROUND 6360.0
#define R_ATMO 6420.0

// Rayleigh 散射系数（对 550nm 归一）
const vec3 BETA_RAYLEIGH = vec3(5.802, 13.558, 33.1) * 1e-3;
// Mie 散射 / 消光
const float BETA_MIE_SCATTER = 3.996e-3;
const float BETA_MIE_EXT = 4.40e-3;
// 臭氧吸收（帐篷分布）
const vec3 BETA_OZONE = vec3(0.650, 1.881, 0.085) * 1e-3;

const float SCALE_HEIGHT_RAYLEIGH = 8.0;
const float SCALE_HEIGHT_MIE = 1.2;
const float OZONE_CENTER = 25.0;
const float OZONE_WIDTH = 15.0;

float densityRayleigh(float h) {
  return exp(-h / SCALE_HEIGHT_RAYLEIGH);
}

float densityMie(float h) {
  return exp(-h / SCALE_HEIGHT_MIE);
}

float densityOzone(float h) {
  return max(0.0, 1.0 - abs(h - OZONE_CENTER) / OZONE_WIDTH);
}

// (Rayleigh, Mie, 臭氧) 三个密度分量
vec3 densities(float h) {
  return vec3(densityRayleigh(h), densityMie(h), densityOzone(h));
}

// 射线与球壳的远交点；无交返回 -1
float intersectSphere(vec3 ro, vec3 rd, float radius) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - radius * radius;
  float disc = b * b - c;
  if (disc < 0.0) return -1.0;
  return -b + sqrt(disc);
}

// 数值重映射：把 v 从 [l,h] 映射到 [nl,nh]
float remap(float v, float l, float h, float nl, float nh) {
  return nl + (v - l) / (h - l) * (nh - nl);
}

float phaseRayleigh(float cosT) {
  return 3.0 / (16.0 * PI) * (1.0 + cosT * cosT);
}

// Henyey-Greenstein 相函数
float phaseHG(float cosT, float g) {
  float g2 = g * g;
  float denom = 1.0 + g2 - 2.0 * g * cosT;
  return (1.0 - g2) / (4.0 * PI * denom * sqrt(max(denom, 1e-4)));
}

// Cornette-Shanks：比 HG 更接近真实气溶胶的相位函数（归一化到 ∫p dΩ = 1）
float phaseCornetteShanks(float cosT, float g) {
  float g2 = g * g;
  return 3.0 * (1.0 + g2) * (1.0 + cosT * cosT)
    / (8.0 * PI * (2.0 + g2) * pow(1.0 + g2 - 2.0 * g * cosT, 1.5));
}

// 屏幕坐标 → 视线方向（行星坐标系：y 为天顶，方位角自 +z 起）
// u_angularScale：每个屏幕单位对应的弧度（水平与垂直同尺度，等角）
// u_horizonV：地平线所在的屏幕 v（0 = 底，1 = 顶）
// u_yaw：视窗朝向（方位角偏转）
vec3 viewDirection(vec2 uv, float angularScale, float horizonV, float yaw, float aspect) {
  float azimuth = (uv.x - 0.5) * angularScale * aspect + yaw;
  float altitude = (uv.y - horizonV) * angularScale;
  float ca = cos(altitude);
  // 必须归一化：sin/cos 的相对误差（约 1e-4，软件光栅器更差）会让 |rd| 偏离 1，
  // 而 acos(dot(rd, dir)) 在夹角接近 0 时会把这点偏差放大成 sqrt(2e) 的夹角，
  // 日月盘会因此缩小一半并出现放射状条纹。
  return normalize(vec3(sin(azimuth) * ca, sin(altitude), cos(azimuth) * ca));
}

// 方位角/高度角 → 屏幕 uv（与 viewDirection 互逆）
// 注意：atan 的返回值域是 (-π, π]，与 yaw 相减后可能超出 ±π，
// 必须归一化，否则视窗右半边的方位角会整体跳变一整圈
vec2 directionToUv(vec3 dir, float angularScale, float horizonV, float yaw, float aspect) {
  float altitude = asin(clamp(dir.y, -1.0, 1.0));
  float azimuth = atan(dir.x, dir.z) - yaw;
  azimuth = mod(azimuth + PI, 2.0 * PI) - PI;
  return vec2(0.5 + azimuth / (angularScale * aspect), horizonV + altitude / angularScale);
}
