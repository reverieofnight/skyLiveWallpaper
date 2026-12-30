// 调试面板：底部居中的调参悬浮窗 + 右下角「设置」按钮（Wallpaper Engine 面板开启「显示调试」后出现）
// 样式参考主项目预览页底部 dock：深色玻璃底板、暖金激活态的分段按钮、紧凑滑块与实时读数。
// 本地开发默认开启调试并自动展开，方便直接调参；生产构建仅在 WE 面板打开「显示调试」或 URL ?debug=1 时出现。
// 面板直接读写 main.js 的设置状态并触发天空重算，效果与在 WE 面板中改属性一致。

const SEASON_OPTIONS = [
  ['auto', '自动', ''],
  ['spring', '春', '春分'],
  ['summer', '夏', '夏至'],
  ['autumn', '秋', '秋分'],
  ['winter', '冬', '冬至'],
];

const TIME_PRESETS = [
  [360, '拂晓', '06:00 拂晓'],
  [720, '正午', '12:00 正午'],
  [1080, '傍晚', '18:00 傍晚'],
  [1380, '深夜', '23:00 深夜'],
];

const DEFAULT_CLOCK_MINUTES = 13 * 60 + 30;

// 时间预览：1× 速度下 30 秒走完 24 小时（2× 15 秒、4× 约 7.5 秒），到 24:00 回绕到 00:00
const DAY_PLAY_SECONDS = 30;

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

function todayDateText() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function nowMinutes() {
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes();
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

export function createDebugPanel({ state, defaults, normalize, onChange, onDateChange, onSeasonSelect, initialDate = '', getReadout }) {
  const root = document.createElement('div');
  root.className = 'debug-panel';
  root.innerHTML = `
    <div class="debug-head">
      <span class="debug-title">调试面板</span>
      <div class="debug-readout" data-role="readout"></div>
      <div class="debug-transport">
        <div class="debug-seg-group" data-role="mode">
          <button type="button" class="dbg-seg" data-mode="live" aria-pressed="false" title="实时：跟随系统真实时间走时（等同开启「随时间变化」）">实时</button>
          <button type="button" class="dbg-seg" data-mode="accel" aria-pressed="false" title="加速：从当前特效时间开始按所选倍速快速循环 24 小时（1× 30 秒走完一天）">加速</button>
        </div>
        <div class="debug-seg-group" data-role="speeds">
          <button type="button" class="dbg-seg" data-speed="1" title="1×：30 秒走完一天">1×</button>
          <button type="button" class="dbg-seg" data-speed="2" title="2×：15 秒走完一天">2×</button>
          <button type="button" class="dbg-seg" data-speed="4" title="4×：约 7.5 秒走完一天">4×</button>
        </div>
        <button type="button" class="dbg-seg" data-role="now" title="跳回当前真实日期与时刻，并恢复实时走时">此刻</button>
      </div>
      <button type="button" class="debug-reset" data-role="reset">恢复默认</button>
      <button type="button" class="debug-close" data-role="close" aria-label="关闭调试面板" title="关闭">×</button>
    </div>
    <div class="debug-grid">
      <div class="debug-field">
        <div class="debug-label"><span>开关</span></div>
        <div class="debug-seg-group">
          <button type="button" class="dbg-seg" data-toggle="enabled" aria-pressed="false" title="总开关：关闭后停用实时天空与前景剪影，只显示静态远山底图">晴天效果</button>
          <button type="button" class="dbg-seg" data-toggle="daylight" aria-pressed="false" title="开启后跟随系统真实时间；关闭后固定为「特效时间」">随时间变化</button>
        </div>
      </div>
      <div class="debug-field">
        <div class="debug-label"><span>季节</span></div>
        <div class="debug-seg-group">
          ${SEASON_OPTIONS.map(([value, label, term]) => {
            const tip = term ? `点击跳到${term}当天（保持当前时分秒不变）` : '按当前月份自动判定季节（不改变日期）';
            return `<button type="button" class="dbg-seg" data-season="${value}" aria-pressed="false" title="${tip}">${label}</button>`;
          }).join('')}
        </div>
      </div>
      <div class="debug-field">
        <div class="debug-label"><span>日期</span></div>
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
  const speedGroup = $('[data-role="speeds"]');
  const speedButtons = Array.from(root.querySelectorAll('[data-speed]'));
  const liveButton = $('[data-mode="live"]');
  const accelButton = $('[data-mode="accel"]');
  const nowButton = $('[data-role="now"]');
  const timeRow = $('[data-row="time"]');
  const readoutEl = $('[data-role="readout"]');
  const valueOf = (key) => root.querySelector(`[data-value="${key}"]`);
  // 日期输入框始终显示具体日期：默认值为当前场景日期（todayDateText），随季节 / 此刻 / 手动选择更新
  let currentDate = initialDate || todayDateText();
  // 时间预览状态：播放中按速度推进 playMinutes，到 24:00 回绕
  let playing = false;
  let playSpeed = 1;
  let playMinutes = clockToMinutes(state.effectTime);
  let playRaf = 0;
  let playLastTick = 0;
  let playLastSync = 0;

  // 倍率按钮仅在加速状态下可用，非加速状态整组置灰禁用
  function syncSpeedButtons() {
    speedGroup.classList.toggle('is-disabled', !playing);
    for (const button of speedButtons) {
      const active = playing && Number(button.dataset.speed) === playSpeed;
      button.disabled = !playing;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }

  // 时间模式按钮：「实时」在非加速且跟随真实时间时点亮，「加速」在快进预览时点亮；两者都不亮即固定时刻
  function syncModeButtons() {
    const live = !playing && state.daylight === true;
    liveButton.classList.toggle('is-active', live);
    liveButton.setAttribute('aria-pressed', String(live));
    accelButton.classList.toggle('is-active', playing);
    accelButton.setAttribute('aria-pressed', String(playing));
    syncSpeedButtons();
  }

  function syncFromState() {
    syncModeButtons();
    toggleButtons.enabled.classList.toggle('is-active', state.enabled === true);
    toggleButtons.enabled.setAttribute('aria-pressed', String(state.enabled === true));
    toggleButtons.daylight.classList.toggle('is-active', state.daylight === true);
    toggleButtons.daylight.setAttribute('aria-pressed', String(state.daylight === true));
    for (const button of seasonButtons) {
      const active = button.dataset.season === state.season;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    syncSpeedButtons();
    controls.brightness.value = String(state.brightness);
    controls.intensity.value = String(state.intensity);
    // 「实时」模式下场景跟随系统时间，特效时间控件同步显示当前真实时刻
    const displayMinutes = state.daylight === true ? nowMinutes() : clockToMinutes(state.effectTime);
    controls.time.value = String(displayMinutes);
    controls.latitude.value = String(Math.round(toNumber(state.latitude, 35)));
    controls.longitude.value = String(Math.round(toNumber(state.longitude, 120)));
    controls.date.value = currentDate;
    valueOf('brightness').textContent = `${state.brightness}%`;
    valueOf('intensity').textContent = `${state.intensity}%`;
    valueOf('effectTime').textContent = minutesToClock(displayMinutes);
    valueOf('latitude').textContent = `${Math.round(toNumber(state.latitude, 35))}°`;
    valueOf('longitude').textContent = `${Math.round(toNumber(state.longitude, 120))}°`;
    timeRow.classList.toggle('is-disabled', state.daylight === true);
  }

  function setFixedClock(minutes) {
    // 手动拖时间滑块 / 点快捷时段：停止加速并锁定为固定时刻
    stopPlay();
    state.daylight = false;
    toggleButtons.daylight.classList.remove('is-active');
    toggleButtons.daylight.setAttribute('aria-pressed', 'false');
    state.effectTime = minutesToClock(minutes);
    playMinutes = ((minutes % 1440) + 1440) % 1440;
    controls.time.value = String(Math.round(playMinutes));
    valueOf('effectTime').textContent = state.effectTime;
    timeRow.classList.remove('is-disabled');
    syncModeButtons();
    onChange();
  }

  // ---- 时间模式：实时 / 加速（速度倍率） ----
  function playTick(now) {
    if (!playing) return;
    playRaf = window.requestAnimationFrame(playTick);
    if (!playLastTick) playLastTick = now;
    const dt = Math.min(0.2, Math.max(0, (now - playLastTick) / 1000));
    playLastTick = now;
    playMinutes = (playMinutes + dt * (1440 / DAY_PLAY_SECONDS) * playSpeed) % 1440;
    state.daylight = false;
    state.effectTime = minutesToClock(playMinutes);
    controls.time.value = String(Math.round(playMinutes));
    valueOf('effectTime').textContent = state.effectTime;
    timeRow.classList.remove('is-disabled');
    toggleButtons.daylight.classList.remove('is-active');
    toggleButtons.daylight.setAttribute('aria-pressed', 'false');
    if (now - playLastSync >= 50) {
      playLastSync = now;
      onChange();
    }
  }

  function startPlay() {
    if (playing) return;
    // 从当前场景时刻开始加速：实时模式下就是此刻的真实时间
    if (state.daylight === true) state.effectTime = minutesToClock(nowMinutes());
    playing = true;
    state.daylight = false;
    toggleButtons.daylight.classList.remove('is-active');
    toggleButtons.daylight.setAttribute('aria-pressed', 'false');
    timeRow.classList.remove('is-disabled');
    playMinutes = clockToMinutes(state.effectTime);
    playLastTick = 0;
    playLastSync = 0;
    syncModeButtons();
    playRaf = window.requestAnimationFrame(playTick);
    onChange();
  }

  function stopPlay() {
    if (!playing) return;
    playing = false;
    if (playRaf) {
      window.cancelAnimationFrame(playRaf);
      playRaf = 0;
    }
    syncModeButtons();
  }

  liveButton.addEventListener('click', () => {
    // 实时：停止加速，恢复跟随系统真实时间走时（日期保持当前选择）
    stopPlay();
    const clock = minutesToClock(nowMinutes());
    state.daylight = true;
    state.effectTime = clock;
    playMinutes = clockToMinutes(clock);
    syncFromState();
    onChange();
  });
  accelButton.addEventListener('click', () => {
    if (!playing) startPlay();
  });
  for (const button of speedButtons) {
    button.addEventListener('click', () => {
      const n = Number(button.dataset.speed);
      playSpeed = [1, 2, 4].includes(n) ? n : 1;
      syncFromState();
      if (playing) playLastTick = 0;
    });
  }
  nowButton.addEventListener('click', () => {
    stopPlay();
    const now = new Date();
    const clock = minutesToClock(now.getHours() * 60 + now.getMinutes());
    currentDate = todayDateText();
    state.daylight = true;
    state.effectTime = clock;
    playMinutes = clockToMinutes(clock);
    syncFromState();
    onDateChange('');
  });

  toggleButtons.enabled.addEventListener('click', () => {
    state.enabled = !(state.enabled === true);
    syncFromState();
    onChange();
  });
  toggleButtons.daylight.addEventListener('click', () => {
    const next = !(state.daylight === true);
    if (next) stopPlay();
    state.daylight = next;
    syncFromState();
    onChange();
  });
  for (const button of seasonButtons) {
    button.addEventListener('click', () => {
      const value = button.dataset.season;
      state.season = normalize('season', value);
      // 春 / 夏 / 秋 / 冬：日期跳到对应节气（春分 / 夏至 / 秋分 / 冬至）当天，时分秒保持不变
      if (value !== 'auto' && onSeasonSelect) {
        const dateText = onSeasonSelect(value);
        if (dateText) {
          currentDate = dateText;
          controls.date.value = dateText;
        }
      }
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
    // 清空即回落到今天（保持输入框始终有具体日期）
    currentDate = controls.date.value || todayDateText();
    controls.date.value = currentDate;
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
    stopPlay();
    playSpeed = 1;
    Object.assign(state, defaults);
    currentDate = todayDateText();
    playMinutes = clockToMinutes(state.effectTime);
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
      `场景 <b>${r.dateText}</b> · ${seasonLabel}`,
      `太阳 <b>${r.sunAlt.toFixed(1)}°</b> / ${r.sunAz.toFixed(0)}°`,
      `月亮 <b>${r.moonAlt.toFixed(1)}°</b> / ${Math.round(r.moonIllum * 100)}%`,
      `日光 <b>${r.dayFactor.toFixed(2)}</b> · 星空 <b>${r.stars.toFixed(2)}</b>`,
    ];
    readoutEl.innerHTML = parts.map((text) => `<span>${text}</span>`).join('');
  }

  function open() {
    root.classList.add('open');
    syncFromState();
    renderReadout();
  }
  function close() {
    stopPlay();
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
      stopPlay();
      window.clearInterval(timer);
      root.remove();
    },
  };
}
