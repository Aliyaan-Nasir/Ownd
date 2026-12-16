/** A short row of dots: minutes, or a value left out on purpose. Decorative unless given a label. */
export function MinuteDots({ n = 6, className = "", label }: { n?: number; className?: string; label?: string }) {
  return (
    <span className={`ow-dots ${className}`} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      {Array.from({ length: n }).map((_, i) => (
        <i key={i} />
      ))}
    </span>
  );
}
