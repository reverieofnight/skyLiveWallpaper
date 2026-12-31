// 晴天天空背景：在天气画布最底层绘制一层不透明实时天空，作为壁纸的底层背景，
// 让太阳、月亮与真实亮星处于一个物理可信的天空环境中；远山湖景前景剪影层覆盖在画布之上。
//
// 渲染思路参考天文模拟 / 物理天空的通行做法：
//   · 大气散射采用 Preetham 解析天空模型（Rayleigh + Mie 散射 + 臭氧吸收 + 空气透视），
//     由太阳真实高度 / 方位直接驱动：太阳周围自然泛白、地平线自然泛白、日落自动转为金橙、
//     天顶随太阳高度自动加深，无需手工堆叠渐变；
//   · 太阳本体是 HDR 发光圆盘（临边昏暗 + 大气消光），与天空一起经电影级高光滚降（ACES）与曝光后输出，
//     过曝区域自然溢出为白热核心、太阳贴地时自然被大气染成橙红；
//   · 高空云层为投影在弧形云层壳上的体积感薄云：低频宏噪声定形 + 多阶细噪声勾边 + 羽化丝缕 +
//     朝太阳方向自阴影 + 双叶 Henyey-Greenstein 前向散射 + Beer-Powder；
//   · 云噪声使用启动时烘焙的 256×256 可平铺梯度噪声纹理（带 mipmap），避免逐像素程序噪声开销。
//   · 深夜 / 晨昏前段仍沿用原有深蓝天顶、暖橙暮光与维纳斯带渐变，与物理天空平滑衔接。
// 始终作为壁纸底层绘制；WebGL 不可用时由静态底图降级。

const SKY_VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

// ---------------------------------------------------------------------------
// 可平铺梯度噪声纹理（32×32 格，每格 8 像素）：算法与 Three.js Sky 的烘焙噪声一致
// ---------------------------------------------------------------------------
const NOISE_SIZE = 256;
const NOISE_CELLS = 32;
const NOISE_PX_PER_CELL = NOISE_SIZE / NOISE_CELLS;

function hashGrad(ix, iy) {
  const x = ((ix % NOISE_CELLS) + NOISE_CELLS) % NOISE_CELLS;
  const y = ((iy % NOISE_CELLS) + NOISE_CELLS) % NOISE_CELLS;
  let px = (x * 0.1031) % 1;
  let py = (y * 0.1030) % 1;
  let pz = (y * 0.0973) % 1;
  const d = px * (py + 33.33) + py * (pz + 33.33) + pz * (px + 33.33);
  px += d;
  py += d;
  pz += d;
  const gx = (((px + py) * pz) % 1) * 2 - 1;
  const gy = (((py + pz) * px) % 1) * 2 - 1;
  return [gx, gy];
}

function buildNoiseData() {
  const data = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 4);
  const grads = new Array(NOISE_CELLS * NOISE_CELLS);
  for (let j = 0; j < NOISE_CELLS; j++) {
    for (let i = 0; i < NOISE_CELLS; i++) {
      grads[j * NOISE_CELLS + i] = hashGrad(i, j);
    }
  }
  const getGrad = (i, j) => grads[(((j % NOISE_CELLS) + NOISE_CELLS) % NOISE_CELLS) * NOISE_CELLS + (((i % NOISE_CELLS) + NOISE_CELLS) % NOISE_CELLS)];
  for (let y = 0; y < NOISE_SIZE; y++) {
    const fy0 = y / NOISE_PX_PER_CELL;
    const j = Math.floor(fy0);
    const fy = fy0 - j;
    const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    for (let x = 0; x < NOISE_SIZE; x++) {
      const fx0 = x / NOISE_PX_PER_CELL;
      const i = Math.floor(fx0);
      const fx = fx0 - i;
      const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
      const g00 = getGrad(i, j);
      const g10 = getGrad(i + 1, j);
      const g01 = getGrad(i, j + 1);
      const g11 = getGrad(i + 1, j + 1);
      const n00 = g00[0] * fx + g00[1] * fy;
      const n10 = g10[0] * (fx - 1) + g10[1] * fy;
      const n01 = g01[0] * fx + g01[1] * (fy - 1);
      const n11 = g11[0] * (fx - 1) + g11[1] * (fy - 1);
      const a = n00 + (n10 - n00) * ux;
      const b = n01 + (n11 - n01) * ux;
      let v = (a + (b - a) * uy) * 1.6;
      v = Math.max(-1, Math.min(1, v));
      const o = (y * NOISE_SIZE + x) * 4;
      const enc = Math.round((v * 0.5 + 0.5) * 255);
      data[o] = enc;
      data[o + 1] = enc;
      data[o + 2] = enc;
      data[o + 3] = 255;
    }
  }
  return data;
}

const SKY_FRAG_SRC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v_uv;
uniform vec2 u_res;        // 画布像素尺寸
uniform float u_moonAlt;   // 月亮视高度角（度）
uniform float u_moonAzOff; // 月亮方位角相对视窗朝向的偏移（度，右为正）
uniform float u_moonLight; // 月光强度 0~1（照面率 × 大气消光 × 是否在地平线以上）
uniform float u_sunAlt;    // 太阳视高度角（度）
uniform float u_sunAzOff;  // 太阳方位角相对视窗朝向的偏移（度，右为正）
uniform float u_season;    // 0 春，1 夏，2 秋，3 冬
uniform float u_time;      // 云层漂移时间（秒）
uniform float u_sunVis;    // 太阳光效淡入淡出（0~1，太阳是否作为光源出现在画面中）
uniform float u_bright;    // 太阳亮度倍率（面板亮度滑块）
uniform float u_yBase;     // 屏幕 y 重映射：screenY = u_yBase + u_yScale * canonicalY（地平线对齐前景剪影最高山脊）
uniform float u_yScale;
uniform sampler2D u_noise; // 可平铺梯度噪声（32×32 格）
uniform sampler2D u_ridge; // 256×1 前景山脊高度曲线（R 通道：自画布底部起的屏幕高度）

const float VIEW_SCALE = 0.8;
const float PI = 3.141592653589793;
const float TWO_PI = 6.2831853;
const float NOISE_CELLS = 32.0;

// ---- Preetham 大气散射常量（与 Three.js Sky / Preetham 论文一致） ----
const vec3 totalRayleigh = vec3( 5.804542996261093E-6, 1.3562911419845635E-5, 3.0265902468824876E-5 );
const float MieConst = 4.0790479543861094E14;
const float cutoffAngle = 1.6110731556870734;
const float steepness = 1.5;
const float EE = 1000.0;
const float ozoneExtinction = 0.016;
const float rayleighZenithLength = 8.4E3;
const float mieZenithLength = 1.25E3;
const float sunAngularRadius = 0.009308389071322325;
const float THREE_OVER_SIXTEENPI = 0.05968310365946075;
const float ONE_OVER_FOURPI = 0.07957747154594767;

float sunIntensity( float zenithAngleCos ) {
  zenithAngleCos = clamp( zenithAngleCos, -1.0, 1.0 );
  return EE * max( 0.0, 1.0 - exp( -( ( cutoffAngle - acos( zenithAngleCos ) ) / steepness ) ) );
}
float totalMie( float T ) {
  float c = ( 0.2 * T ) * 10E-18;
  return 0.434 * c * MieConst;
}
float rayleighPhase( float cosTheta ) {
  return THREE_OVER_SIXTEENPI * ( 1.0 + cosTheta * cosTheta );
}
vec3 hgPhase( float cosTheta, vec3 g ) {
  vec3 g2 = g * g;
  vec3 invSqrt = inversesqrt( max( vec3( 1e-4 ), 1.0 - 2.0 * g * cosTheta + g2 ) );
  return ONE_OVER_FOURPI * ( 1.0 - g2 ) * ( invSqrt * invSqrt * invSqrt );
}
vec3 acesToneMap( vec3 x ) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp( ( x * ( a * x + b ) ) / ( x * ( c * x + d ) + e ), 0.0, 1.0 );
}

// ---- 云噪声（纹理采样） ----
float gnoise( vec2 p ) {
  return texture2D( u_noise, p / NOISE_CELLS ).r * 2.0 - 1.0;
}
vec2 nextOctave( vec2 p, float drift ) {
  return vec2( p.x * 0.8 + p.y * 0.6, p.y * 0.8 - p.x * 0.6 ) * 2.08 + drift;
}
float cloudShadow( vec2 uv, float drift ) {
  vec2 p = uv * 600.0;
  float base = 0.58 * gnoise( p );
  p = nextOctave( p, drift );
  base += 0.32 * gnoise( p );
  return base * 0.72 + 0.5;
}

// ---- 深夜 / 晨昏备用渐变（物理模型在太阳低于地平线后能量趋近 0，此段沿用原有暮光配色） ----
float hash2( vec2 p ) {
  return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 );
}
float vnoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  float a = hash2( i );
  float b = hash2( i + vec2( 1.0, 0.0 ) );
  float c = hash2( i + vec2( 0.0, 1.0 ) );
  float d = hash2( i + vec2( 1.0, 1.0 ) );
  return mix( mix( a, b, f.x ), mix( c, d, f.x ), f.y );
}

void main() {
  float aspect = u_res.x / max( u_res.y, 1.0 );
  // 前景山脊在当前屏幕横坐标处的高度（自底 0~1）；地平线辉光与日盘消失都沿这条起伏曲线，
  // 而不是一条水平直线，使太阳真正沉入山脊而非在半空截断
  float ridge = texture2D( u_ridge, vec2( v_uv.x, 0.5 ) ).r;
  float aboveRidge = v_uv.y - ridge;
  float ridgeUp = clamp( aboveRidge / 0.30, 0.0, 1.0 );

  // 反算当前像素对应的天穹方向（与 skyView.js 的球极投影互为逆变换）
  // 先按 u_yBase / u_yScale 还原到 canonical 画布坐标：x、y 使用同一缩放（保角），地平线（v=0）落在前景剪影最高山脊处
  float u = ( ( ( v_uv.x - 0.5 ) / u_yScale ) * aspect ) / VIEW_SCALE;
  float v = ( ( v_uv.y - u_yBase ) / u_yScale ) / VIEW_SCALE;
  float r2 = u * u + v * v;
  float inv = 1.0 / ( 1.0 + r2 );
  float along = ( 1.0 - r2 ) * inv;
  float right = 2.0 * u * inv;
  float up = clamp( 2.0 * v * inv, -1.0, 1.0 );
  vec3 dir = normalize( vec3( right, up, along ) ); // x 右，y 天顶，z 前

  // 太阳方向（相机坐标系：右 / 天顶 / 前）
  float sa = radians( u_sunAlt );
  float dAz = radians( u_sunAzOff );
  vec3 sunDir = normalize( vec3( cos( sa ) * sin( dAz ), sin( sa ), cos( sa ) * cos( dAz ) ) );
  float cosAng = dot( dir, sunDir );

  // 月亮方向（相机坐标系：右 / 天顶 / 前）：夜间云层靠月光与城镇光污染照亮
  float ma = radians( u_moonAlt );
  float mAz = radians( u_moonAzOff );
  vec3 moonDir = normalize( vec3( cos( ma ) * sin( mAz ), sin( ma ), cos( ma ) * cos( mAz ) ) );

  // ---- 季节参数：浑浊度 / 瑞利强度 / Mie 系数 / 云量 ----
  float turbidity;
  float rayleigh;
  float mieCoefficient;
  float cloudCoverage;
  float cloudDensity;
  float cloudElevation;
  if ( u_season < 0.5 ) {
    turbidity = 2.8; rayleigh = 3.00; mieCoefficient = 0.0022;
    cloudCoverage = 0.27; cloudDensity = 0.32; cloudElevation = 0.52;
  } else if ( u_season < 1.5 ) {
    turbidity = 2.4; rayleigh = 3.50; mieCoefficient = 0.0016;
    cloudCoverage = 0.25; cloudDensity = 0.30; cloudElevation = 0.50;
  } else if ( u_season < 2.5 ) {
    turbidity = 3.0; rayleigh = 2.90; mieCoefficient = 0.0023;
    cloudCoverage = 0.24; cloudDensity = 0.32; cloudElevation = 0.54;
  } else {
    turbidity = 2.2; rayleigh = 2.50; mieCoefficient = 0.0020;
    cloudCoverage = 0.18; cloudDensity = 0.30; cloudElevation = 0.48;
  }
  float mieDirectionalG = 0.82;
  vec3 mieColor = vec3( 0.451084, 0.681483, 1.0 );
  vec3 mieAlbedo = vec3( 1.0 );
  vec3 absorptionColor = vec3( 0.3125, 1.0, 0.04375 );
  float sunSize = 3.6;

  // ---- Preetham 大气散射 ----
  vec3 vSunE = sunIntensity( sunDir.y ) * exp( -( ozoneExtinction ) * absorptionColor / sqrt( max( 0.0, sunDir.y ) * max( 0.0, sunDir.y ) + 0.004 ) );
  float sunfade = 1.0 - clamp( 1.0 - exp( sunDir.y ), 0.0, 1.0 );
  float rayleighCoefficient = max( 0.0, rayleigh - ( 1.0 - sunfade ) );
  vec3 betaR = totalRayleigh * rayleighCoefficient;
  vec3 betaMExt = totalMie( turbidity ) * mieCoefficient * mieColor;
  vec3 betaM = betaMExt * mieAlbedo;
  float sunCloudCos = max( 0.0, sunDir.y + 0.03 );
  float sunCloudAirMass = 2.0 / ( sunCloudCos + sqrt( sunCloudCos * sunCloudCos + 0.012 ) );
  vec3 vSunFex = exp( -( ( betaR * 4600.0 + betaMExt * 190.0 ) * sunCloudAirMass ) );

  vec3 direction = dir;
  // 空气透视光学路径：Kasten-Young 拟合
  float cosZenith = max( 0.0, direction.y );
  float inverse = 1.0 / ( cosZenith + 0.02739 / ( 1.0 + cosZenith * ( 18.6 + 26.0 * cosZenith ) ) );
  float sR = rayleighZenithLength * inverse;
  float sM = mieZenithLength * inverse;
  vec3 Fex = exp( -( betaR * sR + betaMExt * sM ) );

  float cosTheta = dot( direction, sunDir );
  float horizonMask = smoothstep( -0.02, 0.05, aboveRidge );
  float rPhase = rayleighPhase( ( cosTheta * horizonMask ) * 0.5 + 0.5 );
  vec3 betaRTheta = betaR * rPhase;
  vec3 g = clamp( vec3( mieDirectionalG ), -0.99, 0.99 );
  vec3 mPhase = hgPhase( cosTheta, g ) * smoothstep( -0.02, 0.04, aboveRidge );
  vec3 betaMTheta = betaM * mPhase;
  vec3 betaScatOverExt = ( betaRTheta + betaMTheta ) / ( betaR + betaMExt );
  vec3 LinBase = max( vec3( 0.0 ), vSunE * betaScatOverExt * ( 1.0 - Fex ) );
  vec3 Lin = LinBase * sqrt( LinBase );
  float sunHorizon = clamp( 1.0 - sunDir.y, 0.0, 1.0 );
  float sunHorizon2 = sunHorizon * sunHorizon;
  Lin *= mix( vec3( 1.0 ), sqrt( max( vec3( 0.0 ), vSunE * betaScatOverExt * Fex ) ), sunHorizon2 * sunHorizon2 * sunHorizon );
  vec3 L0 = vec3( 0.1 ) * Fex;

  // 太阳圆盘：在太阳局部切平面上计算角偏移，低空按大气折射压扁（纵向约 0.84 倍）；
  // 光球临边昏暗（线性律，逐通道），过曝后经 ACES 自然成为白热核心
  float sunRadius = sunAngularRadius * sunSize;
  vec3 sunRight = normalize( cross( vec3( 0.0, 1.0, 0.0 ), sunDir ) + vec3( 1e-4, 0.0, 0.0 ) );
  vec3 sunUp = cross( sunDir, sunRight );
  float oX = dot( direction, sunRight );
  float oY = dot( direction, sunUp );
  float sunFlatten = 1.0 - 0.16 * ( 1.0 - smoothstep( 0.0, 3.2, max( u_sunAlt, 0.0 ) ) );
  float flatY = oY / sunFlatten;
  float mu2 = clamp( 1.0 - ( oX * oX + flatY * flatY ) / ( sunRadius * sunRadius ), 0.0, 1.0 );
  float mu = sqrt( mu2 );
  vec3 sundisc = smoothstep( 0.0, 0.28, mu2 ) * ( vec3( 0.561, 0.479, 0.3568 ) + vec3( 0.6585, 0.7815, 0.9648 ) * mu )
    * smoothstep( -0.004, 0.004, aboveRidge );
  // 只保留太阳所在一侧的方向：球极投影对跖点（-sunDir）在切平面上的投影同样是 0，不加这层会画出第二个太阳
  sundisc *= smoothstep( 0.0, 0.5, cosAng );
  // 日盘能量：物理天空的太阳能量在地平线以下会迅速塌陷（那是散射模型的性质，不是日盘本身的），
  // 直接套到日盘上会让太阳在山脊之上凭空消失。日盘改用地平线能量并缓慢衰减，
  // 日盘何时消失完全交给前景山脊的遮挡范围决定（u_sunVis 由主线程按山脊遮挡计算）
  float discZenith = max( sunDir.y, 0.0 );
  vec3 discSunE = sunIntensity( discZenith )
    * exp( -( ozoneExtinction ) * absorptionColor / sqrt( max( 0.0, sunDir.y ) * max( 0.0, sunDir.y ) + 0.004 ) )
    * exp( -0.05 * max( 0.0, -u_sunAlt ) );
  vec3 sundiscColor = ( 760.0 * sundisc ) * min( discSunE * Fex, 80.0 ) * u_sunVis * mix( 0.35, 1.35, clamp( u_bright, 0.0, 2.0 ) );

  vec3 skyInscatter = Lin * 0.04 + vec3( 0.0, 0.0003, 0.00075 );
  // 镜头/大气前向眩光：让过曝太阳周围形成柔和的泛光过渡（与 Mie 散射叠加，低空收敛）
  float cpos = max( cosAng, 0.0 );
  // 眩光收紧成紧凑的近太阳辉光：原来的宽瓣（cos^5，半宽约 60°）会把三分之一天空糊成白纱
  float glare = 0.16 * pow( cpos, 42.0 ) + 0.035 * pow( cpos, 9.0 );
  // 眩光跟随日盘沉入山脊：日盘在地平线以下仍露在山脊上时，周围辉光不应先于日盘消失
  skyInscatter += vec3( 1.0, 0.965, 0.90 ) * glare * u_sunVis * smoothstep( -10.0, 1.0, u_sunAlt );
  // 日盘周围的大气光晕：托住日盘边缘，避免出现"硬边白片贴在天上"
  float bloom = exp( -pow( max( 0.0, 1.0 - cpos ) * 90.0, 2.0 ) );
  skyInscatter += vec3( 1.0, 0.96, 0.90 ) * bloom * u_sunVis * min( vSunE * 0.0022, 2.4 ) * smoothstep( -8.0, 2.0, u_sunAlt );
  vec3 texColor = skyInscatter + L0 * 0.04 + sundiscColor;
  // 夜间云层：太阳落到地平线以下后物理天空被暮色 / 夜空渐变整体替换，白天那片云随之消失；
  // 这里保留云的形状与厚度（alpha / 厚度 / 命中高度），供夜晚用月光与城镇光污染重新照亮
  float cloudAlpha = 0.0;
  float cloudField = 0.0;
  float cloudHeight = 0.0;

  // ---- 高空薄云：弧形云层壳 + 宏/细多阶噪声 + 透视投影 + 自阴影 + 双叶 HG 散射 ----
  if ( direction.y > 0.0 && cloudCoverage > 0.0 ) {
    float elevation = mix( 1.0, 0.1, cloudElevation );
    float slabThickness = 0.26 * mix( 0.45, 1.0, smoothstep( 0.02, 0.20, direction.y ) );
    float shellBase = 2.0 / ( sqrt( direction.y * direction.y + 0.015 ) + direction.y );
    float shellTop = 2.0 * ( 1.0 + slabThickness ) / ( sqrt( direction.y * direction.y + 0.015 * ( 1.0 + slabThickness ) ) + direction.y );
    float cloudScale = 0.0018;
    // 云的风漂移速度：约 8 分钟横扫 115° 视场（高空卷云的真实量级，
    // 原来 0.000016 约需 40 分钟，画面近乎静止）；加速预览时再乘以云层时间倍率
    float cloudSpeed = 0.000048;
    // 云量随时间缓慢起伏：云聚（覆盖度上升、云层变厚）与云散（覆盖度下降、云层变薄）交替出现，
    // 周期约 9~20 分钟；加速预览时随云层时间同步加快，于是能看到云成片聚拢再散开
    float gatherWave = clamp( 0.5 + 0.5 * sin( u_time * 0.0121 + u_season * 1.3 ) * 0.62
                                 + 0.25 * sin( u_time * 0.0052 + 0.7 ), 0.0, 1.0 );
    // 夜间云量更多：入夜后地面辐射冷却常伴低云生成（真实的夜间天空常有云层而非空无一物），
    // 夜间权重与「太阳沉到山脊以下」同步，过渡连续
    float nightBoost = 1.0 + 0.5 * ( 1.0 - smoothstep( -0.10, 0.03, sunDir.y ) );
    float coverage = clamp( cloudCoverage * mix( 0.5, 1.55, gatherWave ) * nightBoost, 0.0, 0.72 );
    // 每个季节使用不同的云层相位，避免四季共用同一朵云（春季单独偏移，避开太阳旁的碎云）
    vec2 seasonShift = vec2( u_season * 0.173, u_season * 0.117 ) + vec2( 0.13, 0.07 ) * clamp( 1.0 - u_season, 0.0, 1.0 );
    vec2 driftUV = vec2( u_time * cloudSpeed ) + seasonShift;
    vec2 uvBase = direction.xz * ( shellBase / elevation ) * cloudScale + driftUV;
    vec2 uvTop = direction.xz * ( shellTop / elevation ) * cloudScale + driftUV + vec2( 0.75, 0.3 ) * cloudScale;

    float evolve = u_time * cloudSpeed * 200.0;
    // 云场随时间缓慢形变：低频域扭曲让云团自身生灭、拉伸与断裂，而不是整块贴图平移
    vec2 warpVec = vec2(
      gnoise( uvBase * 26.0 + vec2( u_time * 0.00021, 0.0 ) ),
      gnoise( uvBase * 26.0 + vec2( 5.2, u_time * 0.00017 ) )
    );
    float covEnv = coverage * ( 1.0 - coverage );
    float minThreshold = 1.0 - min( 1.0, coverage + covEnv * 0.75 );

    vec2 pBase = uvBase * 600.0 + warpVec * 1.6;
    float macroBase = 0.55 * gnoise( pBase );
    pBase = nextOctave( pBase, evolve );
    macroBase = ( macroBase + 0.275 * gnoise( pBase ) ) * 0.72 + 0.5;

    if ( macroBase + 0.34 > minThreshold ) {
      float weather = covEnv > 0.005 ? vnoise( ( uvBase + uvTop ) * 75.0 + vec2( 2.1, 1.3 ) ) : 0.0;
      float localCov = clamp( coverage + weather * covEnv * 0.65, 0.0, 1.0 );
      float threshold = 1.0 - localCov;
      if ( localCov > 0.005 && macroBase + 0.34 > threshold ) {
        vec2 pTop = uvTop * 600.0 + warpVec * 1.6;
        float macroTop = 0.55 * gnoise( pTop );
        pTop = nextOctave( pTop, evolve );
        macroTop = ( macroTop + 0.275 * gnoise( pTop ) ) * 0.72 + 0.5;
        if ( max( macroBase, macroTop ) + 0.24 > threshold ) {
          float baseHit = smoothstep( threshold - 0.12, threshold + 0.18, macroBase );
          float slopeDiff = macroTop - macroBase;
          float hPeak = clamp( 0.5 + 0.45 * slopeDiff / ( abs( slopeDiff ) + 0.12 ), 0.15, 0.82 );
          float hProbe = mix( hPeak, 0.18, baseHit * 0.80 );
          vec2 pHit = nextOctave( mix( pBase, pTop, hProbe ), evolve );
          float n3 = gnoise( pHit );
          pHit = nextOctave( pHit, evolve );
          float n4 = gnoise( pHit );
          float detailFade = smoothstep( 0.025, 0.24, direction.y );
          float micro = 0.0;
          float midMax = max( macroBase, macroTop ) + 0.12 * n3 + 0.06 * n4 * detailFade;
          if ( detailFade > 0.01 && midMax + 0.10 > threshold ) {
            pHit = nextOctave( pHit, evolve );
            float n5 = gnoise( pHit );
            vec2 ep = vec2( pHit.x * 0.8 + pHit.y * 0.6, pHit.y * 0.8 - pHit.x * 0.6 ) * 2.15 - evolve * 0.7;
            float n6 = gnoise( ep );
            float wispy = 0.65 * n5 + 0.35 * n6;
            float billow = ( 0.66 * abs( n5 ) + 0.34 * abs( n6 ) - 0.46 ) * 1.45;
            float bodyMask = smoothstep( threshold - 0.01, threshold + 0.15, midMax );
            micro = mix( wispy * 0.09, billow * 0.16, bodyMask );
          }
          float sculpt = 0.18 * n3 + ( 0.10 * n4 + micro * 1.3 ) * detailFade;
          float fieldBase = clamp( macroBase + sculpt * mix( 0.90, 0.60, clamp( macroBase, 0.0, 1.0 ) ), 0.0, 1.0 );
          float fieldTop = clamp( macroTop + sculpt * mix( 1.20, 0.80, clamp( macroTop, 0.0, 1.0 ) ), 0.0, 1.0 );
          if ( max( fieldBase, fieldTop ) > threshold ) {
            // 竖向密度坡度：原来很窄（≈0.22），云的轮廓因此像剪纸；放宽后边缘变成柔和过渡
            float depthNorm = max( 0.34, 1.35 - threshold * 1.20 );
            float pathStretch = 1.0 / max( direction.y, 0.28 );
            float stepSigma = cloudDensity * ( 32.0 / 4.0 ) * mix( 1.0, pathStretch, 0.55 );
            float vis = 1.0;
            float densitySum = 0.0;
            float accumH = 0.0;
            float accumTower = 0.0;
            float accumField = 0.0;
            for ( int i = 0; i < 4; i ++ ) {
              float h = ( float( i ) + 0.5 ) * 0.25;
              float colNoise = mix( fieldBase, fieldTop, h );
              float colClamped = clamp( ( colNoise - threshold ) / depthNorm, 0.0, 1.0 );
              float towerHeight = ( 2.25 * colClamped ) / ( 1.0 + 1.25 * colClamped );
              // 云底渐入：4 步积分下原来一步就满密度 → 云底平直如剪纸
              float baseShape = smoothstep( 0.0, 0.30, h );
              float crownCap = smoothstep( 0.0, 0.45, towerHeight - h + 0.05 );
              float localDensity = colClamped * ( 0.72 + 0.95 * baseShape ) * crownCap;
              float x = localDensity * stepSigma;
              float stepTrans = 1.0 / ( 1.0 + x + 0.5 * x * x );
              float w = vis * ( 1.0 - stepTrans );
              accumH += w * h;
              accumTower += w * towerHeight;
              accumField += w * colNoise;
              vis *= stepTrans;
              densitySum += localDensity;
            }
            float horizonFade = smoothstep( 0.0, 0.035 + 0.05 * cloudElevation, direction.y );
            // 外轮廓软化：外层门限原本是硬等值线（云的边缘像撕下来的纸片），
            // 改为按宏观噪声与门限的距离平滑淡入
            float silhouette = mix( 0.40, 1.0, smoothstep( threshold - 0.18, threshold - 0.02, max( macroBase, macroTop ) ) );
            float alpha = ( 1.0 - exp( -densitySum * stepSigma ) ) * horizonFade * silhouette;
            cloudAlpha = alpha;
            if ( alpha > 0.001 ) {
              float invW = 1.0 / max( 1.0 - vis, 1e-4 );
              float hEff = accumH * invW;
              float towerEff = accumTower * invW;
              float fieldEff = accumField * invW;
              cloudField = fieldEff;   // 云层厚度：夜里决定月光能透过多少
              cloudHeight = hEff;     // 命中高度（0 = 云底）：城镇光从下方照亮云底
              vec2 uvHit = mix( uvBase, uvTop, hEff );
              float sunDist = mix( 0.95, 0.50, max( 0.0, sunDir.y ) ) * ( 1.15 - 0.50 * hEff );
              vec2 sunStep = sunDir.xz * ( ( sunDist / elevation ) * cloudScale );
              float sunRaw = cloudShadow( uvHit + sunStep, evolve );
              float sunColDepth = clamp( ( sunRaw - threshold ) / depthNorm, 0.0, 1.0 );
              float sunTower = ( 2.25 * sunColDepth ) / ( 1.0 + 1.25 * sunColDepth );
              float sunRise = max( 0.0, sunDir.y ) * 0.26;
              float shadow3D = max( 0.0, sunTower - ( hEff + sunRise ) );
              float slopeShadow = max( 0.0, sunRaw - fieldEff );
              float overheadDepth = max( 0.0, towerEff - hEff );
              // 自遮蔽强度：决定云顶受光、云底沉暗的对比，系数太小会让整片云亮度一致（贴纸感）
              float densityExt = cloudDensity * ( 1.30 + 1.80 * cloudDensity );
              float tau = densityExt * ( shadow3D * 3.8 + slopeShadow * 6.0 + overheadDepth * mix( 0.8, 3.0, max( 0.0, sunDir.y ) ) + sunColDepth * 0.8 );
              float fwdInv = inversesqrt( 1.5184 - 1.44 * cosTheta );
              float hgFwd = min( 0.4816 * fwdInv * fwdInv * fwdInv, 4.5 );
              float backInv = inversesqrt( 1.0625 + 0.5 * cosTheta );
              float hgBack = 0.9375 * backInv * backInv * backInv;
              float phase = mix( hgBack, hgFwd, 0.6 );
              float optDepth = densitySum * stepSigma;
              float powder = mix( 1.0 - 0.36 * exp( -optDepth * 1.3 ), 1.0, max( 0.0, cosTheta ) );
              float scatter = exp( -tau ) * phase * powder
                + 0.46 / ( 1.0 + 0.62 * tau ) * mix( 1.0, min( phase, 1.3 ), 0.28 );
              float dayFactor = max( smoothstep( -0.1, 0.02, sunDir.y ), 0.03 );
              vec3 sunColor = vSunE * vSunFex * mix( 0.011, 0.028, smoothstep( 0.0, 0.5, sunDir.y ) );
              vec3 ambientScat = ( betaR * ( THREE_OVER_SIXTEENPI * 1.5 ) + betaM * ONE_OVER_FOURPI ) / ( betaR + betaMExt );
              vec3 ambientBase = max( vec3( 0.0 ), vSunE * ambientScat * ( 1.0 - Fex ) );
              vec3 skyAmbientTop = ambientBase * sqrt( ambientBase ) * 0.04 + vec3( 0.0, 0.0003, 0.00075 );
              float baseAlbedo = mix( 0.42, 0.20, cloudDensity );
              float skyAccess = exp( -overheadDepth * ( 0.65 + 1.65 * cloudDensity ) );
              float heightBounce = baseAlbedo + ( 1.08 - baseAlbedo ) * skyAccess * mix( 0.72, 1.0, hEff );
              vec3 cloudColor = ( skyAmbientTop * heightBounce + sunColor * scatter ) * dayFactor;
              float airFraction = mix( 0.35, 0.08, cloudElevation );
              float cloudOpticalDepth = dot( betaR * sR * airFraction + betaMExt * sM * min( 1.0, airFraction * 2.5 ), vec3( 0.2126, 0.7152, 0.0722 ) );
              float cloudTransmittance = exp( -cloudOpticalDepth );
              vec3 aerialCloud = mix( skyInscatter, cloudColor, cloudTransmittance );
              texColor = mix( texColor, aerialCloud, alpha );
            }
          }
        }
      }
    }
  }

  // ---- 曝光 + ACES filmic 高光滚降 + gamma ----
  // 模拟相机自动曝光：太阳越低整体场景越暗，自动提高曝光让日落暮色保持饱满可见
  float autoExposure = mix( 6.0, 1.0, smoothstep( 2.0, 22.0, u_sunAlt ) );
  // 太阳越高空气路径越短、天空线性亮度越高；压一点曝光让正午天空保持深蓝而不是被 ACES 洗白
  float noonDamp = mix( 1.0, 0.16, smoothstep( 35.0, 75.0, u_sunAlt ) );
  float exposure = 0.135 * autoExposure * noonDamp;
  vec3 phys = acesToneMap( max( vec3( 0.0 ), texColor ) * exposure );
  phys = pow( phys, vec3( 1.0 / 2.2 ) );

  // ---- 深夜 / 晨昏前段备用天色（物理模型在太阳低于地平线后无能量） ----
  float altDeg = u_sunAlt;
  float nightW = 1.0 - smoothstep( -16.0, -8.0, altDeg );
  float twiT = smoothstep( -12.0, 0.0, altDeg );
  float grad = smoothstep( 0.0, 0.90, pow( ridgeUp, 0.62 ) );
  vec3 nightSky = mix( vec3( 0.020, 0.030, 0.060 ), vec3( 0.003, 0.006, 0.016 ), grad );
  // 夜天光：地平线附近的大气辉光（气辉与远方光污染），真实夜空并非纯黑
  nightSky += vec3( 0.013, 0.017, 0.024 ) * exp( -ridgeUp * 2.4 );
  vec3 twiHorizon = mix( vec3( 0.075, 0.105, 0.225 ), vec3( 0.440, 0.540, 0.740 ), twiT );
  vec3 twiZenith = mix( vec3( 0.012, 0.028, 0.085 ), vec3( 0.120, 0.220, 0.470 ), twiT );
  if ( u_season > 1.5 && u_season < 2.5 ) {
    twiHorizon += vec3( 0.020, 0.004, -0.010 ) * twiT;
  } else if ( u_season > 2.5 ) {
    twiHorizon *= vec3( 0.94, 0.98, 1.05 );
    twiZenith *= vec3( 0.93, 0.98, 1.06 );
  }
  vec3 twiSky = mix( twiHorizon, twiZenith, grad );
  float azOff = atan( right, along );
  float dAz2 = mod( azOff - radians( u_sunAzOff ) + PI, TWO_PI ) - PI;
  float sunSide = exp( -pow( dAz2 / mix( 0.55, 2.0, twiT ), 2.0 ) );
  // 余晖带的垂直衰减：太阳越沉，暖色越贴近地平线（真实暮色只在地平线上留一条暖带，
  // 天顶仍是冷蓝）；原来浅暮时衰减过慢，会把整片天染成浑浊的紫褐
  float horizonBand = exp( -ridgeUp * mix( 2.80, 1.15, twiT ) );
  vec3 warm = mix( vec3( 1.0, 0.28, 0.07 ), vec3( 1.0, 0.60, 0.26 ), smoothstep( 0.0, 0.45, ridgeUp ) * ( 0.35 + 0.65 * twiT ) );
  twiSky = mix( twiSky, warm, clamp( sunSide * horizonBand * mix( 0.30, 0.96, twiT ), 0.0, 1.0 ) );
  float antiSide = smoothstep( 0.10, -0.75, cos( dAz2 ) );
  float belt = exp( -pow( ( ridgeUp - 0.35 ) / 0.30, 2.0 ) );
  twiSky += vec3( 0.55, 0.34, 0.44 ) * belt * antiSide * twiT * 0.20;
  twiSky += vec3( 0.50, 0.30, 0.12 ) * pow( max( 0.0, cosAng ), 10.0 ) * ( 0.12 + 0.40 * twiT );
  vec3 fallback = mix( twiSky, nightSky, nightW );

  // 物理天空在太阳略高于地平线时接管，低于地平线后与暮光渐变平滑交叉（下界留足太阳沉到山脊的角度）
  float physW = smoothstep( -10.0, 2.5, altDeg );
  vec3 col = mix( fallback, phys, physW );

  // ---- 夜间云层 ----
  // 太阳落到地平线以下后，物理天空整体被暮色 / 夜空渐变替换，白天那片云随之消失。
  // 这里把云的形状与厚度接回来，用两种真实的夜间光源照亮：
  //   · 月光（银蓝）：近月方向前向散射更强，云越厚透光越少；
  //   · 城镇光污染（暖橙）：从下方照亮贴地平的云底，越靠近地平线越强。
  // 同时云会挡住身后的天光（气辉 / 银河背景），于是没有月光的云呈暗色块。
  float nightAmount = 1.0 - smoothstep( -0.10, 0.03, sunDir.y );
  float fallbackW = 1.0 - physW;
  if ( cloudAlpha > 0.001 && nightAmount > 0.001 && fallbackW > 0.001 ) {
    float cosM = dot( direction, moonDir );
    float mFwd = inversesqrt( 1.5184 - 1.44 * cosM );
    float mBack = inversesqrt( 1.0625 + 0.5 * cosM );
    float mPhase = mix( 0.9375 * mBack * mBack * mBack, min( 0.4816 * mFwd * mFwd * mFwd, 4.5 ), 0.6 );
    float moonScatter = 0.10 + 0.22 * min( mPhase, 1.8 );
    // 月光：银蓝，近月方向前向散射更强；云顶比云底更接近月亮，穿透更多
    vec3 moonLight = vec3( 0.60, 0.72, 1.0 ) * u_moonLight * moonScatter * 0.55
      * ( 0.30 + 0.70 * cloudField ) * ( 0.55 + 0.45 * cloudHeight );
    // 城镇光污染：暖橙，从下方照亮贴地平的云底（越靠云底越亮），越靠近地平线越强
    vec3 cityLight = vec3( 1.0, 0.55, 0.30 ) * 0.22 * exp( -ridgeUp * 1.35 )
      * ( 0.20 + 0.80 * ( 1.0 - cloudHeight ) ) * ( 0.45 + 0.55 * cloudField );
    // 云体散射走的天光：云遮住身后大部分天光（气辉 / 银河背景），于是无月光处呈暗色块
    vec3 skyGlow = fallback * 0.72;
    // 云的厚薄决定自身明暗：厚处挡掉更多天光、反射也更少，避免整片云成为一块平涂色板
    float bodyShade = mix( 0.62, 1.0, cloudField );
    vec3 nightCloudCol = skyGlow + ( moonLight + cityLight ) * bodyShade;
    col = mix( col, nightCloudCol, cloudAlpha * nightAmount * fallbackW );
  }

  // 8 位量化抖动
  float dither = ( fract( sin( dot( gl_FragCoord.xy, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ) - 0.5 ) * 1.3 / 255.0;
  col = clamp( col + dither, 0.0, 1.0 );
  gl_FragColor = vec4( col, 1.0 );
}
`;

function compileShader(gl, type, src) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error('天空背景着色器编译失败：' + log);
  }
  return shader;
}

// 天空背景绘制层：复用外部已创建的 WebGL 上下文（与天气特效共用同一块画布），
// 属性由调用方通过 bindAttribs(attrs) 统一绑定，清屏由调用方负责；须在天气 / 夜间层之前绘制。
export function createSkyBackdropLayer(gl, bindAttribs) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, SKY_VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, SKY_FRAG_SRC);
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error('天空背景着色器链接失败：' + log);
  }
  const aPos = gl.getAttribLocation(program, 'a_pos');
  const buffer = gl.createBuffer();
  if (aPos < 0 || !buffer) {
    if (buffer) gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
    throw new Error('天空背景顶点属性或缓冲初始化失败');
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  // 云噪声纹理：可平铺梯度噪声 + mipmap（256×256，32 格）
  const noiseTex = gl.createTexture();
  if (!noiseTex) {
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
    throw new Error('天空背景噪声纹理创建失败');
  }
  gl.bindTexture(gl.TEXTURE_2D, noiseTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, NOISE_SIZE, NOISE_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, buildNoiseData());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.generateMipmap(gl.TEXTURE_2D);

  const uRes = gl.getUniformLocation(program, 'u_res');
  const uMoonAlt = gl.getUniformLocation(program, 'u_moonAlt');
  const uMoonAzOff = gl.getUniformLocation(program, 'u_moonAzOff');
  const uMoonLight = gl.getUniformLocation(program, 'u_moonLight');
  const uSunAlt = gl.getUniformLocation(program, 'u_sunAlt');
  const uSunAzOff = gl.getUniformLocation(program, 'u_sunAzOff');
  const uSeason = gl.getUniformLocation(program, 'u_season');
  const uTime = gl.getUniformLocation(program, 'u_time');
  const uSunVis = gl.getUniformLocation(program, 'u_sunVis');
  const uBright = gl.getUniformLocation(program, 'u_bright');
  const uYBase = gl.getUniformLocation(program, 'u_yBase');
  const uYScale = gl.getUniformLocation(program, 'u_yScale');
  const uNoise = gl.getUniformLocation(program, 'u_noise');
  const uRidge = gl.getUniformLocation(program, 'u_ridge');

  let pxWidth = 1;
  let pxHeight = 1;

  function setSize(width, height) {
    pxWidth = Math.max(1, width);
    pxHeight = Math.max(1, height);
  }

  function render({ sunAlt = -90, sunAzOff = 0, moonAlt = -90, moonAzOff = 0, moonLight = 0, season = 0, time = 0, sunVis = 1, bright = 1, yBase = 0, yScale = 1, ridgeTex = null } = {}) {
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, noiseTex);
    gl.uniform1i(uNoise, 0);
    if (ridgeTex) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, ridgeTex);
      gl.uniform1i(uRidge, 1);
    }
    bindAttribs([{ location: aPos, buffer, size: 2 }]);
    gl.uniform2f(uRes, pxWidth, pxHeight);
    gl.uniform1f(uSunAlt, sunAlt);
    gl.uniform1f(uMoonAlt, moonAlt);
    gl.uniform1f(uMoonAzOff, moonAzOff);
    gl.uniform1f(uMoonLight, moonLight);
    gl.uniform1f(uSunAzOff, sunAzOff);
    gl.uniform1f(uSeason, season);
    gl.uniform1f(uTime, time);
    gl.uniform1f(uSunVis, sunVis);
    gl.uniform1f(uBright, bright);
    gl.uniform1f(uYBase, yBase);
    gl.uniform1f(uYScale, yScale);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function destroy(skipCleanup = false) {
    if (!skipCleanup && !gl.isContextLost()) {
      gl.deleteBuffer(buffer);
      gl.deleteTexture(noiseTex);
      gl.deleteProgram(program);
    }
  }

  return { setSize, render, destroy };
}

// 预览页专用：独立画布 / 独立 WebGL 上下文（生产 WE 与天气特效共用同一画布，走 createSkyBackdropLayer）
export function createSkyBackdropRenderer({ canvas }) {
  const gl = canvas.getContext('webgl', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'low-power',
  });
  if (!gl) {
    throw new Error('当前环境不支持 WebGL，无法显示天空背景');
  }
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.CULL_FACE);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);

  let activeAttribs = [];
  const layer = createSkyBackdropLayer(gl, (attrs) => {
    activeAttribs.forEach((loc) => gl.disableVertexAttribArray(loc));
    activeAttribs = [];
    for (const attr of attrs) {
      gl.bindBuffer(gl.ARRAY_BUFFER, attr.buffer);
      gl.enableVertexAttribArray(attr.location);
      gl.vertexAttribPointer(attr.location, attr.size, gl.FLOAT, false, attr.stride || 0, attr.offset || 0);
      activeAttribs.push(attr.location);
    }
  });

  function resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    canvas.width = w;
    canvas.height = h;
    layer.setSize(w, h);
    gl.viewport(0, 0, w, h);
  }

  function clear() {
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  function render(params) {
    clear();
    if (!params || params.enabled !== true) {
      return;
    }
    layer.render(params);
  }

  function destroy() {
    layer.destroy();
    activeAttribs.forEach((loc) => gl.disableVertexAttribArray(loc));
    activeAttribs = [];
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  return { resize, render, clear, destroy };
}
