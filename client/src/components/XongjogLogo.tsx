import { useState } from 'react';

interface XongjogLogoProps {
  size?: 'sm' | 'md' | 'lg';
}

export default function XongjogLogo({ size = 'md' }: XongjogLogoProps) {
  const [imgError, setImgError] = useState(false);

  const boxClass =
    size === 'sm'
      ? 'w-8 h-8 rounded-xl'
      : size === 'lg'
      ? 'w-12 h-12 rounded-2xl'
      : 'w-9 h-9 rounded-xl';

  const iconClass =
    size === 'sm' ? 'w-4 h-4' : size === 'lg' ? 'w-6 h-6' : 'w-5 h-5';

  if (!imgError) {
    return (
      <div
        className={`${boxClass} overflow-hidden bg-[#0B996E] flex items-center justify-center shadow-sm shadow-emerald-900/15 shrink-0`}
      >
        <img
          src="/xongjog-logo.png"
          alt="Xongjog logo"
          onError={() => setImgError(true)}
          className="w-full h-full object-cover"
        />
      </div>
    );
  }

  return (
    <div
      className={`${boxClass} bg-[#0B996E] flex items-center justify-center shadow-sm shadow-emerald-900/15 shrink-0`}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className={`${iconClass} text-white`}
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <path
          d="M12 3C6.95 3 3 6.58 3 11.1c0 2.38 1.12 4.52 2.93 5.99-.16 1.38-.78 2.66-1.57 3.55 1.85-.09 3.63-.68 4.96-1.62.86.2 1.76.31 2.68.31 5.05 0 9-3.58 9-8.23C21 6.58 17.05 3 12 3Z"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M9.5 11.2 11.2 12.9 14.8 9.3"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}