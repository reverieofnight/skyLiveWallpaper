// 季节索引：与渲染器 u_season 对应
export const SEASON_INDEX = { spring: 0, summer: 1, autumn: 2, winter: 3 };

// 自动季节判定：只按月份——3~5 月春、6~8 月夏、9~11 月秋、12~2 月冬（不再参考温度）
export function resolveAutoSeason(now = new Date()) {
  const month = now.getMonth() + 1;
  if (month >= 3 && month <= 5) return 'spring';
  if (month >= 6 && month <= 8) return 'summer';
  if (month >= 9 && month <= 11) return 'autumn';
  return 'winter';
}
