"use client";

/* eslint-disable @next/next/no-img-element -- covers are small same-origin images; next/image adds nothing here */
import { useState } from "react";
import { seeded } from "../lib/random";
import s from "./GameCover.module.css";

/** A game's cover, or a quiet generated placeholder when there is none (or it fails to load). */
export function GameCover({ title, slug, coverUrl, className, priority }: { title: string; slug: string; coverUrl: string | null; className?: string; priority?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (coverUrl && !failed)
    return (
      <img
        src={coverUrl}
        alt=""
        className={`${s.cover} ${className ?? ""}`}
        width={1600}
        height={1000}
        loading={priority ? "eager" : "lazy"}
        decoding="async"
        onError={() => setFailed(true)}
      />
    );
  const r = seeded(slug);
  const hue = Math.floor(r() * 360);
  return (
    <div
      className={`${s.cover} ${s.placeholder} ${className ?? ""}`}
      style={{ background: `radial-gradient(120% 90% at 30% 20%, hsl(${hue} 34% 93%), hsl(${(hue + 40) % 360} 26% 80%))` }}
      aria-hidden="true"
    >
      <span className="display">{title.slice(0, 1).toUpperCase()}</span>
    </div>
  );
}
