// 调试面板：底部居中的调参悬浮窗 + 右下角「设置」按钮（Wallpaper Engine 面板开启「显示调试」后出现）
// 样式参考主项目预览页底部 dock：深色玻璃底板、暖金激活态的分段按钮、紧凑滑块与实时读数。
// 本地开发默认开启调试并自动展开，方便直接调参；生产构建仅在 WE 面板打开「显示调试」或 URL ?debug=1 时出现。
// 面板直接读写 main.js 的设置状态并触发天空重算，效果与在 WE 面板中改属性一致。

const SEASON_OPTIONS = [
  ['auto', '自动'],
  ['spring', '春'],
  ['summer', '夏'],
  ['autumn', '秋'],
  ['winter', '冬'],
];

const TIME_PRESETS = [
  [360, '拂晓', '06:00 拂晓'],
  [720, '正午', '12:00 正午'],
  [1080, '傍晚', '18:00 傍晚'],
  [1380, '深夜', '23:00 深夜'],
];

const DEFAULT_CLOCK_MINUTES = 13 * 60 + 30;

// 本地开发默认开启调试；显式 ?debug=0 / ?debug=1 优先
export function isDevDebugDefault(query) {
  return !query.has('debug') && import.meta.env.DEV;
}

function minutesToClock(minutes) {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(m / 60)).padStart(2, '0');
  const mm = String(m % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function clockToMinutes(text, fallback = DEFAULT_CLOCK_MINUTES) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(text ?? '').trim());
  if (!match) return fallback;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h > 23 || m > 59) return fallback;
  return h * 60 + m;
}

function toNumber(value, fallback) {
  const n = Number.parseFloat(String(value ?? '').trim());
  return Number.isFinite(n) ? n : fallback;
}

// 页面右下角的设置按钮：点击弹出 / 收起调试面板悬浮窗
export function createDebugButton({ onClick }) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'debug-fab';
  button.title = '调试设置';
  button.setAttribute('aria-label', '调试设置');
  button.innerHTML = `
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3.2"/>
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1.08 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
    </svg>
  `;
  button.addEventListener('click', onClick);
  return button;
}

export function createDebugPanel({ state, defaults, normalize, onChange, onDateChange, initialDate = '', getReadout }) {
  const root = document.createElement('div');
  root.className = 'debug-panel';
  root.innerHTML = `
    <div class="debug-head">
      <span class="debug-title">调试面板</span>
      <div class="debug-readout" data-role="readout"></div>
      <button type="button" class="debug-reset" data-role="reset">恢复默认</button>
      <button type="button" class="debug-close" data-role="close" aria-label="关闭调试面板" title="关闭">×</button>
    </div>
    <div class="debug-grid">
      <div class="debug-field">
        <div class="debug-label"><span>开关</span></div>
        <div class="debug-seg-group">
          <button type="button" class="dbg-seg" data-toggle="enabled" aria-pressed="false">晴天效果</button>
          <button type="button" class="dbg-seg" data-toggle="daylight" aria-pressed="false">随时间变化</button>
        </div>
      </div>
      <div class="debug-field">
        <div class="debug-label"><span>季节</span></div>
        <div class="debug-seg-group">
          ${SEASON_OPTIONS.map(([value, label]) => `<button type="button" class="dbg-seg" data-season="${value}" aria-pressed="false">${label}</button>`).join('')}
        </div>
      </div>
      <div class="debug-field">
        <div class="debug-label"><span>日期（留空 = 实时）</span></div>
        <input type="date" name="debug-date" aria-label="日期" data-key="date" />
      </div>
      <div class="debug-field" data-row="time">
        <div class="debug-label"><span>特效时间</span><b data-value="effectTime"></b></div>
        <input type="range" name="debug-time" aria-label="特效时间" data-key="time" min="0" max="1435" step="5" />
        <div class="debug-chips">
          ${TIME_PRESETS.map(([m, label, title]) => `<button type="button" data-preset="${m}" title="${title}">${label}</button>`).join('')}
        </div>
      </div>
      <div class="debug-field">
        <div class="debug-label"><span>光效亮度</span><b data-value="brightness"></b></div>
        <input type="range" name="debug-brightness" aria-label="光效亮度" data-key="brightness" min="20" max="200" step="5" />
      </div>
      <div class="debug-field">
        <div class="debug-label"><span>特效强度</span><b data-value="intensity"></b></div>
        <input type="range" name="debug-intensity" aria-label="特效强度" data-key="intensity" min="10" max="300" step="5" />
      </div>
      <div class="debug-field">
        <div class="debug-label"><span>观测纬度</span><b data-value="latitude"></b></div>
        <input type="range" name="debug-latitude" aria-label="观测纬度" data-key="latitude" min="-90" max="90" step="1" />
      </div>
      <div class="debug-field">
        <div class="debug-label"><span>观测经度</span><b data-value="longitude"></b></div>
        <input type="range" name="debug-longitude" aria-label="观测经度" data-key="longitude" min="-180" max="180" step="1" />
      </div>
    </div>
  `;

  const $ = (selector) => root.querySelector(selector);
  const controls = {
    time: $('[data-key="time"]'),
    date: $('[data-key="date"]'),
    brightness: $('[data-key="brightness"]'),
    intensity: $('[data-key="intensity"]'),
    latitude: $('[data-key="latitude"]'),
    longitude: $('[data-key="longitude"]'),
  };
  const toggleButtons = {
    enabled: $('[data-toggle="enabled"]'),
    daylight: $('[data-toggle="daylight"]'),
  };
  const seasonButtons = Array.from(root.querySelectorAll('[data-season]'));
  const timeRow = $('[data-row="time"]');
  const readoutEl = $('[data-role="readout"]');
  const valueOf = (key) => root.querySelector(`[data-value="${key}"]`);
  let currentDate = initialDate;

  function syncFromState() {
    toggleButtons.enabled.classList.toggle('is-active', state.enabled === true);
    toggleButtons.enabled.setAttribute('aria-pressed', String(state.enabled === true));
    toggleButtons.daylight.classList.toggle('is-active', state.daylight === true);
    toggleButtons.daylight.setAttribute('aria-pressed', String(state.daylight === true));
    for (const button of seasonButtons) {
      const active = button.dataset.season === state.season;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    controls.brightness.value = String(state.brightness);
    controls.intensity.value = String(state.intensity);
    controls.time.value = String(clockToMinutes(state.effectTime));
    controls.latitude.value = String(Math.round(toNumber(state.latitude, 35)));
    controls.longitude.value = String(Math.round(toNumber(state.longitude, 120)));
    controls.date.value = currentDate;
    valueOf('brightness').textContent = `${state.brightness}%`;
    valueOf('intensity').textContent = `${state.intensity}%`;
    valueOf('effectTime').textContent = minutesToClock(clockToMinutes(state.effectTime));
    valueOf('latitude').textContent = `${Math.round(toNumber(state.latitude, 35))}°`;
    valueOf('longitude').textContent = `${Math.round(toNumber(state.longitude, 120))}°`;
    timeRow.classList.toggle('is-disabled', state.daylight === true);
  }

  function setFixedClock(minutes) {
    state.daylight = false;
    toggleButtons.daylight.classList.remove('is-active');
    toggleButtons.daylight.setAttribute('aria-pressed', 'false');
    state.effectTime = minutesToClock(minutes);
    controls.time.value = String(Math.round(minutes));
    valueOf('effectTime').textContent = state.effectTime;
    timeRow.classList.remove('is-disabled');
    onChange();
  }

  toggleButtons.enabled.addEventListener('click', () => {
    state.enabled = !(state.enabled === true);
    syncFromState();
    onChange();
  });
  toggleButtons.daylight.addEventListener('click', () => {
    state.daylight = !(state.daylight === true);
    syncFromState();
    onChange();
  });
  for (const button of seasonButtons) {
    button.addEventListener('click', () => {
      state.season = normalize('season', button.dataset.season);
      syncFromState();
      onChange();
    });
  }
  controls.brightness.addEventListener('input', () => {
    state.brightness = normalize('brightness', controls.brightness.value);
    valueOf('brightness').textContent = `${state.brightness}%`;
    onChange();
  });
  controls.intensity.addEventListener('input', () => {
    state.intensity = normalize('intensity', controls.intensity.value);
    valueOf('intensity').textContent = `${state.intensity}%`;
    onChange();
  });
  controls.time.addEventListener('input', () => {
    setFixedClock(Number(controls.time.value));
  });
  for (const button of root.querySelectorAll('[data-preset]')) {
    button.addEventListener('click', () => {
      setFixedClock(Number(button.dataset.preset));
    });
  }
  controls.date.addEventListener('change', () => {
    currentDate = controls.date.value;
    onDateChange(currentDate);
  });
  controls.latitude.addEventListener('input', () => {
    state.latitude = normalize('latitude', controls.latitude.value);
    valueOf('latitude').textContent = `${state.latitude}°`;
  });
  controls.latitude.addEventListener('change', onChange);
  controls.longitude.addEventListener('input', () => {
    state.longitude = normalize('longitude', controls.longitude.value);
    valueOf('longitude').textContent = `${state.longitude}°`;
  });
  controls.longitude.addEventListener('change', onChange);

  $('[data-role="reset"]').addEventListener('click', () => {
    Object.assign(state, defaults);
    currentDate = '';
    syncFromState();
    onDateChange('');
  });
  $('[data-role="close"]').addEventListener('click', () => close());

  function renderReadout() {
    if (!getReadout || !root.classList.contains('open')) return;
    const r = getReadout();
    if (!r) return;
    const seasonLabel = (SEASON_OPTIONS.find(([value]) => value === r.seasonKey) || ['', r.seasonKey])[1];
    const parts = [
      `场景 <b>${r.dateText} ${r.clock}</b> · ${seasonLabel}`,
      `太阳 <b>${r.sunAlt.toFixed(1)}°</b> / ${r.sunAz.toFixed(0)}°`,
      `月亮 <b>${r.moonAlt.toFixed(1)}°</b> / ${Math.round(r.moonIllum * 100)}%`,
      `日光 <b>${r.dayFactor.toFixed(2)}</b> · 星空 <b>${r.stars.toFixed(2)}</b>`,
    ];
    readoutEl.innerHTML = parts.map((text) => `<span>${text}</span>`).join('');
  }

  function open() {
    root.classList.add('open');
    renderReadout();
  }
  function close() {
    root.classList.remove('open');
  }

  syncFromState();
  const timer = window.setInterval(renderReadout, 250);
  document.body.appendChild(root);

  return {
    element: root,
    open,
    close,
    toggle() {
      if (root.classList.contains('open')) close();
      else open();
    },
    isOpen() {
      return root.classList.contains('open');
    },
    sync: syncFromState,
    destroy() {
      window.clearInterval(timer);
      root.remove();
    },
  };
}
