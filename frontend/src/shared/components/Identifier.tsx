import { Typography } from 'antd'

export default function Identifier({ label, value }: { label: string; value: string }) {
  return (
    <details style={{ overflowWrap: 'anywhere' }}>
      <summary>{label}</summary>
      <Typography.Text code copyable={{ text: value, tooltips: ['复制编号', '已复制'] }}>
        {value}
      </Typography.Text>
    </details>
  )
}
