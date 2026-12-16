import { Mark } from "../Logo";

/** The Ownd mark with the name set in the landing's Geist, as the landing's header and footer show it. */
export function SiteLogo({ size = 26 }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2">
      <Mark size={size} />
      <span className="text-[19px] font-medium leading-none tracking-[-0.015em] text-foreground">ownd</span>
    </span>
  );
}
