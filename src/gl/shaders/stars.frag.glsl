// 星表片元着色器：点精灵做成柔和的圆形光斑
in vec3 v_color;
out vec4 outColor;

void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  float shape = exp(-r2 * 3.2);
  outColor = vec4(v_color * shape, 1.0);
}
