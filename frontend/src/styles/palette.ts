import tokens from '@/styles/tokens.css?raw'

const colors = new Map(
  Array.from(tokens.matchAll(/^\s*--([\w-]+):\s*(#[\da-f]{6});/gim), ([, name, value]) => [name, value]),
)

/** Ant Design 与 ECharts 需要实际色值来计算颜色，和页面 CSS 共用语义变量。 */
export function paletteColor(name: string) {
  const value = colors.get(name)
  if (!value) throw new Error(`缺少颜色变量 ${name}`)
  return value
}
