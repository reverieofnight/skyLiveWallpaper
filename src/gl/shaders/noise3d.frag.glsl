// 三维噪声体烘焙：逐层渲染进 3D 纹理
// R = Perlin-Worley（云的形状），GBA = 三频 Worley（侵蚀细节）
in vec2 v_uv;
out vec4 outColor;

uniform float u_layer;
uniform float u_size;
uniform float u_frequency;

void main() {
  vec3 p = vec3(v_uv, (u_layer + 0.5) / u_size);

  float perlin = perlinFbm3p(p * u_frequency, u_frequency, 4);
  // Worley 取反：细胞中心处最"厚"
  float wLow  = 1.0 - worley3p(p * u_frequency, u_frequency);
  float wMid  = 1.0 - worley3p(p * u_frequency * 2.0, u_frequency * 2.0);
  float wHigh = 1.0 - worley3p(p * u_frequency * 4.0, u_frequency * 4.0);

  float pw = clamp(remap(perlin, wLow - 1.0, 1.0, 0.0, 1.0), 0.0, 1.0);
  outColor = vec4(pw, wLow, wMid, wHigh);
}
