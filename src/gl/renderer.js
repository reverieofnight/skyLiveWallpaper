// 渲染器：编排各个 pass
// 顺序：大气天空（半分辨率 HDR）→ 云（1/4 分辨率）→ 天体（星空 / 月亮）→ 地形水面 → 合成
import {
  createContext,
  createFullscreenTriangle,
  createProgram,
  createTexture,
  createFramebuffer,
  bindTexture,
} from './core.js';
import commonSource from './shaders/common.glsl?raw';
import compositeFragment from './shaders/composite.frag.glsl?raw';
import vertexSource from './shaders/fullscreen.vert.glsl?raw';
import { createSkyPass } from './sky.js';
import { createCelestialPass } from './celestial.js';
import { createStarsPass } from './stars.js';
import { createCloudsPass } from './clouds.js';
import { createNoiseVolume } from './noiseVolume.js';
import { createTerrainPass } from './terrain.js';

const SKY_SCALE = 0.5;   // 天空是低频信号，半分辨率足够
const CLOUD_SCALE = 0.25;

export function createRenderer(canvas) {
  const gl = createContext(canvas);
  if (!gl) return null;
  const vao = createFullscreenTriangle(gl);
  const skyPass = createSkyPass(gl, vao);
  const celestialPass = createCelestialPass(gl, vao);
  const starsPass = createStarsPass(gl);
  // 三维噪声体：启动时一次性烘焙，之后每帧只做纹理采样
  const noiseVolume = createNoiseVolume(gl, vao, 128, 4);
  const cloudsPass = createCloudsPass(gl, vao, noiseVolume);
  const terrainPass = createTerrainPass(gl, vao);
  const compositePass = {
    program: createProgram(gl, vertexSource, compositeFragment, 'composite'),
  };

  let width = 1;
  let height = 1;
  let skyTarget = null;
  let celestialTarget = null;
  let cloudTarget = null;
  let terrainTarget = null;

  function createTarget(w, h) {
    const tex = createTexture(gl, {
      width: w, height: h,
      internalFormat: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT,
    });
    return { texture: tex, fbo: createFramebuffer(gl, tex), width: w, height: h };
  }

  function resize(w, h) {
    width = Math.max(1, w);
    height = Math.max(1, h);
    if (skyTarget) {
      gl.deleteFramebuffer(skyTarget.fbo);
      gl.deleteTexture(skyTarget.texture);
    }
    if (celestialTarget) {
      gl.deleteFramebuffer(celestialTarget.fbo);
      gl.deleteTexture(celestialTarget.texture);
    }
    if (cloudTarget) {
      gl.deleteFramebuffer(cloudTarget.fbo);
      gl.deleteTexture(cloudTarget.texture);
    }
    if (terrainTarget) {
      gl.deleteFramebuffer(terrainTarget.fbo);
      gl.deleteTexture(terrainTarget.texture);
    }
    skyTarget = createTarget(Math.ceil(width * SKY_SCALE), Math.ceil(height * SKY_SCALE));
    celestialTarget = createTarget(width, height);
    cloudTarget = createTarget(Math.ceil(width * CLOUD_SCALE), Math.ceil(height * CLOUD_SCALE));
    terrainTarget = createTarget(width, height);
  }

  function render(state) {
    // 1) 大气天空
    skyPass.render(skyTarget, state);

    // 2) 天体层：太阳盘、月亮盘、银河
    celestialPass.render(celestialTarget, state);

    // 2b) 恒星点：加法混合叠加
    starsPass.render(celestialTarget, state);

    // 3) 体积云：1/4 分辨率光线步进
    cloudsPass.render(cloudTarget, state, { sky: skyTarget.texture });

    // 4) 地形与水面：全分辨率，叠加在最上层
    terrainPass.render(terrainTarget, state, {
      sky: skyTarget.texture,
      celestial: celestialTarget.texture,
      clouds: cloudTarget.texture,
    });

    // 3) 合成到屏幕（后续云 / 地形会插在两者之间）
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.useProgram(compositePass.program.program);
    gl.bindVertexArray(vao);
    const u = compositePass.program.uniforms;
    bindTexture(gl, 0, gl.TEXTURE_2D, skyTarget.texture);
    gl.uniform1i(u.get('u_scene'), 0);
    bindTexture(gl, 1, gl.TEXTURE_2D, celestialTarget.texture);
    gl.uniform1i(u.get('u_celestial'), 1);
    bindTexture(gl, 2, gl.TEXTURE_2D, cloudTarget.texture);
    gl.uniform1i(u.get('u_clouds'), 2);
    bindTexture(gl, 3, gl.TEXTURE_2D, terrainTarget.texture);
    gl.uniform1i(u.get('u_terrain'), 3);
    gl.uniform2f(u.get('u_sceneTexel'), 1 / skyTarget.width, 1 / skyTarget.height);
    gl.uniform2f(u.get('u_cloudTexel'), 1 / cloudTarget.width, 1 / cloudTarget.height);
    gl.uniform1f(u.get('u_exposure'), state.exposure);
    gl.uniform1f(u.get('u_gamma'), state.gamma);
    gl.uniform1f(u.get('u_saturation'), state.saturation);
    gl.uniform1f(u.get('u_highlightWhite'), state.highlightWhite);
    gl.uniform1i(u.get('u_debugChannel'), state.debugChannel || 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  // 调试用：读取屏幕上的实际像素（原点在下左），用于标定曝光与配色
  function samplePixels(points) {
    const buffer = new Uint8Array(4);
    const result = [];
    for (const point of points) {
      gl.readPixels(point[0], point[1], 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, buffer);
      result.push([buffer[0], buffer[1], buffer[2], buffer[3]]);
    }
    return result;
  }

  // 调试用：读取 HDR 目标的线性辐亮度，用于标定自动曝光曲线
  function sampleHDR(target, points) {
    const buffer = new Float32Array(4);
    const result = [];
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    for (const point of points) {
      gl.readPixels(point[0], point[1], 1, 1, gl.RGBA, gl.FLOAT, buffer);
      result.push([buffer[0], buffer[1], buffer[2], buffer[3]]);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return result;
  }

  return {
    gl: gl,
    resize: resize,
    render: render,
    samplePixels: samplePixels,
    sampleHDR: sampleHDR,
    // 供外部标定曝光：暴露各中间目标的引用
    targets: () => ({ sky: skyTarget, celestial: celestialTarget, cloud: cloudTarget, terrain: terrainTarget }),
  };
}
