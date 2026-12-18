/** 复用图表实例，合并尺寸更新；绘制失败可以重试，离开时释放全部资源。 */
import { useEffect, useRef, useState } from 'react'
import { Button } from 'antd'
import * as echarts from 'echarts/core'
import type { EChartsOption } from 'echarts'
import { AriaComponent, GraphicComponent, GridComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { chartTheme } from './chartTheme'

echarts.use([AriaComponent, GraphicComponent, GridComponent, TooltipComponent, CanvasRenderer])
export type { EChartsOption }

export default function EChartCanvas({
  option,
  label,
  className,
  height,
}: {
  option: EChartsOption
  label: string
  className: string
  height?: number
}) {
  const element = useRef<HTMLDivElement>(null)
  const instance = useRef<echarts.ECharts | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let frame = 0
    let width = element.current?.clientWidth
    let height = element.current?.clientHeight
    const resize = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const node = element.current
        if (!node || (node.clientWidth === width && node.clientHeight === height)) return
        width = node.clientWidth
        height = node.clientHeight
        // 首次观察也会通知，尺寸不变时避免零时长重绘中断入场动画。
        instance.current?.resize()
      })
    }
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(resize)
    if (element.current) observer?.observe(element.current)
    if (!observer) window.addEventListener('resize', resize)
    return () => {
      observer?.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', resize)
      instance.current?.dispose()
      instance.current = undefined
    }
  }, [])

  useEffect(() => {
    const node = element.current
    if (!node) return
    try {
      instance.current ??= echarts.init(node, chartTheme)
      instance.current.setOption({ ...option, animation: false }, { notMerge: true })
    } catch {
      instance.current?.dispose()
      instance.current = undefined
      const frame = requestAnimationFrame(() => setFailed(true))
      return () => cancelAnimationFrame(frame)
    }
  }, [option, attempt])

  return (
    <div className={className} style={{ position: 'relative', ...(height === undefined ? {} : { height }) }}>
      <div
        ref={element}
        role="img"
        aria-label={label}
        aria-hidden={failed || undefined}
        style={{ width: '100%', height: '100%', visibility: failed ? 'hidden' : undefined }}
      />
      {failed && (
        <div className="chart-error" role="alert" style={{ position: 'absolute', inset: 0 }}>
          <span>图表暂时无法显示，仍可查看数据明细。</span>
          <Button
            onClick={() => {
              setFailed(false)
              setAttempt((value) => value + 1)
            }}
          >
            重试图表
          </Button>
        </div>
      )}
    </div>
  )
}
