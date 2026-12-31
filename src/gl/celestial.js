// 天体层 pass：太阳盘、月亮盘、银河带（全分辨率，叠加到天空之上）
import commonSource from './shaders/common.glsl?raw';
import noiseSource from './shaders/noise.glsl?raw';
import celestialFragment from './shaders/celestial.frag.glsl?raw';
import vertexSource from './shaders/fullscreen.vert.glsl?raw';
import { createProgram } from './core.js';

export function createCelestialPass(gl, vao) {
  const program = createProgram(gl, vertexSource, commonSource + '\n' + noiseSource + '\n' + celestialFragment, 'celestial');
  const u = program.uniforms;
  return {
    program: program,
    render(target, state) {
      const width = target ? target.width : gl.drawingBufferWidth;
      const height = target ? target.height : gl.drawingBufferHeight;
      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(program.program);
      gl.bindVertexArray(vao);
      gl.uniform1f(u.get('u_angularScale'), state.angularScale);
      gl.uniform1f(u.get('u_horizonV'), state.horizonV);
      gl.uniform1f(u.get('u_yaw'), state.yaw);
      gl.uniform1f(u.get('u_aspect'), state.aspect);
      gl.uniform3f(u.get('u_sunDir'), state.sunDir[0], state.sunDir[1], state.sunDir[2]);
      gl.uniform3f(u.get('u_moonDir'), state.moonDir[0], state.moonDir[1], state.moonDir[2]);
      gl.uniform3f(u.get('u_moonSolarIrradiance'), state.moonSolarIrradiance[0], state.moonSolarIrradiance[1], state.moonSolarIrradiance[2]);
      gl.uniform3f(u.get('u_sunTransmittance'), state.sunTransmittance[0], state.sunTransmittance[1], state.sunTransmittance[2]);
      gl.uniform1f(u.get('u_sunRadius'), state.sunRadius);
      gl.uniform1f(u.get('u_moonRadius'), state.moonRadius);
      // 银河在赤道系里算：需要观测地纬度与地方恒星时（着色器里用弧度）
      gl.uniform1f(u.get('u_latitude'), state.latitude * Math.PI / 180);
      gl.uniform1f(u.get('u_siderealTime'), state.siderealTime * Math.PI / 180);
      gl.uniform1f(u.get('u_exposure'), state.exposure);
      gl.uniform1f(u.get('u_sunTarget'), state.sunTarget);
      gl.uniform1f(u.get('u_moonTarget'), state.moonTarget);
      gl.uniform1f(u.get('u_moonEarthLevel'), state.moonEarthLevel);
      gl.uniform3f(u.get('u_moonFullRadiance'), state.moonFullRadiance[0], state.moonFullRadiance[1], state.moonFullRadiance[2]);
      gl.uniform1f(u.get('u_sunGlowLevel'), state.sunGlowLevel);
      gl.uniform1i(u.get('u_debugChannel'), state.debugChannel || 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
    },
  };
}
