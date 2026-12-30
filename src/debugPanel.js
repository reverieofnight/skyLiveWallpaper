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

// 调试面板的时间流速与场景时刻仅保存在内存中：开关面板不清空，刷新页面即回到默认
const runtimeFlow = { flowMode: 'live', playSpeed: 1, sceneMs: 0, pausedAt: 0 };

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

export function createDebugPanel({ state, defaults, normalize, onChange, onDateChange, onSeasonSelect, initialDate = '', getReadout, onFlowStateChange }) {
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
  // 日期输入框始终显示具体日期：默认值为当前场景日期（todayDateText），随季节 / 此刻 / 手动选择更新
  let currentDate = initialDate || todayDateText();
  // 连续场景时钟：毫秒时间戳，始终按 flowSpeed 流逝；「实时」「加速」只改变流速，切换时不重置时间
  // flowSpeed 单位：场景秒 / 真实秒（0 = 固定时刻，1 = 实时 1×，加速 = 1440×60 / 30 × playSpeed）
  // 当前日期与时刻不存储，每次加载都从系统此刻开始
  let sceneMs = Date.now();
  let flowSpeed = 1;
  let playSpeed = [1, 2, 4].includes(runtimeFlow.playSpeed) ? runtimeFlow.playSpeed : 1;
  let clockRaf = 0;
  let clockLastTick = 0;
  // 仅恢复内存中的时间流速与场景时刻：实时对齐系统此刻；加速补算关闭期间流逝；固定保持原时刻
  let initialFlowSpeed = 1;
  const elapsedMs = runtimeFlow.pausedAt ? Math.max(0, Date.now() - runtimeFlow.pausedAt) : 0;
  if (runtimeFlow.flowMode === 'fixed') {
    sceneMs = runtimeFlow.sceneMs || Date.now();
    initialFlowSpeed = 0;
  } else if (runtimeFlow.flowMode === 'accel') {
    sceneMs = (runtimeFlow.sceneMs || Date.now()) + elapsedMs * accelSpeed() * 1000;
    initialFlowSpeed = accelSpeed();
  }
  runtimeFlow.pausedAt = 0;

  // 同步内存中的流速与时刻，不做任何磁盘 / 本地存储持久化
  function persist() {
    runtimeFlow.flowMode = flowSpeed <= 0 ? 'fixed' : flowSpeed === 1 ? 'live' : 'accel';
    runtimeFlow.playSpeed = playSpeed;
    runtimeFlow.sceneMs = sceneMs;
  }
  // 按内存中的流速启动连续时钟
  setFlowSpeed(initialFlowSpeed);

  function formatDateText(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  // 由日期文本 YYYY-MM-DD 与分钟数构造本地时间戳
  function makeClockMs(dateText, minutes) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateText || ''));
    const now = new Date();
    const y = match ? Number(match[1]) : now.getFullYear();
    const m = match ? Number(match[2]) - 1 : now.getMonth();
    const d = match ? Number(match[3]) : now.getDate();
    const date = new Date(y, m, d, 0, 0, 0, 0);
    const mm = ((Number(minutes) || 0) % 1440 + 1440) % 1440;
    date.setMinutes(Math.floor(mm), Math.floor((mm % 1) * 60), 0);
    return date.getTime();
  }

  function accelSpeed() {
    // 1× 时 30 秒走完 24 小时：1440 分钟 × 60 秒 / 30 秒 = 2880 场景秒 / 真实秒
    return ((1440 * 60) / DAY_PLAY_SECONDS) * playSpeed;
  }

  // 同步界面上的日期、特效时间与读数，使它们始终反映当前场景时钟（仅在变化时写 DOM）
  function syncClockUI(date) {
    const nextDate = formatDateText(date);
    if (nextDate !== currentDate) currentDate = nextDate;
    if (controls.date.value !== currentDate) controls.date.value = currentDate;
    const minutes = date.getHours() * 60 + date.getMinutes();
    const clock = minutesToClock(minutes);
    if (controls.time.value !== String(minutes)) controls.time.value = String(minutes);
    if (valueOf('effectTime').textContent !== clock) valueOf('effectTime').textContent = clock;
  }

  // 倍率按钮仅在加速状态下可用，非加速状态整组置灰禁用
  function syncSpeedButtons() {
    const accel = flowSpeed > 1;
    speedGroup.classList.toggle('is-disabled', !accel);
    for (const button of speedButtons) {
      const active = accel && Number(button.dataset.speed) === playSpeed;
      button.disabled = !accel;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }

  // 时间模式按钮：「实时」= 1× 流速，「加速」= 快进流速，两者都不亮即流速 0 的固定时刻
  function syncModeButtons() {
    const live = flowSpeed === 1;
    const accel = flowSpeed > 1;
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
    syncClockUI(new Date(sceneMs));
    valueOf('latitude').textContent = `${Math.round(toNumber(state.latitude, 35))}°`;
    valueOf('longitude').textContent = `${Math.round(toNumber(state.longitude, 120))}°`;
  }

  function setFixedClock(minutes) {
    // 手动拖时间滑块 / 点快捷时段：停止流逝并锁定为固定时刻
    setFlowSpeed(0);
    const m = ((Number(minutes) || 0) % 1440 + 1440) % 1440;
    sceneMs = makeClockMs(currentDate, m);
    syncClockUI(new Date(sceneMs));
    onChange(sceneMs);
    persist();
  }

  // ---- 时间流速：实时（1×）/ 加速（按倍率）/ 固定（0） ----
  function clockTick(now) {
    if (flowSpeed <= 0) return;
    clockRaf = window.requestAnimationFrame(clockTick);
    if (!clockLastTick) clockLastTick = now;
    const dt = Math.min(0.2, Math.max(0, (now - clockLastTick) / 1000));
    clockLastTick = now;
    sceneMs += dt * flowSpeed * 1000;
    runtimeFlow.sceneMs = sceneMs;
    const date = new Date(sceneMs);
    syncClockUI(date);
    onChange(sceneMs);
  }

  // 只改变时间流速，不动 sceneMs：实时 / 加速之间切换时场景时间连续不回跳
  function setFlowSpeed(speed) {
    const wasRunning = flowSpeed > 0;
    flowSpeed = Math.max(0, Number(speed) || 0);
    if (flowSpeed > 0 && !clockRaf) {
      clockLastTick = 0;
      clockRaf = window.requestAnimationFrame(clockTick);
    } else if (flowSpeed <= 0 && clockRaf) {
      window.cancelAnimationFrame(clockRaf);
      clockRaf = 0;
    }
    syncModeButtons();
    if (onFlowStateChange) onFlowStateChange(flowSpeed > 1);
    if (!wasRunning && flowSpeed > 0) onChange(sceneMs);
    persist();
  }

  liveButton.addEventListener('click', () => {
    setFlowSpeed(1);
  });
  accelButton.addEventListener('click', () => {
    setFlowSpeed(accelSpeed());
  });
  for (const button of speedButtons) {
    button.addEventListener('click', () => {
      const n = Number(button.dataset.speed);
      playSpeed = [1, 2, 4].includes(n) ? n : 1;
      if (flowSpeed > 1) setFlowSpeed(accelSpeed());
      else syncFromState();
      persist();
    });
  }
  nowButton.addEventListener('click', () => {
    // 「此刻」是唯一跳回系统真实日期与时刻的入口
    const now = new Date();
    sceneMs = now.getTime();
    currentDate = todayDateText();
    setFlowSpeed(1);
    syncClockUI(now);
    onDateChange('');
    onChange(sceneMs);
    persist();
  });

  for (const button of seasonButtons) {
    button.addEventListener('click', () => {
      const value = button.dataset.season;
      state.season = normalize('season', value);
      // 春 / 夏 / 秋 / 冬：日期跳到对应节气（春分 / 夏至 / 秋分 / 冬至）当天，时分秒保持不变
      if (value !== 'auto' && onSeasonSelect) {
        const dateText = onSeasonSelect(value);
        if (dateText) {
          const d = new Date(sceneMs);
          sceneMs = makeClockMs(dateText, d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60);
          syncClockUI(new Date(sceneMs));
        }
      }
      syncFromState();
      onChange(sceneMs);
      persist();
    });
  }
  controls.time.addEventListener('input', () => {
    setFixedClock(Number(controls.time.value));
  });
  for (const button of root.querySelectorAll('[data-preset]')) {
    button.addEventListener('click', () => {
      setFixedClock(Number(button.dataset.preset));
    });
  }
  controls.date.addEventListener('change', () => {
    // 清空即回落到今天（保持输入框始终有具体日期），切换日期时保留当前时分秒
    currentDate = controls.date.value || todayDateText();
    const d = new Date(sceneMs);
    sceneMs = makeClockMs(currentDate, d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60);
    syncClockUI(new Date(sceneMs));
    onDateChange(currentDate);
    onChange(sceneMs);
    persist();
  });
  controls.latitude.addEventListener('input', () => {
    state.latitude = normalize('latitude', controls.latitude.value);
    valueOf('latitude').textContent = `${state.latitude}°`;
    persist();
  });
  controls.latitude.addEventListener('change', onChange);
  controls.longitude.addEventListener('input', () => {
    state.longitude = normalize('longitude', controls.longitude.value);
    valueOf('longitude').textContent = `${state.longitude}°`;
    persist();
  });
  controls.longitude.addEventListener('change', onChange);

  $('[data-role="reset"]').addEventListener('click', () => {
    setFlowSpeed(0);
    playSpeed = 1;
    Object.assign(state, defaults);
    currentDate = todayDateText();
    sceneMs = Date.now();
    setFlowSpeed(1);
    syncFromState();
    onDateChange('');
    onChange(sceneMs);
    persist();
  });
  $('[data-role="close"]').addEventListener('click', () => close());

  let lastReadoutHtml = '';
  function renderReadout() {
    if (!getReadout || !root.classList.contains('open')) return;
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

  function open() {
    root.classList.add('open');
    document.body.classList.add('debug-open');
    setFlowSpeed(flowSpeed);
    syncFromState();
    renderReadout();
  }
  function close() {
    // 收起面板只收起 UI：保持当前时间流速（含倍速与固定时刻）和场景时刻不变
    root.classList.remove('open');
    document.body.classList.remove('debug-open');
    persist();
  }

  // WE 属性面板改动时同步界面与存储，不重置已选择的时间流速
  function syncFromWE() {
    syncFromState();
    persist();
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
    sync: syncFromWE,
    destroy() {
      persist();
      runtimeFlow.pausedAt = Date.now();
      if (clockRaf) {
        window.cancelAnimationFrame(clockRaf);
        clockRaf = 0;
      }
      flowSpeed = 0;
      if (onFlowStateChange) onFlowStateChange(false);
      window.clearInterval(timer);
      document.body.classList.remove('debug-open');
      root.remove();
      // 关闭「显示调试」后交还 WE 属性控制的时间逻辑
      onChange(null);
    },
  };
}
