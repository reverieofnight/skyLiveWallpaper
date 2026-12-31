// 体积云 pass：沿视线积分云层密度场（1/4 分辨率渲染）
import { createProgram, bindTexture } from './core.js';
import commonSource from './shaders/common.glsl?raw';
import noiseSource from './shaders/noise.glsl?raw';
import cloudFragment from './shaders/clouds.frag.glsl?raw';
import vertexSource from './shaders/fullscreen.vert.glsl?raw';

export function createCloudsPass(gl, vao, noiseVolume) {
  const program = createProgram(
    gl,
    vertexSource,
    commonSource + '\n' + noiseSource + '\n' + cloudFragment,
    'clouds'
  );
  const u = program.uniforms;

  return {
    program: program,
    render(target, state, textures) {
      const width = target ? target.width : gl.drawingBufferWidth;
      const height = target ? target.height : gl.drawingBufferHeight;
      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(program.program);
      gl.bindVertexArray(vao);
      bindTexture3D(gl, 0, noiseVolume.texture);
      gl.uniform1i(u.get('u_noiseVolume'), 0);
      gl.uniform1f(u.get('u_angularScale'), state.angularScale);
      gl.uniform1f(u.get('u_horizonV'), state.horizonV);
      gl.uniform1f(u.get('u_yaw'), state.yaw);
      gl.uniform1f(u.get('u_aspect'), state.aspect);
      gl.uniform3f(u.get('u_sunDir'), state.sunDir[0], state.sunDir[1], state.sunDir[2]);
      gl.uniform3f(u.get('u_moonDir'), state.moonDir[0], state.moonDir[1], state.moonDir[2]);
      gl.uniform3f(u.get('u_sunIrradiance'), state.sunIrradiance[0], state.sunIrradiance[1], state.sunIrradiance[2]);
      gl.uniform3f(u.get('u_moonIrradiance'), state.moonIrradiance[0], state.moonIrradiance[1], state.moonIrradiance[2]);
      gl.uniform3f(u.get('u_sunTransmittance'), state.sunTransmittance[0], state.sunTransmittance[1], state.sunTransmittance[2]);
      gl.uniform3f(u.get('u_moonTransmittance'), state.moonTransmittance[0], state.moonTransmittance[1], state.moonTransmittance[2]);
      gl.uniform3f(u.get('u_ambient'), state.ambient[0], state.ambient[1], state.ambient[2]);
      bindTexture(gl, 3, gl.TEXTURE_2D, textures.sky);
      gl.uniform1i(u.get('u_sky'), 3);
      gl.uniform1f(u.get('u_camHeight'), state.camHeight);
      gl.uniform1f(u.get('u_cloudBase'), state.cloudBase);
      gl.uniform1f(u.get('u_cloudTop'), state.cloudTop);
      gl.uniform1f(u.get('u_coverage'), state.cloudCoverage);
      gl.uniform1f(u.get('u_densityScale'), state.cloudDensityScale);
      gl.uniform2f(u.get('u_wind'), state.wind[0], state.wind[1]);
      gl.uniform1f(u.get('u_time'), state.time);
      gl.uniform1i(u.get('u_debugChannel'), state.cloudDebugChannel || 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
    },
  };
}

function bindTexture3D(gl, unit, texture) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_3D, texture);
}
