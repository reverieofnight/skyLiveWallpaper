#version 300 es
precision highp float;

// 合成 + 色调映射：把 HDR 天空（含云、���、月、地形）转到屏幕
in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_scene;
uniform sampler2D u_celestial;
uniform sampler2D u_clouds;
uniform sampler2D u_terrain;
uniform vec2 u_sceneTexel;
uniform vec2 u_cloudTexel;
uniform float u_exposure;
uniform float u_gamma;
uniform float u_saturation;
uniform float u_highlightWhite;
// 调试通道：非 0 时只显示天体层，天空与云不参与
uniform int u_debugChannel;

// ACES filmic（Narkowicz 拟合）
vec3 acesTonemap(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

// 保色相的色调映射：对亮度做 ACES，再按比例还原色相
// 逐通道做 ACES 会把日落时的高亮暖色洗成纯白（ACES 著名的蓝橙偏移），
// 而天空壁纸最怕的就是夕阳被洗掉颜色
vec3 tonemapPreserveHue(vec3 x) {
  float peak = max(max(x.r, x.g), x.b);
  if (peak < 1e-6) return vec3(0.0);
  vec3 ratio = x / peak;
  float t = acesTonemap(vec3(peak)).r;
  return clamp(ratio * t, 0.0, 1.0);
}

// 云缓冲是 1/4 分辨率，直接放大后云缘会出现 4 像素的台阶。
// 用 3×3 帐篷滤波抹平台阶：云的轮廓本来就是软的，糊一点看不出来，
// 但硬台阶会让地平线附近的云带碎成一块块方砖。
vec4 sampleClouds(vec2 uv) {
  vec2 o1 = u_cloudTexel * vec2(1.0, 0.0);
  vec2 o2 = u_cloudTexel * vec2(0.0, 1.0);
  vec4 c = texture(u_clouds, uv) * 4.0;
  c += (texture(u_clouds, uv + o1) + texture(u_clouds, uv - o1)
      + texture(u_clouds, uv + o2) + texture(u_clouds, uv - o2)) * 2.0;
  c += texture(u_clouds, uv + o1 + o2) + texture(u_clouds, uv + o1 - o2)
     + texture(u_clouds, uv - o1 + o2) + texture(u_clouds, uv - o1 - o2);
  return c * 0.0625;
}

void main() {
  // 云的透过率同时遮挡天空与天体（日月会被云挡住），云的辐亮度直接叠加
  vec4 cloud = sampleClouds(v_uv);
  vec4 terrain = texture(u_terrain, v_uv);
  // 天空与天体先被云层遮挡，再被地形遮挡：地形在最前
  // 调试通道下只看天体层：否则日月盘会淹没在明亮的天空里，看不清相位
  vec3 base;
  if (u_debugChannel != 0) {
    base = texture(u_celestial, v_uv).rgb;
  } else {
    base = (texture(u_scene, v_uv).rgb + texture(u_celestial, v_uv).rgb) * cloud.a
      + cloud.rgb;
  }
  vec3 hdr = terrain.rgb + (1.0 - terrain.a) * base;
  hdr *= u_exposure;
  // 高光软压缩：日月盘比夜空亮好几个数量级，直接进 ACES 会整片糊成纯白，
  // 先做一次带白点的压缩，保留月盘终结线与日盘的临边层次
  hdr = hdr / (1.0 + hdr / u_highlightWhite);
  // 逐通道 ACES 与保色相曲线各取一半：既压住高光，又不把夕阳洗成白色
  vec3 color = mix(acesTonemap(hdr), tonemapPreserveHue(hdr), 0.45);
  // 提饱和：ACES 的趾部会把天空压成灰蓝，壁纸需要更饱和的色。
  // 但已经极度饱和的颜色（落日霞光的红橙，通道色比可达 25:1）不能再提：
  // 提饱和是把各通道推离亮度，最暗的通道会被推到负数后截断成 0，
  // 整条地平线就成了一片死红。所以饱和度越高，提饱和的幅度越小。
  float peak = max(max(color.r, color.g), color.b);
  float chroma = peak - min(min(color.r, color.g), color.b);
  float boost = mix(u_saturation, 1.0, smoothstep(0.35, 0.75, chroma));
  float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
  color = clamp(luma + (color - luma) * boost, 0.0, 1.0);
  color = pow(color, vec3(u_gamma));
  // 抖动：8bit 输出下天空渐变会出现条带
  float dither = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) / 255.0;
  outColor = vec4(color + dither, 1.0);
}
