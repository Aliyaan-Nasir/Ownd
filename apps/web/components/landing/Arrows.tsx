/** An arrow pointing up and right, for links that open another site. An SVG in currentColor, 0.8em square. */
export function OutArrow({ className = "" }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 16 16" fill="none" className={`inline-block h-[0.8em] w-[0.8em] shrink-0 ${className}`}>
      <path d="M4.75 11.25l6.5-6.5M5.75 4.75h5.5v5.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** An arrow pointing right, after a link that leads on. Drawn like OutArrow, so every arrow matches whatever the font. */
export function NextArrow({ className = "" }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 16 16" fill="none" className={`inline-block h-[1em] w-[1em] shrink-0 ${className}`}>
      <path d="M2 8h11.5M9 3.5 13.5 8 9 12.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
