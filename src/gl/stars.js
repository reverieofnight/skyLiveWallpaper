// 星表 pass：把 HYG 星表（8920 颗 6.5 等以下恒星）画成点精灵
// 加法混合叠加到天体层目标上
import { STARS } from './data/stars.js';
import { createProgram } from './core.js';
import commonSource from './shaders/common.glsl?raw';
import vertexSource from './shaders/stars.vert.glsl?raw';
import fragmentSource from './shaders/stars.frag.glsl?raw';

export function createStarsPass(gl) {
  const program = createProgram(
    gl,
    commonSource + '\n' + vertexSource,
    commonSource + '\n' + fragmentSource,
    'stars'
  );
  const u = program.uniforms;
  const aStar = gl.getAttribLocation(program.program, 'a_star');
  const aExtra = gl.getAttribLocation(program.program, 'a_extra');

  // 顶点数据：赤经、赤纬、星等、B-V
  const count = STARS.length;
  const data = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const s = STARS[i];
    data[i * 4] = s[0];
    data[i * 4 + 1] = s[1];
    data[i * 4 + 2] = s[2];
    data[i * 4 + 3] = s[3];
  }

  const vao = gl.createVertexArray();
  const buffer = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(aStar);
  gl.vertexAttribPointer(aStar, 2, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(aExtra);
  gl.vertexAttribPointer(aExtra, 2, gl.FLOAT, false, 16, 8);
  gl.bindVertexArray(null);

  return {
    program: program,
    count: count,
    render(target, state) {
      const width = target ? target.width : gl.drawingBufferWidth;
      const height = target ? target.height : gl.drawingBufferHeight;
      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
      gl.viewport(0, 0, width, height);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(program.program);
      gl.bindVertexArray(vao);
      gl.uniform1f(u.get('u_angularScale'), state.angularScale);
      gl.uniform1f(u.get('u_horizonV'), state.horizonV);
      gl.uniform1f(u.get('u_yaw'), state.yaw);
      gl.uniform1f(u.get('u_aspect'), state.aspect);
      // 单位是度：着色器里自己调 radians()，这里再转一次会让星位按纬度 0.6° 渲染
      gl.uniform1f(u.get('u_latitude'), state.latitude);
      gl.uniform1f(u.get('u_siderealTime'), state.siderealTime);
      gl.uniform1f(u.get('u_pixelRatio'), state.pixelRatio);
      gl.uniform1f(u.get('u_starGain'), state.starGain);
      gl.uniform1f(u.get('u_time'), state.time);
      gl.drawArrays(gl.POINTS, 0, count);
      gl.bindVertexArray(null);
      gl.disable(gl.BLEND);
    },
  };
}
