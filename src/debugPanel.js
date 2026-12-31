// 调试面板：实时天体调试台
// 面板自带样式（模块内联的 <style>，不新增 CSS 文件），默认隐藏，由 setVisible 显隐。
// 读数由外壳层通过 getInfo() 提供，控件改动统一通过 onControl(name, value) 上报，
// 面板自身不保存业务状态。

const STYLE_ID = 'sky-debug-style';

// 滑块控件定义：范围与 public/project.json 里的滑块一致
const CONTROLS = [
  { name: 'viewYaw', label: '视窗方位角', min: 0, max: 360, step: 1, value: 180, unit: '°' },
  { name: 'viewScale', label: '视窗视角', min: 0.5, max: 2, step: 0.01, value: 1.15, unit: '×' },
  { name: 'cloudCoverage', label: '云量', min: 0, max: 1, step: 0.01, value: 0.45, unit: '' },
  {
    // 时间流速：选项值与 app.js 的 setFlowMode 一一对应，
    // 也正好是 WE 属性面板里 flowMode + playSpeed 的组合
    name: 'flowMode',
    label: '时间流速',
    type: 'select',
    value: 'live',
    options: [
      { value: 'live', label: '实时' },
      { value: 'accel1', label: '加速 1×（30 秒一天）' },
      { value: 'accel2', label: '加速 2×（15 秒一天）' },
      { value: 'accel4', label: '加速 4×（7.5 秒一天）' },
      { value: 'fixed', label: '固定时刻' },
    ],
  },
];

// 预设按钮：白天 / 暮色 / 深夜
const PRESETS = [
  { value: 'day', label: '白天' },
  { value: 'dusk', label: '暮色' },
  { value: 'night', label: '深夜' },
];

// 读数项：只读，刷新时只改文本节点，不重建 DOM
const READOUTS = [
  { key: 'time', label: '本地时间' },
  { key: 'sun', label: '太阳' },
  { key: 'moon', label: '月亮' },
  { key: 'moonIllumination', label: '月相照面率' },
  { key: 'exposure', label: '曝光量' },
  { key: 'fps', label: 'FPS' },
  { key: 'resolution', label: '渲染分辨率' },
];

const STYLE_TEXT = [
  '.sky-debug {',
  '  position: fixed;',
  '  right: 14px;',
  '  top: 14px;',
  '  z-index: 9999;',
  '  width: 268px;',
  '  padding: 10px 12px 12px;',
  '  box-sizing: border-box;',
  '  background: rgba(9, 11, 16, 0.82);',
  '  border: 1px solid rgba(255, 255, 255, 0.16);',
  '  border-radius: 8px;',
  '  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);',
  '  color: #d6dde8;',
  '  font: 12px/1.6 Consolas, "Cascadia Mono", "Courier New", monospace;',
  '  user-select: none;',
  '}',
  '.sky-debug__head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }',
  '.sky-debug__title { font-size: 12px; letter-spacing: 1px; color: #9fb3d1; }',
  '.sky-debug__close { background: none; border: 0; padding: 0 2px; color: #7d8ba1; font: inherit; cursor: pointer; }',
  '.sky-debug__close:hover { color: #e6ecf5; }',
  '.sky-debug__readout { display: grid; grid-template-columns: auto 1fr; gap: 1px 10px; margin-bottom: 10px; }',
  '.sky-debug__label { color: #78889f; }',
  '.sky-debug__value { color: #e6ecf5; text-align: right; }',
  '.sky-debug__control { margin-bottom: 8px; }',
  '.sky-debug__control-head { display: flex; justify-content: space-between; }',
  '.sky-debug__control-head b { color: #9fd0ff; font-weight: 600; }',
  '.sky-debug input[type="range"] { width: 100%; margin: 2px 0 0; accent-color: #4f8fd6; }',
  '.sky-debug__select { width: 100%; margin: 2px 0 0; padding: 3px 4px; background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 4px; color: #cdd7e6; font: inherit; }',
  '.sky-debug__presets { display: flex; gap: 6px; margin-top: 10px; }',
  '.sky-debug__presets button { flex: 1; padding: 4px 0; background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 4px; color: #cdd7e6; font: inherit; cursor: pointer; }',
  '.sky-debug__presets button:hover { background: rgba(255, 255, 255, 0.13); }',
  '.sky-debug__hint { margin-top: 8px; color: #6b7a90; font-size: 11px; }',
  // 启动提示：浏览器里没有 WE 的属性面板，调试台唯一的入口是键盘快捷键，
  // 没有提示用户根本不会知道有调试台。纯 CSS 动画淡出，不需要计时器。
  '.sky-hint {',
  '  position: fixed;',
  '  left: 14px;',
  '  bottom: 14px;',
  '  z-index: 9998;',
  '  padding: 6px 10px;',
  '  border: 1px solid rgba(255, 255, 255, 0.14);',
  '  border-radius: 6px;',
  '  background: rgba(9, 11, 16, 0.72);',
  '  color: #9fb3d1;',
  '  font: 11px/1.5 Consolas, "Cascadia Mono", "Courier New", monospace;',
  '  letter-spacing: 0.04em;',
  '  pointer-events: none;',
  '  animation: sky-hint-fade 9s ease forwards;',
  '}',
  '@keyframes sky-hint-fade {',
  '  0% { opacity: 0; }',
  '  4% { opacity: 1; }',
  '  76% { opacity: 1; }',
  '  100% { opacity: 0; }',
  '}',
].join('\n');

function ensureStyle() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = STYLE_TEXT;
  const parent = document.head || document.documentElement;
  if (parent) parent.appendChild(style);
}

function formatAngle(value) {
  return Number.isFinite(value) ? value.toFixed(1) + '°' : '--';
}

function formatExposure(value) {
  if (!Number.isFinite(value)) return '--';
  // 曝光在白天与深夜之间跨好几个数量级：小值给有效数字，大值取整
  return value >= 1 ? value.toFixed(0) : value.toPrecision(3);
}

// 输入框 / 文本域 / 下拉框 / 可编辑区域聚焦时不该触发快捷键
function isTypingTarget(target) {
  if (!target || !target.tagName) return false;
  const tag = target.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable === true;
}

// 启动提示：把"调试台怎么打开"直接告诉用户。
// 浏览器里没有 Wallpaper Engine 的属性面板，调试台唯一的入口是 D 键，
// 没有这条提示，用户只会看到一片天空，完全不知道调试台存在。
export function showShortcutHint(text) {
  if (typeof document === 'undefined') return null;
  ensureStyle();
  const node = document.createElement('div');
  node.className = 'sky-hint';
  node.textContent = text || '调试台：按 D 打开 / 关闭 · 1 / 2 / 3 切换白天 / 暮色 / 深夜';
  node.addEventListener('animationend', () => node.remove());
  const parent = document.body || document.documentElement;
  if (!parent) return null;
  parent.appendChild(node);
  return node;
}

export function createDebugPanel(options) {
  const opts = options || {};
  const getInfo = typeof opts.getInfo === 'function' ? opts.getInfo : null;
  const onControl = typeof opts.onControl === 'function' ? opts.onControl : null;

  ensureStyle();

  const root = document.createElement('div');
  root.className = 'sky-debug';
  root.style.display = 'none';

  // 标题行
  const head = document.createElement('div');
  head.className = 'sky-debug__head';
  const title = document.createElement('span');
  title.className = 'sky-debug__title';
  title.textContent = '实时天体调试台';
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'sky-debug__close';
  closeButton.textContent = '×';
  closeButton.title = '关闭面板（D）';
  head.appendChild(title);
  head.appendChild(closeButton);

  // 只读读数
  const readout = document.createElement('div');
  readout.className = 'sky-debug__readout';
  const valueNodes = {};
  for (const item of READOUTS) {
    const label = document.createElement('span');
    label.className = 'sky-debug__label';
    label.textContent = item.label;
    const value = document.createElement('span');
    value.className = 'sky-debug__value';
    value.textContent = '--';
    readout.appendChild(label);
    readout.appendChild(value);
    valueNodes[item.key] = value;
  }

  // 控件区：滑块与下拉框
  const controlBox = document.createElement('div');
  const sliders = {};
  const sliderLabels = {};
  const selects = {};
  for (const control of CONTROLS) {
    const wrapper = document.createElement('div');
    wrapper.className = 'sky-debug__control';
    const headRow = document.createElement('div');
    headRow.className = 'sky-debug__control-head';
    const label = document.createElement('span');
    label.textContent = control.label;

    // 下拉框：选项少的枚举型参数（时间流速）用下拉比滑块直观
    if (control.type === 'select') {
      headRow.appendChild(label);
      const select = document.createElement('select');
      select.className = 'sky-debug__select';
      select.setAttribute('aria-label', control.label);
      for (const option of control.options) {
        const opt = document.createElement('option');
        opt.value = option.value;
        opt.textContent = option.label;
        select.appendChild(opt);
      }
      select.value = String(control.value);
      select.addEventListener('change', () => {
        if (onControl) onControl(control.name, select.value);
      });
      wrapper.appendChild(headRow);
      wrapper.appendChild(select);
      controlBox.appendChild(wrapper);
      selects[control.name] = select;
      continue;
    }

    const number = document.createElement('b');
    number.textContent = formatControlValue(control, control.value);
    headRow.appendChild(label);
    headRow.appendChild(number);
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(control.min);
    input.max = String(control.max);
    input.step = String(control.step);
    input.value = String(control.value);
    input.setAttribute('aria-label', control.label);
    wrapper.appendChild(headRow);
    wrapper.appendChild(input);
    controlBox.appendChild(wrapper);
    sliders[control.name] = input;
    sliderLabels[control.name] = number;
    input.addEventListener('input', () => {
      const value = Number(input.value);
      number.textContent = formatControlValue(control, value);
      if (onControl) onControl(control.name, value);
    });
  }

  // 预设按钮：白天 / 暮色 / 深夜
  const presetBox = document.createElement('div');
  presetBox.className = 'sky-debug__presets';
  for (const preset of PRESETS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = preset.label;
    button.title = preset.label + '预设';
    button.addEventListener('click', () => {
      if (onControl) onControl('preset', preset.value);
    });
    presetBox.appendChild(button);
  }

  const hint = document.createElement('div');
  hint.className = 'sky-debug__hint';
  hint.textContent = 'D 显示/隐藏面板 · 1/2/3 切换白天/暮色/深夜';

  root.appendChild(head);
  root.appendChild(readout);
  root.appendChild(controlBox);
  root.appendChild(presetBox);
  root.appendChild(hint);

  let visible = false;

  function setVisible(next) {
    visible = next === true;
    root.style.display = visible ? 'block' : 'none';
  }

  function isVisible() {
    return visible;
  }

  // 只改文本节点，值没变就不写 DOM，避免频繁重排引起的闪烁
  function setText(key, text) {
    const node = valueNodes[key];
    if (node && node.textContent !== text) node.textContent = text;
  }

  function update() {
    if (!getInfo) return;
    const info = getInfo();
    if (!info) return;
    setText('time', info.time ? String(info.time) : '--');
    setText('sun', formatAngle(info.sunAlt) + ' / ' + formatAngle(info.sunAz));
    setText('moon', formatAngle(info.moonAlt) + ' / ' + formatAngle(info.moonAz));
    setText('moonIllumination', Number.isFinite(info.moonIllumination)
      ? Math.round(info.moonIllumination * 100) + '%'
      : '--');
    setText('exposure', formatExposure(info.exposure));
    setText('fps', Number.isFinite(info.fps) && info.fps > 0 ? String(Math.round(info.fps)) : '--');
    setText('resolution', Number.isFinite(info.width) && Number.isFinite(info.height)
      ? info.width + '×' + info.height
      : '--');
  }

  // 外部（WE 属性、URL 参数）改值时同步控件位置，不触发 onControl
  function setValue(name, value) {
    const control = CONTROLS.filter((item) => item.name === name)[0];
    if (!control) return;
    if (control.type === 'select') {
      const select = selects[name];
      if (select && select.value !== String(value)) select.value = String(value);
      return;
    }
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return;
    const clamped = Math.min(control.max, Math.max(control.min, numeric));
    sliders[control.name].value = String(clamped);
    sliderLabels[control.name].textContent = formatControlValue(control, clamped);
  }

  // D 切换面板显隐；1/2/3 切换白天/暮色/深夜。
  // 预设快捷键只在面板隐藏时生效（面板可见时优先让滑块与按钮操作）；
  // 输入框 / 文本域聚焦时一律不触发，避免与文字输入冲突。
  function onKeyDown(event) {
    if (!event || event.defaultPrevented) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (isTypingTarget(event.target)) return;
    const key = event.key;
    if (key === 'd' || key === 'D') {
      setVisible(!visible);
      event.preventDefault();
      return;
    }
    if (key === '1' || key === '2' || key === '3') {
      if (visible) return;
      const preset = PRESETS[Number(key) - 1];
      if (!preset) return;
      if (onControl) onControl('preset', preset.value);
      event.preventDefault();
    }
  }

  function formatControlValue(control, value) {
    const digits = control.step < 1 ? 2 : 0;
    return value.toFixed(digits) + control.unit;
  }

  closeButton.addEventListener('click', () => setVisible(false));
  document.addEventListener('keydown', onKeyDown);

  const parent = document.body || document.documentElement;
  if (parent) parent.appendChild(root);

  return {
    element: root,
    update: update,
    setVisible: setVisible,
    isVisible: isVisible,
    setValue: setValue,
    destroy() {
      document.removeEventListener('keydown', onKeyDown);
      root.remove();
    },
  };
}
