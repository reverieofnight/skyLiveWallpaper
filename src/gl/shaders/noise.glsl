// 通用噪声：哈希值噪声 + FBM（云、星表、银河共用）

float hash13(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float noise3(vec3 x) {
  vec3 p = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash13(p + vec3(0.0, 0.0, 0.0));
  float n100 = hash13(p + vec3(1.0, 0.0, 0.0));
  float n010 = hash13(p + vec3(0.0, 1.0, 0.0));
  float n110 = hash13(p + vec3(1.0, 1.0, 0.0));
  float n001 = hash13(p + vec3(0.0, 0.0, 1.0));
  float n101 = hash13(p + vec3(1.0, 0.0, 1.0));
  float n011 = hash13(p + vec3(0.0, 1.0, 1.0));
  float n111 = hash13(p + vec3(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
    mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
    f.z);
}

// 二维值噪声与 FBM（天气图 / 云量分布）
float noise2(vec2 x) {
  vec2 p = floor(x);
  vec2 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash12(p);
  float b = hash12(p + vec2(1.0, 0.0));
  float c = hash12(p + vec2(0.0, 1.0));
  float d = hash12(p + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm2(vec2 p, int octaves) {
  float amplitude = 0.5;
  float sum = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= octaves) break;
    sum += amplitude * noise2(p);
    p = p * 2.07 + vec2(13.7, 7.3);
    amplitude *= 0.5;
  }
  return sum;
}

float fbm3(vec3 p, int octaves) {
  float amplitude = 0.5;
  float sum = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= octaves) break;
    sum += amplitude * noise3(p);
    p *= 2.03;
    amplitude *= 0.5;
  }
  return sum;
}
