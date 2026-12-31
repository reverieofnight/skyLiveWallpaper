import { defineConfig } from 'vite';

// 默认构建直接输出到 Wallpaper Engine 的 myprojects 目录，方便在 WE 中重新加载查看；
// `vite build --mode web`（npm run build:web）输出到 dist/，供双击打开或 GitHub Pages 部署。
const WE_OUT_DIR = 'D:/SteamLibrary/steamapps/common/wallpaper_engine/projects/myprojects/skyLiveWallpaper/';

// 构建后把 JS / CSS / 图片全部内联进单个 index.html：
// 避免 file:// 下 ES module 与带 crossorigin 样式表被 CORS 拦截，产物双击即可运行，也便于静态托管。
function inlineSingleFile() {
  return {
    name: 'inline-single-file',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const htmlEntry = Object.values(bundle).find((item) => item.type === 'asset' && item.fileName.endsWith('.html'));
      if (!htmlEntry) return;
      let html = String(htmlEntry.source);
      const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

      for (const [fileName, item] of Object.entries(bundle)) {
        if (item === htmlEntry) continue;
        if (item.type === 'chunk' && fileName.endsWith('.js')) {
          const code = item.code.replace(/<\/script/gi, '<\\/script');
          const tagRe = new RegExp(`\\s*<script[^>]*src="[^"]*${escapeRe(fileName)}"[^>]*></script>`);
          if (!tagRe.test(html)) {
            this.error(`无法在 index.html 中定位脚本标签：${fileName}`);
          }
          html = html.replace(tagRe, '');
          // 必须用替换函数：压缩后的代码里可能出现 $& / $` 等模式，
          // 用字符串替换会被 String.replace 当成替换模式展开，把 JS 改坏
          html = html.replace('</body>', () => `    <script>\n${code}\n    </script>\n  </body>`);
          delete bundle[fileName];
        } else if (item.type === 'asset' && fileName.endsWith('.css')) {
          const linkRe = new RegExp(`\\s*<link[^>]*href="[^"]*${escapeRe(fileName)}"[^>]*>`);
          if (!linkRe.test(html)) {
            this.error(`无法在 index.html 中定位样式标签：${fileName}`);
          }
          html = html.replace(linkRe, () => `    <style>\n${String(item.source).trim()}\n    </style>`);
          delete bundle[fileName];
        } else if (item.type === 'asset') {
          // assetsInlineLimit 已设为极大值，图片 / SVG 均应内联为 data URI；若有遗漏直接报错而不是产出残缺页面
          this.error(`存在未被内联的静态资源：${fileName}`);
        }
      }
      htmlEntry.source = html;
    },
  };
}

export default defineConfig(({ mode }) => {
  const isWeb = mode === 'web';
  return {
    base: './',
    plugins: [inlineSingleFile()],
    build: {
      target: 'modules',
      outDir: isWeb ? 'dist' : WE_OUT_DIR,
      emptyOutDir: true,
      // 网页版只输出单个 index.html（不复制 project.json / preview.jpg）；WE 版保留 public 下的项目文件
      copyPublicDir: !isWeb,
      // 所有图片 / SVG 内联为 data URI，便于打包成单文件
      assetsInlineLimit: 100000000,
      cssCodeSplit: false,
      modulePreload: false,
      rollupOptions: {
        output: {
          format: 'iife',
          inlineDynamicImports: true,
        },
      },
    },
  };
});
