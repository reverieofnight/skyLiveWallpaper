// Wallpaper Engine 属性桥：把 WE 属性面板与通用属性的取值规范化后交给应用外壳
// 本模块只负责"取值 + 校验 + 归一化"，不含任何渲染逻辑。
// 监听器在模块被加载时就同步装好：WE 会在页面加载后立刻回调 applyUserProperties，
// 晚装就会丢掉初始值。普通浏览器（非 WE 环境）下装上监听器同样没有副作用。

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const FLOW_MODES = ['live', 'accel', 'fixed'];
// 加速倍率的合法档位，与 public/project.json 的选项一致
const PLAY_SPEEDS = [1, 2, 4];

// 数值属性的取值范围，与 public/project.json 里的滑块区间保持一致
const NUMBER_RANGES = {
  latitude: [-90, 90],
  longitude: [-180, 180],
  playSpeed: [1, 4],
  cloudCoverage: [0, 1],
  cloudAltitude: [0.8, 3],
  viewYaw: [0, 360],
  viewScale: [0.5, 2],
};

// 属性默认值：WE 首次回调到达之前先用这些值起跑
const DEFAULT_VALUES = {
  date: '',
  effectTime: '13:30',
  flowMode: 'live',
  playSpeed: 1,
  latitude: 35,
  longitude: 120,
  cloudCoverage: 0.45,
  cloudAltitude: 1.6,
  viewYaw: 180,
  viewScale: 1.15,
  debug: false,
};

const PROPERTY_NAMES = Object.keys(DEFAULT_VALUES);

// WE「性能 → FPS」：范围 5..240，未收到上报时按 30 处理
const FPS_MIN = 5;
const FPS_MAX = 240;
const FPS_DEFAULT = 30;

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

// 数值属性：Number 转换 + 范围钳制 + 非法值回退默认值
function normalizeNumber(name, raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const range = NUMBER_RANGES[name];
  const clamped = range ? clampNumber(n, range[0], range[1]) : n;
  // 加速倍率只有 1 / 2 / 4 三档：非法值就近吸附，
  // 不能直接放行 3 —— 那样 WE 属性面板与调试台会显示不同的档位
  if (name === 'playSpeed') {
    return PLAY_SPEEDS.reduce((best, v) => (
      Math.abs(v - clamped) < Math.abs(best - clamped) ? v : best
    ), PLAY_SPEEDS[0]);
  }
  return clamped;
}

// 单项属性的归一化：任何非法输入都回退到给定默认值，绝不把脏值透传给渲染层
function normalizeValue(name, raw, fallback) {
  switch (name) {
    case 'debug':
      return raw === true || raw === 'true';
    case 'flowMode':
      return FLOW_MODES.indexOf(raw) >= 0 ? raw : fallback;
    case 'date': {
      const text = String(raw === null || raw === undefined ? '' : raw).trim();
      return DATE_PATTERN.test(text) ? text : fallback;
    }
    case 'effectTime': {
      const text = String(raw === null || raw === undefined ? '' : raw).trim();
      return TIME_PATTERN.test(text) ? text : fallback;
    }
    default:
      return normalizeNumber(name, raw, fallback);
  }
}

// WE 属性的取值有两种形态：{ value: xxx } 与裸值，统一在这里剥壳
function unwrapProperty(entry) {
  if (entry && typeof entry === 'object' && 'value' in entry) return entry.value;
  return entry;
}

// 模块级状态：监听器只装一次，具体的桥实例通过 activeBridge 接管回调
let listenerInstalled = false;
let activeBridge = null;
let pendingUserProperties = null;
let pendingGeneralProperties = null;
let weDetected = false;

function installListener() {
  if (listenerInstalled || typeof window === 'undefined') return;
  listenerInstalled = true;
  window.wallpaperPropertyListener = {
    // 用户属性：逐项归一化后写入 values 并回调 onChange
    applyUserProperties(properties) {
      weDetected = true;
      if (activeBridge) {
        activeBridge.handleUserProperties(properties);
      } else {
        // 桥还没建好（极少见）：先存下来，建桥时补一次
        pendingUserProperties = properties;
      }
    },
    // 通用属性：目前只用「性能 → FPS」
    applyGeneralProperties(properties) {
      weDetected = true;
      if (activeBridge) {
        activeBridge.handleGeneralProperties(properties);
      } else {
        pendingGeneralProperties = properties;
      }
    },
  };
}

installListener();

export function createWeBridge(options) {
  const opts = options || {};
  const onChange = typeof opts.onChange === 'function' ? opts.onChange : null;
  const onGeneral = typeof opts.onGeneral === 'function' ? opts.onGeneral : null;

  // 值表就是调用方给的那个对象：就地归一化写入，调用方持有的引用始终是最新值
  const values = opts.values && typeof opts.values === 'object' ? opts.values : {};
  for (const name of PROPERTY_NAMES) {
    if (values[name] === undefined) {
      values[name] = DEFAULT_VALUES[name];
    } else {
      values[name] = normalizeValue(name, values[name], DEFAULT_VALUES[name]);
    }
  }

  let fps = FPS_DEFAULT;

  function handleUserProperties(properties) {
    if (!properties || typeof properties !== 'object') return;
    for (const name of PROPERTY_NAMES) {
      const entry = properties[name];
      if (entry === undefined || entry === null) continue;
      const raw = unwrapProperty(entry);
      const next = normalizeValue(name, raw, values[name]);
      values[name] = next;
      if (onChange) onChange(name, next, values);
    }
  }

  function handleGeneralProperties(properties) {
    if (!properties || typeof properties !== 'object') return;
    if (properties.fps !== undefined && properties.fps !== null) {
      const n = Number(properties.fps);
      if (Number.isFinite(n) && n > 0) {
        fps = clampNumber(Math.round(n), FPS_MIN, FPS_MAX);
      }
    }
    // 上报钳制后的 fps，调用方可直接用于限帧
    if (onGeneral) onGeneral(Object.assign({}, properties, { fps: fps }));
  }

  // 主动写入某个属性（同样走归一化），供应用内部同步用
  function set(name, value) {
    if (PROPERTY_NAMES.indexOf(name) < 0) return undefined;
    const next = normalizeValue(name, value, values[name]);
    values[name] = next;
    if (onChange) onChange(name, next, values);
    return next;
  }

  const bridge = {
    handleUserProperties: handleUserProperties,
    handleGeneralProperties: handleGeneralProperties,
    detected: () => weDetected,
    values: values,
    set: set,
    getFps: () => fps,
  };

  installListener();
  activeBridge = bridge;

  // 补上桥创建之前收到的回调
  if (pendingUserProperties) {
    const properties = pendingUserProperties;
    pendingUserProperties = null;
    handleUserProperties(properties);
  }
  if (pendingGeneralProperties) {
    const properties = pendingGeneralProperties;
    pendingGeneralProperties = null;
    handleGeneralProperties(properties);
  }

  return bridge;
}
