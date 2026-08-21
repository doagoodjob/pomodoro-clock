<script setup>
/**
 * StatsChart.vue —— ECharts 多类型统计组件
 * ------------------------------------------------------------------
 * 支持:柱状图 bar、折线图 line、面积图 area、环形分布图 pie
 *
 * 设计原则:
 * - 纯展示组件,只通过 props 接收 data 和 type
 * - 不发请求,不持有业务状态
 * - 容器尺寸变化时自动 resize(ResizeObserver)
 * - props 数据或类型变化后自动重绘(watch)
 * - 组件卸载时 dispose 图表实例
 * - 没有有效数据时显示空状态提示
 * - 只按需注册使用到的 ECharts 模块(减小打包体积)
 *
 * ECharts 生命周期管理(为何如此设计):
 * - onMounted → initChart:DOM 就绪后才创建实例,否则 echarts.init 拿不到容器
 * - ResizeObserver → handleResize:容器尺寸变化(如窗口缩放、移动端旋转)时
 *   自动 resize,避免图表溢出或留白;比 window.resize 更精准(能感知父容器变化)
 * - watch(data, type) → renderChart:数据更新或图表类型切换后重绘;
 *   用 nextTick 确保 DOM 更新完毕再操作;deep:true 检测数组内容变化
 * - onUnmounted → dispose + disconnect:释放 ECharts 内部 Canvas/事件监听,
 *   断开 ResizeObserver;若不 dispose,组件销毁后实例仍持有 DOM 引用 → 内存泄漏
 * - disposed 标志:防止 onUnmounted 后异步回调(watch/ResizeObserver)仍操作
 *   已销毁的实例;Vue 的 watch 在 unmount 后可能还有一次微任务在排队
 * - shallowRef 包装实例:ECharts 实例是复杂对象,用 shallowRef 避免 Vue
 *   深层响应式代理带来的性能开销
 */

import { ref, computed, watch, onMounted, onUnmounted, shallowRef, nextTick } from 'vue'
// 按需注册:只引入用到的模块
import * as echarts from 'echarts/core'
import { BarChart, LineChart, PieChart } from 'echarts/charts'
import {
  GridComponent,
  TooltipComponent,
  LegendComponent
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

echarts.use([
  BarChart,
  LineChart,
  PieChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  CanvasRenderer
])

const props = defineProps({
  data: {
    type: Array,
    default: () => []
  },
  type: {
    type: String,
    default: 'bar', // bar | line | area | pie
    validator: (v) => ['bar', 'line', 'area', 'pie'].includes(v)
  }
})

const chartRef = ref(null)
const chartInstance = shallowRef(null)
let resizeObserver = null
// 需求 #10:标记组件是否已卸载,防止 watch/watch 回调在 disposed 后仍调 init/resize(竞态)
let disposed = false

/**
 * 构建坐标轴类图表(bar/line/area)的 option
 */
function buildAxisOption(data, type) {
  const dates = data.map((item) => item.date.slice(5)) // "MM-DD"
  const values = data.map((item) => item.studyTime || 0)
  const isMany = data.length > 15 // 30 天模式横轴标签密集

  // 面积图 = 折线图 + areaStyle
  const isArea = type === 'area'

  return {
    grid: { left: 40, right: 16, top: 20, bottom: 28 },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params) => {
        const p = params[0]
        const fullDate = data[p.dataIndex].date
        return `${fullDate}<br/>专注 ${p.value} 分钟`
      }
    },
    xAxis: {
      type: 'category',
      data: dates,
      axisLabel: {
        // 30 天横轴间隔显示,避免重叠
        interval: isMany ? 4 : 0,
        fontSize: 10,
        color: '#888'
      },
      axisTick: { show: false },
      axisLine: { lineStyle: { color: '#ddd' } }
    },
    yAxis: {
      type: 'value',
      axisLabel: { fontSize: 10, color: '#888' },
      splitLine: { lineStyle: { color: '#f0f0f0' } }
    },
    series: [
      {
        type: isArea ? 'line' : type, // 面积图底层是 line
        data: values,
        barMaxWidth: 24,
        smooth: isArea || type === 'line',
        symbol: isArea || type === 'line' ? 'circle' : 'none',
        symbolSize: 6,
        lineStyle: { width: 2, color: '#ff6347' },
        itemStyle: {
          color: '#ff6347',
          borderRadius: type === 'bar' ? [4, 4, 0, 0] : undefined
        },
        // 面积图特有:填充渐变
        areaStyle: isArea
          ? {
              color: {
                type: 'linear',
                x: 0, y: 0, x2: 0, y2: 1,
                colorStops: [
                  { offset: 0, color: 'rgba(255,99,71,0.4)' },
                  { offset: 1, color: 'rgba(255,99,71,0.02)' }
                ]
              }
            }
          : undefined,
        emphasis: {
          itemStyle: { color: '#ff5033' }
        }
      }
    ]
  }
}

/**
 * 构建饼图(环形分布图)option
 * - 只展示 studyTime > 0 的日期
 * - Tooltip 展示日期、分钟数、占比
 * - 30 天模式图例可滚动
 */
function buildPieOption(data, isMany) {
  // 过滤 studyTime > 0 的日期
  const pieData = data
    .filter((item) => item.studyTime > 0)
    .map((item) => ({
      name: item.date,
      value: item.studyTime
    }))

  const total = pieData.reduce((sum, d) => sum + d.value, 0)

  return {
    tooltip: {
      trigger: 'item',
      formatter: (p) => {
        const percent = total > 0 ? ((p.value / total) * 100).toFixed(1) : '0'
        return `${p.name}<br/>专注 ${p.value} 分钟<br/>占比 ${percent}%`
      }
    },
    legend: {
      type: 'scroll', // 滚动图例
      orient: 'horizontal',
      bottom: 0,
      left: 'center',
      // 30 天模式图例项多,需限制高度并允许翻页滚动
      pageIconSize: 12,
      pageTextStyle: { fontSize: 10, color: '#888' },
      textStyle: { fontSize: 10, color: '#666' },
      itemWidth: 10,
      itemHeight: 10,
      pageButtonItemGap: 2
    },
    series: [
      {
        type: 'pie',
        radius: ['38%', '62%'], // 环形:内径38%外径62%
        center: ['50%', '42%'],
        avoidLabelOverlap: true,
        itemStyle: {
          borderColor: '#fff',
          borderWidth: 2
        },
        label: {
          show: true,
          formatter: '{b|{d}%}',
          rich: { b: { fontSize: 10, color: '#666' } }
        },
        labelLine: { length: 8, length2: 6 },
        data: pieData,
        color: [
          '#ff6347', '#ffa500', '#4a90d9', '#5cb85c',
          '#9b59b6', '#1abc9c', '#e67e22', '#34495e',
          '#16a085', '#f39c12', '#c0392b', '#2980b9'
        ]
      }
    ]
  }
}

/** 根据当前 type 构建完整 option */
function buildOption() {
  const data = props.data || []
  const isMany = data.length > 15
  if (props.type === 'pie') {
    return buildPieOption(data, isMany)
  }
  return buildAxisOption(data, props.type)
}

/** 初始化图表 */
function initChart() {
  // disposed 保护:组件卸载后不再初始化(需求 #10:事件监听器正确清理)
  if (disposed) return
  if (!chartRef.value) return
  // 防重复 init:如果已有实例先 dispose 再 init,避免 2 个实例绑定同一 DOM
  if (chartInstance.value) {
    try { chartInstance.value.dispose() } catch (_) { /* ignore */ }
    chartInstance.value = null
  }
  const w = chartRef.value.offsetWidth
  const h = chartRef.value.offsetHeight
  if (w === 0 || h === 0) return
  chartInstance.value = echarts.init(chartRef.value)
  renderChart()
}

/** 渲染/重绘图表 */
function renderChart() {
  if (disposed) return
  if (!chartInstance.value) return
  if (isEmpty.value) {
    chartInstance.value.setOption({}, true)
    return
  }
  chartInstance.value.setOption(buildOption(), true)
}

function handleResize() {
  if (disposed || !chartInstance.value) return
  try { chartInstance.value.resize() } catch (_) { /* ignore */ }
}

onMounted(() => {
  disposed = false
  initChart()
  if (chartRef.value) {
    resizeObserver = new ResizeObserver(() => {
      if (disposed) return
      if (chartInstance.value) {
        handleResize()
      } else {
        initChart()
      }
    })
    resizeObserver.observe(chartRef.value)
  }
})

onUnmounted(() => {
  disposed = true
  if (resizeObserver) {
    try { resizeObserver.disconnect() } catch (_) { /* ignore */ }
    resizeObserver = null
  }
  if (chartInstance.value) {
    try { chartInstance.value.dispose() } catch (_) { /* ignore */ }
    chartInstance.value = null
  }
})

// 监听 props.data 和 props.type 变化,自动重绘
// 原因:数据更新或图表类型切换都需重新 setOption
watch(
  [() => props.data, () => props.type],
  async () => {
    if (disposed) return
    if (!chartInstance.value) {
      await nextTick()
      if (disposed) return
      initChart()
    }
    renderChart()
  },
  { deep: true }
)

// 是否显示空状态
// 判断:无数据,或所有 studyTime 均为 0(饼图无有效项时也算空)
const isEmpty = computed(() => {
  if (!props.data || props.data.length === 0) return true
  return props.data.every((item) => !item.studyTime || item.studyTime === 0)
})
</script>

<template>
  <div class="stats-chart-wrap">
    <div v-if="isEmpty" class="chart-empty">暂无专注数据,完成一次专注后查看统计</div>
    <div v-show="!isEmpty" ref="chartRef" class="chart-canvas"></div>
  </div>
</template>

<style scoped>
.stats-chart-wrap {
  width: 100%;
  position: relative;
}
.chart-canvas {
  width: 100%;
  height: 260px;
}
.chart-empty {
  height: 260px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #aaa;
  font-size: 0.88rem;
  text-align: center;
}
</style>
