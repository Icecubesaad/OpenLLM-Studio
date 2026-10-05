interface LoadingSpinnerProps {
  size?: 'sm' | 'md' | 'lg';
  color?: 'coral' | 'dark' | 'gray';
}

export function LoadingSpinner({ size = 'md', color = 'coral' }: LoadingSpinnerProps) {
  const sizeClasses = {
    sm: 'w-4 h-4',
    md: 'w-6 h-6',
    lg: 'w-8 h-8',
  };

  // `coral` is the accent spinner; the name is kept for existing callers.
  const colorClasses = {
    coral: 'border-[rgba(250,249,245,0.12)] border-t-[#C15F3C]',
    dark: 'border-[rgba(250,249,245,0.12)] border-t-[#e8e4dc]',
    gray: 'border-[rgba(250,249,245,0.12)] border-t-[#6c6a64]',
  };

  return (
    <div className="flex items-center justify-center" role="status" aria-label="Loading">
      <div className={`${sizeClasses[size]} border-2 ${colorClasses[color]} rounded-full animate-spin`} />
    </div>
  );
}
