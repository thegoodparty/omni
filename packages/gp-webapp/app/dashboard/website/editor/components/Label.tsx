interface LabelProps {
  children: React.ReactNode
  id?: string
  className?: string
}

export default function Label({
  children,
  id,
  className = '',
}: LabelProps): React.JSX.Element {
  return (
    <label
      id={id}
      className={`block text-sm font-medium text-gray-700 mb-1 ${className}`}
    >
      {children}
    </label>
  )
}
