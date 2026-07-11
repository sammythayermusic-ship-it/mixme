interface ToggleButtonProps {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  variant?: 'default' | 'mute' | 'solo' | 'on';
  className?: string;
  size?: 'sm' | 'md';
}

export function ToggleButton({
  active,
  onClick,
  children,
  variant = 'default',
  className = '',
  size = 'md',
}: ToggleButtonProps) {
  const colors = {
    default: active
      ? 'bg-accent-blue text-white border-accent-blue'
      : 'bg-console-700 text-console-200 border-console-600 hover:bg-console-600',
    mute: active
      ? 'bg-accent-red text-white border-accent-red'
      : 'bg-console-700 text-console-300 border-console-600 hover:bg-console-600',
    solo: active
      ? 'bg-accent-amber text-console-950 border-accent-amber font-bold'
      : 'bg-console-700 text-console-300 border-console-600 hover:bg-console-600',
    on: active
      ? 'bg-accent-green text-console-950 border-accent-green font-semibold'
      : 'bg-console-700 text-console-300 border-console-600 hover:bg-console-600',
  } as const;

  const sizing = size === 'sm' ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-1 text-xs';

  return (
    <button
      onClick={onClick}
      className={`${sizing} ${colors[variant]} border rounded uppercase tracking-wider transition ${className}`}
    >
      {children}
    </button>
  );
}
