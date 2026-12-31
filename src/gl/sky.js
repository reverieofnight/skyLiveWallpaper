// 大气天空 pass：把散射积分结果写进 HDR 目标
import commonSource from './shaders/common.glsl?raw';
import skyFragment from './shaders/sky.frag.glsl?raw';
import vertexSource from './shaders/fullscreen.vert.glsl?raw';
import { createProgram } from './core.js';

export function createSkyPass(gl, vao) {
  const program = createProgram(gl, vertexSource, commonSource + '\n' + skyFragment, 'sky');
  const u = program.uniforms;
  return {
    program: program,
    render(target, state) {
      const width = target ? target.width : gl.drawingBufferWidth;
      const height = target ? target.height : gl.drawingBufferHeight;
      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
      gl.viewport(0, 0, width, height);
      gl.useProgram(program.program);
      gl.bindVertexArray(vao);
      gl.uniform2f(u.get('u_res'), width, height);
      gl.uniform1f(u.get('u_angularScale'), state.angularScale);
      gl.uniform1f(u.get('u_horizonV'), state.horizonV);
      gl.uniform1f(u.get('u_yaw'), state.yaw);
      gl.uniform1f(u.get('u_aspect'), state.aspect);
      gl.uniform3f(u.get('u_sunDir'), state.sunDir[0], state.sunDir[1], state.sunDir[2]);
      gl.uniform3f(u.get('u_moonDir'), state.moonDir[0], state.moonDir[1], state.moonDir[2]);
      gl.uniform3f(u.get('u_sunIrradiance'), state.sunIrradiance[0], state.sunIrradiance[1], state.sunIrradiance[2]);
      gl.uniform3f(u.get('u_moonIrradiance'), state.moonIrradiance[0], state.moonIrradiance[1], state.moonIrradiance[2]);
      gl.uniform1f(u.get('u_camHeight'), state.camHeight);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
    },
  };
}
