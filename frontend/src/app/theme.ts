import type { ThemeConfig } from 'antd'
import { paletteColor as color } from '@/styles/palette'

const controlBorder = color('control-border')
const controlBorders = { colorBorder: controlBorder, colorBorderDisabled: color('control-border-disabled') }

/** 组件基础视觉集中配置，页面 CSS Modules 只管理布局和业务呈现。 */
export const appTheme: ThemeConfig = {
  token: {
    colorPrimary: color('blue'),
    colorPrimaryHover: color('blue-hover'),
    colorPrimaryActive: color('blue-active'),
    colorBgLayout: color('canvas'),
    colorBgContainer: color('paper'),
    colorText: color('ink'),
    colorTextSecondary: color('ink-soft'),
    colorTextDescription: color('muted'),
    colorTextPlaceholder: color('muted'),
    colorBorderSecondary: color('line'),
    colorError: color('danger'),
    colorWarning: color('approval-hint'),
    colorSuccess: color('request-approved'),
    fontFamily: 'var(--font-ui)',
    fontSize: 14,
    fontSizeSM: 13,
    borderRadius: 6,
    borderRadiusLG: 10,
    controlHeight: 36,
    controlHeightSM: 30,
    controlHeightLG: 40,
    lineHeight: 22 / 14,
    colorPrimaryBg: color('blue-soft'),
    motionDurationFast: '0.12s',
    motionDurationMid: '0.15s',
    boxShadowSecondary: 'var(--shadow-raised)',
  },
  components: {
    Input: controlBorders,
    InputNumber: controlBorders,
    Select: controlBorders,
    DatePicker: controlBorders,
    Checkbox: controlBorders,
    Radio: controlBorders,
    Button: {
      defaultBorderColor: controlBorder,
      colorBorderDisabled: color('control-border-disabled'),
      colorErrorHover: color('danger-active'),
      colorErrorActive: color('danger-active'),
    },
    Modal: { borderRadiusLG: 12 },
    Table: {
      cellPaddingBlockMD: 12,
      cellPaddingBlockSM: 6,
      borderColor: color('line-soft'),
      headerBg: color('canvas'),
      headerColor: color('ink-soft'),
      rowHoverBg: color('hover-bg'),
    },
  },
}
