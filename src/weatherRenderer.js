// 实时天空 WebGL 渲染器：
//   · skyBackdrop.js：Preetham 物理天空 + 烘焙噪声云层 + HDR 太阳圆盘 + ACES 曝光（画布底层，不透明铺满）
//   · night.js：真实月相月亮与 519 颗真实亮星（叠加在天空之上，可与白天太阳同帧出现，日月同天）
// 画布上方的 #foreground 内联 SVG 前景剪影层负责遮挡落到山体 / 湖面后的太阳、月亮与星点。
import { createSkyBackdropLayer } from './weather/skyBackdrop.js';
import { createNightLayer } from './weather/night.js';
import { RIDGE_SAMPLES } from './weather/ridgeProfile.js';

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
  // 云层时间（秒）：连续累加不回绕——回绕会让整片云在整点瞬间跳位；
  // cloudRate 为云的时间倍率（真实风漂移 + 加速预览的快进）
  let cloudTime = 0;
  let cloudRate = 1;
  // 屏幕 y 重映射：screenY = yBase + yScale * canonicalY，把天体地平线对齐前景剪影最高山脊
  let yBase = 0;
  let yScale = 1;

  // 前景山脊高度曲线纹理（256×1，R 通道存自底归一化高度）：天空地平线辉光与日月星遮挡共用
  const ridgeTex = gl.createTexture();
  const ridgeData = new Uint8Array(RIDGE_SAMPLES * 4);
  ridgeData.fill(Math.round(0.405 * 255));
  for (let i = 0; i < RIDGE_SAMPLES; i++) ridgeData[i * 4 + 3] = 255;
  if (ridgeTex) {
    gl.bindTexture(gl.TEXTURE_2D, ridgeTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, RIDGE_SAMPLES, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, ridgeData);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }

  function setRidgeProfile(profile) {
    if (!ridgeTex || !profile || profile.length !== RIDGE_SAMPLES) return;
    for (let i = 0; i < RIDGE_SAMPLES; i++) {
      const v = Math.round(Math.min(1, Math.max(0, profile[i])) * 255);
      ridgeData[i * 4] = v;
      ridgeData[i * 4 + 1] = v;
      ridgeData[i * 4 + 2] = v;
      ridgeData[i * 4 + 3] = 255;
    }
    gl.bindTexture(gl.TEXTURE_2D, ridgeTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, RIDGE_SAMPLES, 1, gl.RGBA, gl.UNSIGNED_BYTE, ridgeData);
  }

  let skyEnabled = false;
  let skySunAlt = -90;
  let skySunAzOff = 0;
  // 月亮位置与月光强度：夜间云层靠它照亮（前景山脊遮挡不影响云，只影响月亮本体）
  let skyMoonAlt = -90;
  let skyMoonAzOff = 0;
  let skyMoonLight = 0;

  // 太阳在画面中的显隐（日出淡入 / 夜间淡出，与主项目相同的 800ms 平滑过渡），同时作为天空着色器的 u_sunVis
  const SUN_BLEND_MS = 800;
  let sunFrom = 0;
  let sunTo = 0;
  let sunProgress = 1;
  let sunVisible = 0;

  function setSunVisibility(target, immediate = false) {
    const next = clamp(Number(target) || 0, 0, 1);
    if (immediate) {
      sunFrom = next;
      sunTo = next;
      sunProgress = 1;
      sunVisible = next;
      return;
    }
    if (next === sunTo) return;
    sunFrom = sunVisible;
    sunTo = next;
    sunProgress = sunFrom === next ? 1 : 0;
  }

  function advanceSunVisibility(dt) {
    if (sunProgress >= 1) {
      sunVisible = sunTo;
      return;
    }
    sunProgress = Math.min(1, sunProgress + (dt * 1000) / SUN_BLEND_MS);
    const p = sunProgress * sunProgress * (3 - 2 * sunProgress);
    sunVisible = sunFrom + (sunTo - sunFrom) * p;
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

  function setHorizonRemap(base, scale) {
    const nb = Number(base);
    const ns = Number(scale);
    if (!Number.isFinite(nb) || !Number.isFinite(ns)) return;
    yBase = clamp(nb, 0, 1);
    yScale = clamp(ns, 0, 1);
  }

  function setSky(params) {
    if (!params || typeof params !== 'object' || params.enabled !== true) {
      skyEnabled = false;
      return;
    }
    skyEnabled = true;
    const alt = Number(params.sunAlt);
    const azOff = Number(params.sunAzOff);
    if (Number.isFinite(alt)) skySunAlt = alt;
    if (Number.isFinite(azOff)) skySunAzOff = azOff;
    const mAlt = Number(params.moonAlt);
    const mAzOff = Number(params.moonAzOff);
    if (Number.isFinite(mAlt)) skyMoonAlt = mAlt;
    if (Number.isFinite(mAzOff)) skyMoonAzOff = mAzOff;
    if (Number.isFinite(Number(params.moonLight))) skyMoonLight = clamp(Number(params.moonLight), 0, 1);
  }

  function drawSky(width, height) {
    if (!skyEnabled || !skyLayer) return;
    skyLayer.setSize(width, height);
    skyLayer.render({
      sunAlt: skySunAlt,
      sunAzOff: skySunAzOff,
      moonAlt: skyMoonAlt,
      moonAzOff: skyMoonAzOff,
      moonLight: skyMoonLight,
      season,
      time: cloudTime,
      sunVis: sunVisible,
      bright: brightness,
      yBase,
      yScale,
      ridgeTex,
    });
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

  // 每帧绘制：物理天空（不透明铺满）+ 月亮与真实星空；前景剪影由页面上的 #foreground 层覆盖在画布之上
  // rate：云层时间倍率（1 = 真实风漂移；加速预览时由主线程给更大的值，让云与飞驰的太阳同步）
  function render(dt = 0, nightParams = null, rate = 1) {
    if (contextLost) return;
    const step = Math.max(0, Number(dt) || 0);
    advanceSunVisibility(step);
    // 倍率平滑跟随，避免在实时 / 加速之间切换时云速突变
    const targetRate = Math.max(0, Number(rate) || 0);
    cloudRate += (targetRate - cloudRate) * Math.min(1, step * 2.5);
    cloudTime += step * cloudRate;
    const width = canvas.width;
    const height = canvas.height;
    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (skyEnabled) {
      drawSky(width, height);
    }
    if (nightParams && nightLayer) {
      nightLayer.setSize(width, height, 1);
      nightLayer.render({ ...nightParams, yBase, yScale, ridgeTex });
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
    if (ridgeTex && !skipGlCleanup && !gl.isContextLost()) {
      gl.deleteTexture(ridgeTex);
    }
    canvas.removeEventListener('webglcontextlost', handleContextLost, false);
    canvas.removeEventListener('webglcontextrestored', handleContextRestored, false);
    if (!skipGlCleanup && !gl.isContextLost()) {
      enabledAttribs.forEach((loc) => gl.disableVertexAttribArray(loc));
    }
    enabledAttribs = [];
  }

  return {
    resize,
    setSeason,
    setBrightness,
    setSunVisibility,
    setHorizonRemap,
    setRidgeProfile,
    setSky,
    render,
    clear,
    destroy,
  };
}
