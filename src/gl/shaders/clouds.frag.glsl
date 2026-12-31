// 体积云 pass：沿视线积分云层密度场
// 密度来自 Perlin-Worley 体纹理；光照用短程向光步进 + Beer-Powder + 前向散射相函数
// 输出：rgb = 预乘的云层辐亮度，a = 视线透过率
in vec2 v_uv;
out vec4 outColor;

precision highp sampler3D;

uniform sampler3D u_noiseVolume;
uniform float u_angularScale;
uniform float u_horizonV;
uniform float u_yaw;
uniform float u_aspect;
uniform vec3 u_sunDir;
uniform vec3 u_moonDir;
uniform vec3 u_sunIrradiance;
uniform vec3 u_moonIrradiance;
// 日月穿过大气后的透过率（云层在大气之上，必须单独考虑）
uniform vec3 u_sunTransmittance;
uniform vec3 u_moonTransmittance;
uniform vec3 u_ambient;
// 天空辐亮度（半分辨率）：云的环境光来源
uniform sampler2D u_sky;
// 天空辐亮度转成云的环境光的比例（云的反照率量级）
const float SKY_AMBIENT = 0.06;
uniform float u_camHeight;
uniform float u_cloudBase;
uniform float u_cloudTop;
uniform float u_coverage;
uniform float u_densityScale;
uniform vec2 u_wind;
uniform float u_time;
// 调试通道：0 正常，1 输出密度场，2 输出噪声体切片
uniform int u_debugChannel;

// 噪声体平铺尺度（km）：云的团块尺度约为此值的三分之一
const float CLOUD_SCALE = 13.0;
// 视线最大积分距离（km）：远处云层挤在地平线附近，贡献有限
const float MAX_DISTANCE = 190.0;
const int MAX_STEPS = 64;
const int LIGHT_STEPS = 4;

// 天气图：大尺度云量分布，让云成片而不是均匀铺满
float weatherMap(vec2 p) {
  vec2 q = (p + u_wind * 1.7) / 46.0;
  float w = fbm2(q, 4);
  return clamp(w * 1.9 - 0.25, 0.0, 1.0);
}

// 云密度（不含天气图，便于向光步进复用同一次天气采样）
float cloudDensity(vec3 pos, float coverage, out float heightFrac) {
  float alt = length(pos) - R_GROUND;
  heightFrac = (alt - u_cloudBase) / (u_cloudTop - u_cloudBase);
  if (heightFrac < 0.0 || heightFrac > 1.0) return 0.0;

  // 高度轮廓：云底平坦，云顶蓬松
  float profile = smoothstep(0.0, 0.09, heightFrac) * smoothstep(1.0, 0.48, heightFrac);

  vec3 np = vec3(
    (pos.x + u_wind.x) / CLOUD_SCALE,
    heightFrac,
    (pos.z + u_wind.y) / CLOUD_SCALE);
  // 云的内部结构也要缓慢演化，否则云只是整体平移，看着像贴纸。
  // 相位与 100 秒回绕同步（见 app.js），否则回绕瞬间云会整片跳一下。
  const float TIME_OMEGA = 0.0628319;   // 2π / 100s
  np.xz += vec2(cos(u_time * TIME_OMEGA), sin(u_time * TIME_OMEGA)) * 0.02;
  vec4 n = texture(u_noiseVolume, np);

  // 形状：Perlin-Worley；再按三频 Worley 侵蚀出絮状边缘
  float shape = n.r;
  float erosion = n.g * 0.625 + n.b * 0.25 + n.a * 0.125;
  float d = remap(shape, erosion * 0.62, 1.0, 0.0, 1.0);
  d = remap(d, 1.0 - coverage, 1.0, 0.0, 1.0);
  return clamp(d, 0.0, 1.0) * profile;
}

// 向光步进：求采样点朝向光源方向上的光学厚度
// 步长按几何级数增长：近处细、远处粗，但完全由距离决定，
// 不能随密度变化，否则相邻像素的采样位置会错开，出现硬边与色块
float lightOpticalDepth(vec3 pos, vec3 lightDir, float coverage) {
  float depth = 0.0;
  float step = 0.09;
  float t = 0.0;
  for (int i = 0; i < LIGHT_STEPS; i++) {
    vec3 p = pos + lightDir * (t + step * 0.5);
    float hf;
    depth += cloudDensity(p, coverage, hf) * step;
    t += step;
    step *= 1.85;
  }
  return depth;
}

// 视线步长：随距离线性增长，保证远处云层的角分辨率恒定
float stepLength(float t) {
  return clamp(0.028 + t * 0.018, 0.028, 0.85);
}

void main() {
  vec3 ro = vec3(0.0, R_GROUND + u_camHeight, 0.0);
  vec3 rd = viewDirection(v_uv, u_angularScale, u_horizonV, u_yaw, u_aspect);

  vec3 radiance = vec3(0.0);
  float transmittance = 1.0;
  // 云的环境光来自天空。暮色时霞光集中在太阳方位（实测地平线附近太阳侧与反日侧
  // 相差几个数量级），若只用一份标量环境光，整片云会被染成同一种橙红，
  // 天空本身的方位梯度就被抹平了。这里直接取视线方向的天空辐亮度当环境光。
  vec3 skyLight = texture(u_sky, v_uv).rgb;

  if (u_debugChannel == 2) {
    vec4 n = texture(u_noiseVolume, vec3(v_uv, 0.5));
    outColor = vec4(n.rgb, 1.0);
    return;
  }
  float maxDensity = 0.0;
  // 大气光学厚度：从相机到云层的路程上累积
  vec3 tau = vec3(0.0);

  if (rd.y > 0.004) {
    // 相机在两层云壳内部，射线向上穿出云层：
    // 与球壳的正交点就是"上升到该高度"的距离，底壳在前、顶壳在后
    float tStart = intersectSphere(ro, rd, R_GROUND + u_cloudBase);
    float tEnd = intersectSphere(ro, rd, R_GROUND + u_cloudTop);
    if (tStart > 0.0 && tEnd > tStart) {
      // 视线从相机到云底要穿过整层大气：贴着地平线时这段路程上百公里，
      // 云会被气溶胶散射的日光洗淡，真实世界里那一层云本来就是灰蓝的
      const int ATM_STEPS = 8;
      float dtAtm = tStart / float(ATM_STEPS);
      for (int i = 0; i < ATM_STEPS; i++) {
        vec3 q = ro + rd * ((float(i) + 0.5) * dtAtm);
        float h = length(q) - R_GROUND;
        tau += (BETA_RAYLEIGH * densityRayleigh(h)
          + vec3(BETA_MIE_EXT * densityMie(h))
          + BETA_OZONE * densityOzone(h)) * dtAtm;
      }
      tEnd = min(tEnd, tStart + MAX_DISTANCE);
      float cosSun = dot(rd, u_sunDir);
      float cosMoon = dot(rd, u_moonDir);
      float phaseSun = phaseHG(cosSun, 0.55);
      float phaseMoon = phaseHG(cosMoon, 0.45);
      // 太阳完全落山后云不再被直射
      float sunUp = smoothstep(-0.12, 0.03, u_sunDir.y);
      float moonUp = smoothstep(-0.06, 0.06, u_moonDir.y);

      float t = tStart;
      for (int i = 0; i < MAX_STEPS; i++) {
        if (t > tEnd || transmittance < 0.006) break;
        float dt = stepLength(t);
        vec3 p = ro + rd * t;
        float coverage = clamp(u_coverage * (0.30 + 1.6 * weatherMap(p.xz)), 0.0, 1.0);
        float hf;
        float d = cloudDensity(p, coverage, hf);
        maxDensity = max(maxDensity, d);
        if (d > 0.002) {
          float sigma = max(d * u_densityScale, 1e-4);
          float sunDepth = lightOpticalDepth(p, u_sunDir, coverage);
          float moonDepth = lightOpticalDepth(p, u_moonDir, coverage);
          vec3 sunLight = u_sunIrradiance * u_sunTransmittance * sunUp
            * exp(-sunDepth * u_densityScale * 0.55) * phaseSun;
          vec3 moonLight = u_moonIrradiance * u_moonTransmittance * moonUp
            * exp(-moonDepth * u_densityScale * 0.55) * phaseMoon;
          // 多次散射：云是强散射介质，单次散射只给出百分之几的亮度，
          // 把一部分直射光按各向同性回填，才能得到真实云层的白亮
          vec3 multiScatter = u_sunIrradiance * u_sunTransmittance * sunUp * 0.26
            * exp(-sunDepth * u_densityScale * 0.30);
          vec3 multiScatterMoon = u_moonIrradiance * u_moonTransmittance * moonUp * 0.26
            * exp(-moonDepth * u_densityScale * 0.30);
          // 糖粉效应：密度低的地方（云缘）更暗，厚处更亮
          float powder = 1.0 - exp(-d * 7.0);
          vec3 lightEnergy = (sunLight + multiScatter + moonLight + multiScatterMoon
            + (u_ambient + skyLight * SKY_AMBIENT) * (0.45 + 0.55 * hf)) * mix(0.55, 1.0, powder);
          float stepT = exp(-sigma * dt);
          radiance += transmittance * lightEnergy * (1.0 - stepT) / sigma;
          transmittance *= stepT;
        }
        t += dt;
      }
    }
  }

  if (u_debugChannel == 1) {
    outColor = vec4(vec3(maxDensity), 1.0);
    return;
  }
  // 大气透视：云层在大气之外，远处看到的是被整层大气洗淡后的云。
  // 没有这一步，贴着地平线的云会累积出一条刺眼的高亮带。
  vec3 hazeT = exp(-tau);
  float haze = 1.0 - dot(hazeT, vec3(0.2126, 0.7152, 0.0722));
  radiance *= hazeT;
  transmittance = mix(transmittance, 1.0, haze);
  outColor = vec4(max(radiance, vec3(0.0)), clamp(transmittance, 0.0, 1.0));
}
