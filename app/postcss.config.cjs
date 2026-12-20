/**
 * PostCSS 插件：兼容 Android System WebView 79~88（如 MIUI/Android 10-12 自带 Chromium 83）
 * - Chrome < 87 不支持 `inset`、`inset-inline-start/end`、`inset-block-start/end`
 * - Chrome < 89 不支持 `border-start-start-radius` 等逻辑圆角属性
 * 自动在逻辑属性前补齐物理属性降级声明，同时修复 Konsta UI v4 与 Tailwind v3 输出。
 */
const chrome79CompatPlugin = () => ({
  postcssPlugin: 'postcss-chrome79-compat',
  Declaration(decl) {
    if (decl._chrome79Done) return
    decl._chrome79Done = true

    const { prop, value } = decl
    if (prop === 'inset') {
      const parts = value.trim().split(/\s+/)
      const [t, r = t, b = t, l = r] = parts
      decl.cloneBefore({ prop: 'top', value: t, _chrome79Done: true })
      decl.cloneBefore({ prop: 'right', value: r, _chrome79Done: true })
      decl.cloneBefore({ prop: 'bottom', value: b, _chrome79Done: true })
      decl.cloneBefore({ prop: 'left', value: l, _chrome79Done: true })
      return
    }

    const logicalMap = {
      'inset-inline-start': 'left',
      'inset-inline-end': 'right',
      'inset-block-start': 'top',
      'inset-block-end': 'bottom',
      'border-start-start-radius': 'border-top-left-radius',
      'border-start-end-radius': 'border-top-right-radius',
      'border-end-start-radius': 'border-bottom-left-radius',
      'border-end-end-radius': 'border-bottom-right-radius',
    }

    const physical = logicalMap[prop]
    if (physical) {
      decl.cloneBefore({ prop: physical, value, _chrome79Done: true })
    }
  },
})
chrome79CompatPlugin.postcss = true

module.exports = {
  plugins: [
    require('tailwindcss')({ config: './tailwind.config.cjs' }),
    chrome79CompatPlugin(),
    require('autoprefixer')(),
  ],
}
