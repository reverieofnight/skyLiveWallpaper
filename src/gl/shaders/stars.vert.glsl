// 星表顶点着色器：赤道坐标 → 地平 → 屏幕点
// 每颗星用一个点精灵绘制，亮度由星等决定

in vec2 a_star;    // 赤经(度), 赤纬(度)
in vec2 a_extra;   // 星等, B-V 色指数

uniform float u_angularScale;
uniform float u_horizonV;
uniform float u_yaw;
uniform float u_aspect;
uniform float u_latitude;
uniform float u_siderealTime;   // 地方恒星时(度)
uniform float u_pixelRatio;
uniform float u_starGain;
uniform float u_time;

out vec3 v_color;

// B-V 色指数 → 近似色温的颜色
vec3 bvColor(float bv) {
  vec3 hot  = vec3(0.66, 0.78, 1.00);   // O/B 型：蓝白
  vec3 mid  = vec3(1.00, 0.98, 0.95);   // A/F 型：白
  vec3 warm = vec3(1.00, 0.87, 0.68);   // G/K 型：黄橙
  vec3 cold = vec3(1.00, 0.72, 0.52);   // M 型：橙红
  vec3 c = mix(hot, mid, smoothstep(-0.32, 0.12, bv));
  c = mix(c, warm, smoothstep(0.25, 0.80, bv));
  c = mix(c, cold, smoothstep(0.95, 1.70, bv));
  return c;
}

void main() {
  float ra = radians(a_star.x);
  float dec = radians(a_star.y);
  float lat = radians(u_latitude);
  float lst = radians(u_siderealTime);
  float ha = lst - ra;

  // 赤道坐标 → 地平坐标
  float sinAlt = sin(lat) * sin(dec) + cos(lat) * cos(dec) * cos(ha);
  float alt = asin(clamp(sinAlt, -1.0, 1.0));
  float az = atan(-sin(ha) * cos(dec),
                   sin(dec) * cos(lat) - cos(dec) * sin(lat) * cos(ha));

  float ca = cos(alt);
  vec3 dir = vec3(sin(az) * ca, sin(alt), cos(az) * ca);
  vec2 uv = directionToUv(dir, u_angularScale, u_horizonV, u_yaw, u_aspect);
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);

  float mag = a_extra.x;
  float bv = a_extra.y;

  // 亮度：星等每差 5 等，亮度差 100 倍
  float flux = pow(10.0, -0.4 * (mag - 1.0));

  // 大气消光：越靠近地平线越暗（Kasten-Young 大气质量模型）
  float altDeg = degrees(alt);
  // 阈值必须用度：alt 是弧度，-1.0 弧度等于 -57°，那一段 altDeg+6.08 是负数，
  // pow(负底数, 负指数) 在 GLSL 里未定义（多数实现返回 NaN），
  // 一旦地平线裁剪放宽就是一整片 NaN 星点
  float airmass = altDeg > -1.0
    ? 1.0 / (max(sin(alt), 0.0) + 0.50572 * pow(altDeg + 6.07995, -1.6364))
    : 40.0;
  float extinction = exp(-0.0921 * airmass);

  // 闪烁：低空的星星抖动更明显
  float phase = a_star.x * 37.0 + a_star.y * 17.0;
  // 闪烁频率取 2π/100 的整数倍：u_time 以 100 秒为周期回绕，
  // 闪烁必须同周期，否则回绕那一瞬整片星空同时闪一下
  float twinkle = 1.0 + 0.12 * sin(u_time * 0.0628319 * 33.0 + phase) * smoothstep(0.55, 0.03, sin(alt));

  v_color = bvColor(bv) * flux * extinction * twinkle * u_starGain;

  // 越亮的星星画得稍大一点
  gl_PointSize = (1.3 + 2.0 * clamp(flux * 0.30, 0.0, 1.8)) * u_pixelRatio;

  // 地平线以下不绘制
  if (alt < -0.004) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
  }
}
