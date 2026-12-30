import { getBuiltInSpriteSheet, preloadFileTree } from '@pierre/trees';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  resolve: { tsconfigPaths: true },
  plugins: [
    tailwindcss(),
    {
      name: 'file-icons',
      transformIndexHtml() {
        // Trees 1.5.0 exposes its 13 base colors and 69 file colors only in the shadow stylesheet.
        const { shadowHtml } = preloadFileTree({ paths: [], icons: 'complete' });
        const palette =
          shadowHtml.match(/--trees-icon-[\w-]+\s*:\s*light-dark\([^;{}]+\);/gu) ?? [];
        const colors = shadowHtml.match(/--trees-file-icon-color-[\w-]+\s*:[^;{}]+;/gu) ?? [];
        const declarations = [...palette, ...colors];
        const names = new Set(declarations.map(rule => rule.slice(0, rule.indexOf(':')).trimEnd()));
        if (palette.length !== 13 || colors.length !== 69 || names.size !== declarations.length)
          throw new Error(
            'Unexpected @pierre/trees palette. Check file icon colors before updating the counts.'
          );
        return [
          { tag: 'style', children: `:root {${declarations.join('')}}`, injectTo: 'head' },
          {
            tag: 'div',
            attrs: { style: 'position:absolute;width:0;height:0' },
            children: getBuiltInSpriteSheet('complete'),
            injectTo: 'body-prepend',
          },
        ];
      },
    },
  ],
  build: {
    target: 'safari17',
    reportCompressedSize: false,
    rolldownOptions: {
      onwarn(warning, warn) {
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE' && warning.message.includes('use client'))
          return;
        warn(warning);
      },
    },
  },
});
