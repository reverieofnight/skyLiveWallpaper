// 三维噪声体：启动时用 GPU 逐层烘焙 Perlin-Worley 体积纹理
// 采用周期性噪声，体纹理可以无缝平铺，天穹不会出现网格接缝
import { createProgram } from './core.js';
import commonSource from './shaders/common.glsl?raw';
import noise3dSource from './shaders/noise3d.glsl?raw';
import bakeFragment from './shaders/noise3d.frag.glsl?raw';
import vertexSource from './shaders/fullscreen.vert.glsl?raw';

export function createNoiseVolume(gl, vao, size = 128, frequency = 4) {
  const program = createProgram(
    gl,
    vertexSource,
    commonSource + '\n' + noise3dSource + '\n' + bakeFragment,
    'noise3d'
  );
  const u = program.uniforms;

  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_3D, texture);
  gl.texStorage3D(gl.TEXTURE_3D, 1, gl.RGBA8, size, size, size);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.REPEAT);

  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.viewport(0, 0, size, size);
  gl.useProgram(program.program);
  gl.bindVertexArray(vao);
  gl.uniform1f(u.get('u_size'), size);
  gl.uniform1f(u.get('u_frequency'), frequency);
  for (let z = 0; z < size; z++) {
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture, 0, z);
    gl.uniform1f(u.get('u_layer'), z);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  gl.bindVertexArray(null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fbo);

  return { texture: texture, size: size };
}
