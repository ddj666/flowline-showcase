import Icon from './Icon'

export default function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark">
        <Icon name="workflow" size={19} />
      </span>
      <span>
        Flow<span className="brand-light">line</span>
      </span>
    </div>
  )
}
