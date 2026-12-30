import { defineConfig } from 'vite';

// 直接构建到 Wallpaper Engine 的 myprojects 目录，方便在 WE 中重新加载查看
export default defineConfig({
  base: './',
  build: {
    target: 'modules',
    outDir: 'D:/SteamLibrary/steamapps/common/wallpaper_engine/projects/myprojects/simpleSunnySky/',
    emptyOutDir: true,
  },
});
