"use client";

import { useEffect, useRef, type ReactNode } from "react";
import "../../app/(site)/site.css";
import { isSlowDevice } from "../landing/slowDevice";

/**
 * The landing's wrapper (.ow-site), which brings its stylesheet: imported here rather than by a layout, so the not-found
 * page can share it without its fonts. On slow devices it marks itself data-calm, which drops backdrop blur and drifting fields.
 */
export function SiteFrame({ className, children }: { className: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isSlowDevice()) ref.current?.setAttribute("data-calm", "");
  }, []);
  return (
    <div ref={ref} className={`ow-site ${className}`}>
      {children}
    </div>
  );
}
