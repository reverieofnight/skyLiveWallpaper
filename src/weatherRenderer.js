// 独立晴天效果 WebGL 渲染器：
// 复用主项目复杂晴天特效的最终着色器与图层：
//   · skyBackdrop.js：Preetham 物理天空 + 烘焙噪声云层 + HDR 太阳圆盘 + ACES 曝光（天空背景开启时使用）
//   · sunny.js：关闭天空背景 / 壁纸叠加模式下的独立太阳本体与 PSF 光晕
//   · night.js：真实月相月亮与 519 颗真实亮星（可与白天太阳同帧叠加，日月同天）
import { SUNNY_GLOW_FRAG_SRC } from './weather/sunny.js';
import { createSkyBackdropLayer } from './weather/skyBackdrop.js';
import { createNightLayer } from './weather/night.js';

const FULLSCREEN_VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

function compileShader(gl, type, src) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    console.error('着色器编译失败：' + log);
    return null;
  }
  return shader;
}

function createProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  if (!vs) return null;
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!fs) {
    gl.deleteShader(vs);
    return null;
  }
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.error('着色器链接失败：' + gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }
  return {
    program,
    loc(name) {
      return gl.getUniformLocation(program, name);
    },
  };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function createWeatherRenderer({ canvas, onContextRestored }) {
  if (!canvas) return null;
  const contextAttrs = {
    alpha: true,
    antialias: false,
    premultipliedAlpha: true,
    depth: false,
    stencil: false,
    powerPreference: 'low-power',
  };
  const gl = canvas.getContext('webgl', contextAttrs) || canvas.getContext('experimental-webgl', contextAttrs);
  if (!gl) return null;

  const sunnyGlowProgram = createProgram(gl, FULLSCREEN_VERT_SRC, SUNNY_GLOW_FRAG_SRC);
  if (!sunnyGlowProgram) return null;
  const sunnyGlowCorner = gl.getAttribLocation(sunnyGlowProgram.program, 'a_pos');
  if (sunnyGlowCorner < 0) {
    gl.deleteProgram(sunnyGlowProgram.program);
    return null;
  }
  const sunnyUniforms = {};
  ['u_res', 'u_time', 'u_active', 'u_brightness', 'u_sun', 'u_sunAlt', 'u_tint', 'u_season'].forEach((name) => {
    sunnyUniforms[name] = sunnyGlowProgram.loc(name);
  });

  const quadBuffer = gl.createBuffer();
  if (!quadBuffer) {
    gl.deleteProgram(sunnyGlowProgram.program);
    return null;
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);

  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.CULL_FACE);
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);

  // 长时间运行遇到显卡驱动重置 / TDR 导致上下文丢失时，允许恢复并由外层重建渲染器
  let contextLost = false;
  let skipGlCleanup = false;
  const handleContextLost = (event) => {
    event.preventDefault();
    contextLost = true;
  };
  const handleContextRestored = () => {
    contextLost = false;
    skipGlCleanup = true;
    if (onContextRestored) {
      onContextRestored();
    }
  };
  canvas.addEventListener('webglcontextlost', handleContextLost, false);
  canvas.addEventListener('webglcontextrestored', handleContextRestored, false);

  let enabledAttribs = [];
  function bindAttribs(attrs) {
    enabledAttribs.forEach((loc) => gl.disableVertexAttribArray(loc));
    enabledAttribs = [];
    for (const attr of attrs) {
      gl.bindBuffer(gl.ARRAY_BUFFER, attr.buffer);
      gl.enableVertexAttribArray(attr.location);
      gl.vertexAttribPointer(attr.location, attr.size, gl.FLOAT, false, attr.stride || 0, attr.offset || 0);
      enabledAttribs.push(attr.location);
    }
  }

  function bindFullscreen() {
    bindAttribs([{ location: sunnyGlowCorner, buffer: quadBuffer, size: 2 }]);
  }

  let nightLayer = null;
  try {
    nightLayer = createNightLayer(gl, bindAttribs);
  } catch (e) {
    console.warn('夜间月亮星空层初始化失败', e);
  }
  let skyLayer = null;
  try {
    skyLayer = createSkyBackdropLayer(gl, bindAttribs);
  } catch (e) {
    console.warn('天空背景层初始化失败', e);
  }

  let season = 0; // 0 春，1 夏，2 秋，3 冬
  let brightness = 1; // 已包含场景日光系数（夜间为 0）
  let ambientTime = 0; // 与主项目一致，每 3600 秒回绕
  let sunU = 0.5;
  let sunV = 0.8;
  let sunAltDeg = 45;
  let sunTintR = 1;
  let sunTintG = 1;
  let sunTintB = 1;

  let skyBackdropEnabled = false;
  let skyBackdropSunAlt = -90;
  let skyBackdropSunAzOff = 0;

  // 晴天光效淡入淡出（与主项目相同的 800ms 平滑过渡）
  const SUNNY_BLEND_MS = 800;
  let sunnyFrom = 0;
  let sunnyTo = 0;
  let sunnyProgress = 1;
  let sunnyValue = 0;

  function setSunnyActive(target, immediate = false) {
    const next = clamp(Number(target) || 0, 0, 1);
    if (immediate) {
      sunnyFrom = next;
      sunnyTo = next;
      sunnyProgress = 1;
      sunnyValue = next;
      return;
    }
    if (next === sunnyTo) return;
    sunnyFrom = sunnyValue;
    sunnyTo = next;
    sunnyProgress = sunnyFrom === next ? 1 : 0;
  }

  function advanceSunny(dt) {
    if (sunnyProgress >= 1) {
      sunnyValue = sunnyTo;
      return;
    }
    sunnyProgress = Math.min(1, sunnyProgress + (dt * 1000) / SUNNY_BLEND_MS);
    const p = sunnyProgress * sunnyProgress * (3 - 2 * sunnyProgress);
    sunnyValue = sunnyFrom + (sunnyTo - sunnyFrom) * p;
  }

  function setSeason(value) {
    const n = Number(value);
    if (Number.isFinite(n)) {
      season = clamp(Math.round(n), 0, 3);
    }
  }

  // 亮度百分比（内部已乘场景日光系数）：与主项目 effect.js/effectWebgl 的换算一致
  function setBrightness(percent) {
    const n = Number(percent);
    if (Number.isFinite(n)) {
      brightness = clamp(n / 100, 0, 2);
    }
  }

  function setSunAnchor(x, y, altDeg) {
    const nx = Number(x);
    const ny = Number(y);
    if (Number.isFinite(nx) && Number.isFinite(ny)) {
      sunU = nx;
      sunV = ny;
    }
    const na = Number(altDeg);
    if (altDeg !== undefined && altDeg !== null && Number.isFinite(na)) {
      sunAltDeg = clamp(na, -90, 90);
    }
  }

  function setSunTint(tint) {
    let r = 1;
    let g = 1;
    let b = 1;
    if (tint && typeof tint.length === 'number' && tint.length >= 3) {
      const nr = Number(tint[0]);
      const ng = Number(tint[1]);
      const nb = Number(tint[2]);
      if (Number.isFinite(nr) && Number.isFinite(ng) && Number.isFinite(nb)) {
        r = clamp(nr, 0, 2);
        g = clamp(ng, 0, 2);
        b = clamp(nb, 0, 2);
      }
    }
    sunTintR = r;
    sunTintG = g;
    sunTintB = b;
  }

  function setSkyBackdrop(params) {
    if (!params || typeof params !== 'object' || params.enabled !== true) {
      skyBackdropEnabled = false;
      return;
    }
    skyBackdropEnabled = true;
    const alt = Number(params.sunAlt);
    const azOff = Number(params.sunAzOff);
    if (Number.isFinite(alt)) skyBackdropSunAlt = alt;
    if (Number.isFinite(azOff)) skyBackdropSunAzOff = azOff;
  }

  function drawSkyBackdrop(width, height) {
    if (!skyBackdropEnabled || !skyLayer) return;
    skyLayer.setSize(width, height);
    skyLayer.render({
      sunAlt: skyBackdropSunAlt,
      sunAzOff: skyBackdropSunAzOff,
      season,
      time: ambientTime,
      sunVis: sunnyValue,
      bright: brightness,
    });
  }

  function drawSunnyGlow(width, height) {
    gl.useProgram(sunnyGlowProgram.program);
    if (sunnyUniforms.u_res) gl.uniform2f(sunnyUniforms.u_res, width, height);
    if (sunnyUniforms.u_active) gl.uniform1f(sunnyUniforms.u_active, sunnyValue);
    if (sunnyUniforms.u_brightness) gl.uniform1f(sunnyUniforms.u_brightness, brightness);
    if (sunnyUniforms.u_time) gl.uniform1f(sunnyUniforms.u_time, ambientTime);
    if (sunnyUniforms.u_sun) gl.uniform2f(sunnyUniforms.u_sun, sunU, sunV);
    if (sunnyUniforms.u_sunAlt) gl.uniform1f(sunnyUniforms.u_sunAlt, sunAltDeg);
    if (sunnyUniforms.u_tint) gl.uniform3f(sunnyUniforms.u_tint, sunTintR, sunTintG, sunTintB);
    if (sunnyUniforms.u_season) gl.uniform1f(sunnyUniforms.u_season, season);
    bindFullscreen();
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  function resize(width, height) {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    if (contextLost) return;
    gl.viewport(0, 0, w, h);
    if (nightLayer) nightLayer.setSize(w, h, 1);
    if (skyLayer) skyLayer.setSize(w, h);
  }

  // 每帧绘制：天空背景（开启时）→ 独立太阳光晕（关闭天空背景时）→ 月亮与真实星空叠加层
  function render(dt = 0, nightParams = null) {
    if (contextLost) return;
    const step = Math.max(0, Number(dt) || 0);
    advanceSunny(step);
    ambientTime += step;
    if (ambientTime > 3600) {
      ambientTime -= 3600;
    }
    const width = canvas.width;
    const height = canvas.height;
    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    // 天空背景开启时由物理天空统一绘制太阳与云层，跳过独立太阳光效，避免出现两个太阳
    if (skyBackdropEnabled) {
      drawSkyBackdrop(width, height);
    } else if (sunnyValue > 0.001) {
      drawSunnyGlow(width, height);
    }
    if (nightParams && nightLayer) {
      nightLayer.setSize(width, height, 1);
      nightLayer.render(nightParams);
    }
  }

  function clear() {
    if (contextLost) return;
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  let destroyed = false;
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (nightLayer) {
      nightLayer.destroy(skipGlCleanup || gl.isContextLost());
      nightLayer = null;
    }
    if (skyLayer) {
      skyLayer.destroy(skipGlCleanup || gl.isContextLost());
      skyLayer = null;
    }
    canvas.removeEventListener('webglcontextlost', handleContextLost, false);
    canvas.removeEventListener('webglcontextrestored', handleContextRestored, false);
    if (!skipGlCleanup && !gl.isContextLost()) {
      enabledAttribs.forEach((loc) => gl.disableVertexAttribArray(loc));
      gl.deleteBuffer(quadBuffer);
      if (sunnyGlowProgram && sunnyGlowProgram.program) gl.deleteProgram(sunnyGlowProgram.program);
    }
    enabledAttribs = [];
  }

  return {
    resize,
    setSeason,
    setBrightness,
    setSunnyActive,
    setSunAnchor,
    setSunTint,
    setSkyBackdrop,
    render,
    clear,
    destroy,
  };
}
