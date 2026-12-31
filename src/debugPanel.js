// 调试面板：底部居中的调参悬浮窗 + 右下角「设置」按钮（Wallpaper Engine 面板开启「显示调试」后出现）
// 样式参考主项目预览页底部 dock：深色玻璃底板、暖金激活态的分段按钮、紧凑滑块与实时读数。
// 本地开发默认开启调试并自动展开，方便直接调参；生产构建仅在 WE 面板打开「显示调试」或 URL ?debug=1 时出现。
// 面板与 WE 属性面板共用 main.js 的 state 与连续场景时钟，所有操作通过回调交给 main.js 统一处理。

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

export function createDebugPanel({
  state,
  normalize,
  getSceneMs,
  getReadout,
  onFlowModeChange,
  onPlaySpeedChange,
  onFixedTime,
  onDateChange,
  onSeasonSelect,
  onNow,
  onReset,
  onLocationChange,
}) {
  const root = document.createElement('div');
  root.className = 'debug-panel';
  root.innerHTML = `
    <div class="debug-topbar">
      <div class="debug-readout" data-role="readout"></div>
      <button type="button" class="debug-reset" data-role="reset">恢复默认</button>
      <button type="button" class="debug-close" data-role="close" aria-label="关闭调试面板" title="关闭">×</button>
    </div>
    <div class="debug-grid">
      <div class="debug-field debug-field-span2">
        <div class="debug-label"><span>时间流速</span></div>
        <div class="debug-transport">
          <div class="debug-seg-group" data-role="mode">
            <button type="button" class="dbg-seg" data-mode="live" aria-pressed="false" title="实时：按 1× 真实流速推进当前场景时间（与加速切换不回跳）">实时</button>
            <button type="button" class="dbg-seg" data-mode="accel" aria-pressed="false" title="加速：按所选倍速快速推进当前场景时间（1× 30 秒走完一天，与实时切换不回跳）">加速</button>
          </div>
          <div class="debug-seg-group" data-role="speeds">
            <button type="button" class="dbg-seg" data-speed="1" title="1×：30 秒走完一天">1×</button>
            <button type="button" class="dbg-seg" data-speed="2" title="2×：15 秒走完一天">2×</button>
            <button type="button" class="dbg-seg" data-speed="4" title="4×：约 7.5 秒走完一天">4×</button>
          </div>
          <button type="button" class="dbg-seg" data-role="now" title="跳回当前真实日期与时刻，并恢复实时走时">此刻</button>
        </div>
      </div>
      <div class="debug-field debug-field-span2">
        <div class="debug-label"><span>特效时间</span><b data-value="effectTime"></b></div>
        <input type="range" name="debug-time" aria-label="特效时间" data-key="time" min="0" max="1435" step="5" />
        <div class="debug-chips">
          ${TIME_PRESETS.map(([m, label, title]) => `<button type="button" data-preset="${m}" title="${title}">${label}</button>`).join('')}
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
    latitude: $('[data-key="latitude"]'),
    longitude: $('[data-key="longitude"]'),
  };
  const seasonButtons = Array.from(root.querySelectorAll('[data-season]'));
  const speedGroup = $('[data-role="speeds"]');
  const speedButtons = Array.from(root.querySelectorAll('[data-speed]'));
  const liveButton = $('[data-mode="live"]');
  const accelButton = $('[data-mode="accel"]');
  const nowButton = $('[data-role="now"]');
  const readoutEl = $('[data-role="readout"]');
  const valueOf = (key) => root.querySelector(`[data-value="${key}"]`);

  function formatDateText(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  // 界面时间显示始终取自 main.js 的连续场景时钟（收起的时钟也在流逝）
  function syncClockUI() {
    const date = new Date(getSceneMs());
    const dateText = formatDateText(date);
    if (controls.date.value !== dateText) controls.date.value = dateText;
    const minutes = date.getHours() * 60 + date.getMinutes();
    if (controls.time.value !== String(minutes)) controls.time.value = String(minutes);
    const clock = minutesToClock(minutes);
    if (valueOf('effectTime').textContent !== clock) valueOf('effectTime').textContent = clock;
  }

  // 倍率按钮仅在加速模式下可用，其余状态整组置灰禁用
  function syncSpeedButtons() {
    const accel = state.flowMode === 'accel';
    speedGroup.classList.toggle('is-disabled', !accel);
    for (const button of speedButtons) {
      const active = accel && Number(button.dataset.speed) === state.playSpeed;
      button.disabled = !accel;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }

  // 时间模式按钮：「实时」= 1× 流速，「加速」= 快进流速，两者都不亮即固定时刻
  function syncModeButtons() {
    const live = state.flowMode === 'live';
    const accel = state.flowMode === 'accel';
    liveButton.classList.toggle('is-active', live);
    liveButton.setAttribute('aria-pressed', String(live));
    accelButton.classList.toggle('is-active', accel);
    accelButton.setAttribute('aria-pressed', String(accel));
    syncSpeedButtons();
  }

  function syncFromState() {
    syncModeButtons();
    for (const button of seasonButtons) {
      const active = button.dataset.season === state.season;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    controls.latitude.value = String(Math.round(toNumber(state.latitude, 35)));
    controls.longitude.value = String(Math.round(toNumber(state.longitude, 120)));
    valueOf('latitude').textContent = `${Math.round(toNumber(state.latitude, 35))}°`;
    valueOf('longitude').textContent = `${Math.round(toNumber(state.longitude, 120))}°`;
    syncClockUI();
  }

  liveButton.addEventListener('click', () => {
    onFlowModeChange('live');
    syncFromState();
  });
  accelButton.addEventListener('click', () => {
    onFlowModeChange('accel');
    syncFromState();
  });
  for (const button of speedButtons) {
    button.addEventListener('click', () => {
      onPlaySpeedChange(Number(button.dataset.speed));
      syncFromState();
    });
  }
  nowButton.addEventListener('click', () => {
    onNow();
    syncFromState();
  });
  for (const button of seasonButtons) {
    button.addEventListener('click', () => {
      onSeasonSelect(button.dataset.season);
      syncFromState();
    });
  }
  controls.time.addEventListener('input', () => {
    onFixedTime(Number(controls.time.value));
    syncFromState();
  });
  for (const button of root.querySelectorAll('[data-preset]')) {
    button.addEventListener('click', () => {
      onFixedTime(Number(button.dataset.preset));
      syncFromState();
    });
  }
  controls.date.addEventListener('change', () => {
    const fallback = formatDateText(new Date(getSceneMs()));
    onDateChange(controls.date.value || fallback);
    syncFromState();
  });
  controls.latitude.addEventListener('input', () => {
    state.latitude = normalize('latitude', controls.latitude.value);
    valueOf('latitude').textContent = `${state.latitude}°`;
  });
  controls.latitude.addEventListener('change', onLocationChange);
  controls.longitude.addEventListener('input', () => {
    state.longitude = normalize('longitude', controls.longitude.value);
    valueOf('longitude').textContent = `${state.longitude}°`;
  });
  controls.longitude.addEventListener('change', onLocationChange);
  $('[data-role="reset"]').addEventListener('click', () => {
    onReset();
    syncFromState();
  });
  $('[data-role="close"]').addEventListener('click', () => close());

  let lastReadoutHtml = '';
  function renderReadout() {
    if (!getReadout) return;
    const r = getReadout();
    if (!r) return;
    const seasonLabel = (SEASON_OPTIONS.find(([value]) => value === r.seasonKey) || ['', r.seasonKey])[1];
    const parts = [
      `场景 <b>${seasonLabel}</b>`,
      `太阳 <b>${r.sunAlt.toFixed(1)}°</b> / ${r.sunAz.toFixed(0)}°`,
      `月亮 <b>${r.moonAlt.toFixed(1)}°</b> / ${Math.round(r.moonIllum * 100)}%`,
      `日光 <b>${r.dayFactor.toFixed(2)}</b> · 星空 <b>${r.stars.toFixed(2)}</b>`,
      `FPS <b>${r.fps || '--'}</b>`,
    ];
    const html = parts.map((text) => `<span>${text}</span>`).join('');
    if (html !== lastReadoutHtml) {
      readoutEl.innerHTML = html;
      lastReadoutHtml = html;
    }
  }

  // 面板收起只收起 UI：场景时刻与流速保持连续，再次展开时界面从共享时钟恢复
  function open() {
    root.classList.add('open');
    document.body.classList.add('debug-open');
    syncFromState();
    renderReadout();
  }
  function close() {
    root.classList.remove('open');
    document.body.classList.remove('debug-open');
  }

  // 面板展开时每 250ms 同步流逝中的时间显示与读数
  const timer = window.setInterval(() => {
    if (!root.classList.contains('open')) return;
    syncClockUI();
    renderReadout();
  }, 250);

  syncFromState();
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
    // WE 属性面板改动时同步界面（不改动已选择的流速与场景时刻）
    sync: syncFromState,
    destroy() {
      window.clearInterval(timer);
      document.body.classList.remove('debug-open');
      root.remove();
    },
  };
}
