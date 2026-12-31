// 周期性三维噪声：Perlin（梯度噪声）+ Worley（细胞噪声）
// 周期化保证体纹理可以无缝平铺，避免天穹上出现网格状接缝

float hash13p(vec3 p, float period) {
  p = mod(p, vec3(period));
  p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

vec3 hash33p(vec3 p, float period) {
  p = mod(p, vec3(period));
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}

// 周期值噪声
float vnoise3p(vec3 x, float period) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash13p(i + vec3(0.0, 0.0, 0.0), period);
  float n100 = hash13p(i + vec3(1.0, 0.0, 0.0), period);
  float n010 = hash13p(i + vec3(0.0, 1.0, 0.0), period);
  float n110 = hash13p(i + vec3(1.0, 1.0, 0.0), period);
  float n001 = hash13p(i + vec3(0.0, 0.0, 1.0), period);
  float n101 = hash13p(i + vec3(1.0, 0.0, 1.0), period);
  float n011 = hash13p(i + vec3(0.0, 1.0, 1.0), period);
  float n111 = hash13p(i + vec3(1.0, 1.0, 1.0), period);
  return mix(
    mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
    mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
    f.z);
}

// 周期梯度噪声（Perlin）
float perlin3p(vec3 x, float period) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n = 0.0;
  for (int dz = 0; dz <= 1; dz++) {
    for (int dy = 0; dy <= 1; dy++) {
      for (int dx = 0; dx <= 1; dx++) {
        vec3 o = vec3(float(dx), float(dy), float(dz));
        vec3 g = normalize(hash33p(i + o, period) * 2.0 - 1.0);
        float d = dot(g, f - o);
        vec3 w = mix(1.0 - u, u, o);
        n += d * w.x * w.y * w.z;
      }
    }
  }
  return n * 0.5 + 0.5;
}

float perlinFbm3p(vec3 p, float period, int octaves) {
  float amplitude = 0.5;
  float sum = 0.0;
  float norm = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= octaves) break;
    sum += amplitude * perlin3p(p, period);
    norm += amplitude;
    p *= 2.0;
    period *= 2.0;
    amplitude *= 0.5;
  }
  return sum / norm;
}

// 周期 Worley 噪声：返回到最近特征点的距离（已归一到 0~1）
float worley3p(vec3 p, float period) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  float minDist = 8.0;
  for (int dz = -1; dz <= 1; dz++) {
    for (int dy = -1; dy <= 1; dy++) {
      for (int dx = -1; dx <= 1; dx++) {
        vec3 o = vec3(float(dx), float(dy), float(dz));
        vec3 cell = i + o;
        vec3 point = o + hash33p(cell, period);
        vec3 diff = point - f;
        minDist = min(minDist, dot(diff, diff));
      }
    }
  }
  return clamp(sqrt(minDist), 0.0, 1.0);
}
