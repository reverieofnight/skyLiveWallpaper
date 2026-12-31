// 大气天空 pass：Rayleigh + Mie + 臭氧的单次散射（含多次散射近似）
// 单位：距离 km，辐亮度以太阳辐照度为 1 归一

in vec2 v_uv;
out vec4 outColor;

uniform vec2 u_res;
uniform float u_angularScale;
uniform float u_horizonV;
uniform float u_yaw;
uniform float u_aspect;
uniform vec3 u_sunDir;
uniform vec3 u_moonDir;
uniform vec3 u_sunIrradiance;
uniform vec3 u_moonIrradiance;
uniform float u_camHeight;

// 多次散射近似系数：把各向同性能量加回天空，暮色与蓝调才成立
const float MULTI_SCATTER = 0.12;

// 从大气内一点沿光线方向到大气顶的透过率
vec3 lightTransmittance(vec3 p, vec3 lightDir) {
  float tTop = intersectSphere(p, lightDir, R_ATMO);
  if (tTop <= 0.0) return vec3(0.0);
  // 视线先撞到地面则完全被遮挡
  if (intersectSphere(p, lightDir, R_GROUND) > 0.0) return vec3(0.0);
  const int LIGHT_STEPS = 12;
  float dt = tTop / float(LIGHT_STEPS);
  vec3 tau = vec3(0.0);
  for (int i = 0; i < LIGHT_STEPS; i++) {
    vec3 q = p + lightDir * ((float(i) + 0.5) * dt);
    tau += densities(length(q) - R_GROUND) * dt;
  }
  vec3 extinction = BETA_RAYLEIGH * tau.x + vec3(BETA_MIE_EXT * tau.y) + BETA_OZONE * tau.z;
  return exp(-extinction);
}

void main() {
  vec3 ro = vec3(0.0, R_GROUND + u_camHeight, 0.0);
  vec3 rd = viewDirection(v_uv, u_angularScale, u_horizonV, u_yaw, u_aspect);

  float tGround = intersectSphere(ro, rd, R_GROUND);
  float tTop = intersectSphere(ro, rd, R_ATMO);
  // 掠射方向（接近地平线）在大气里的行程可达上千公里，
  // 但 60 km 以上密度已指数衰减到可忽略，截到 120 km 既省算力
  // 又避免步进抖动在近地平线炸成噪点
  float tMax = tGround > 0.0 ? tGround : tTop;
  tMax = min(tMax, 120.0);

  vec3 radiance = vec3(0.0);
  vec3 transmittance = vec3(1.0);

  if (tMax > 0.0) {
    const int VIEW_STEPS = 20;
    float dt = tMax / float(VIEW_STEPS);
    float cosSun = dot(rd, u_sunDir);
    float cosMoon = dot(rd, u_moonDir);
    float phaseR = phaseRayleigh(cosSun);
    float phaseM = phaseCornetteShanks(cosSun, 0.76);
    float phaseRm = phaseRayleigh(cosMoon);
    float phaseMm = phaseCornetteShanks(cosMoon, 0.70);
    // 步进起点抖动：低步数下条带明显，用屏幕空间哈希打散
    float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
    for (int i = 0; i < VIEW_STEPS; i++) {
      // 二次分布：近处密、远处疏（大气密度指数衰减，远处几乎不贡献）
      float f0 = (float(i) + jitter) / float(VIEW_STEPS);
      float f1 = (float(i) + 1.0 + jitter) / float(VIEW_STEPS);
      float t0 = f0 * f0 * tMax;
      float t1 = f1 * f1 * tMax;
      dt = t1 - t0;
      vec3 p = ro + rd * ((t0 + t1) * 0.5);
      float h = length(p) - R_GROUND;
      vec3 dens = densities(h);
      vec3 extinction = BETA_RAYLEIGH * dens.x + vec3(BETA_MIE_EXT * dens.y) + BETA_OZONE * dens.z;
      vec3 stepTransmittance = exp(-extinction * dt);

      vec3 sunT = lightTransmittance(p, u_sunDir);
      vec3 moonT = lightTransmittance(p, u_moonDir);

      vec3 single = u_sunIrradiance * sunT * (BETA_RAYLEIGH * dens.x * phaseR + BETA_MIE_SCATTER * dens.y * phaseM)
                  + u_moonIrradiance * moonT * (BETA_RAYLEIGH * dens.x * phaseRm + BETA_MIE_SCATTER * dens.y * phaseMm);
      // 多次散射：各向同性平均辐亮度 psi = 辐照度/(4π) * 系数，
      // 晴空时约等于单次散射的全方向平均值（清空约 14% 的天空亮度来自多次散射）
      vec3 psi = (u_sunIrradiance * sunT + u_moonIrradiance * moonT) * (1.0 / (4.0 * PI)) * MULTI_SCATTER;
      vec3 source = single + (BETA_RAYLEIGH * dens.x + vec3(BETA_MIE_SCATTER * dens.y)) * psi;

      radiance += transmittance * (source - source * stepTransmittance) / max(extinction, vec3(1e-6));
      transmittance *= stepTransmittance;
    }
  }

  // 夜天光：即使无月无日，天空也不是纯黑。
  // 气辉层（约 90 km 高度的发光层）加上积分星光，暗夜天空亮度约 20 mag/arcsec²，
  // 折算成辐亮度是 1e-5 W/m²/sr 量级。夜间曝光量级在数百，
  // 这个值必须比白天天空小六个数量级，再大一点就会被推成灰白。
  float nightFactor = 1.0 - smoothstep(-0.16, 0.02, u_sunDir.y);
  // 气辉是薄层发射体，逐单位立体角的亮度基本与高度角无关
  // （路径变长被投影面积的收缩抵消），只在地平线附近因消光与散射进来的杂散光略亮
  float horizonLift = 1.0 + 0.35 * (1.0 - smoothstep(-0.02, 0.30, rd.y));
  vec3 airglow = vec3(6.5e-6, 9.2e-6, 1.45e-5) * nightFactor * horizonLift;
  radiance += airglow;

  // 地平线以下不再积分大气（地面会挡住视线）
  if (rd.y < 0.0) radiance *= smoothstep(-0.12, 0.02, rd.y);

  radiance = max(radiance, vec3(0.0));
  if (any(isnan(radiance)) || any(isinf(radiance))) radiance = vec3(0.0);

  outColor = vec4(radiance, transmittance.r);
}
