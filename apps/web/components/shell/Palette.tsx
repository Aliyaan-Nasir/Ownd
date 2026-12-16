"use client";

import type { GamePublic } from "@ownd/core";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { getApi } from "../../lib/api";
import { creditLine } from "../../lib/format";
import { Icon, type IconName } from "../ui";
import u from "../ui.module.css";
import { hard, NAV } from "./nav";
import s from "./shell.module.css";

type Entry = { id: string; group: "Games" | "Pages"; label: string; hint?: string; icon: IconName; href: string };

const OPEN_EVENT = "ownd:palette";

/** Opens the search from a button (Cmd+K or Ctrl+K works anywhere in the app). */
export function openPalette() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

/**
 * Search the games on Ownd and the app's pages. Arrow keys move, Enter opens, Escape closes. The games are read the
 * first time it opens.
 */
export function Palette({ path }: { path: string }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const [games, setGames] = useState<GamePublic[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_EVENT, onOpen);
    };
  }, []);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      setQ("");
      setI(0);
      requestAnimationFrame(() => input.current?.focus());
    } else if (!open && d.open) d.close();
  }, [open]);

  useEffect(() => {
    if (!open || games) return;
    let live = true;
    getApi()
      .listGames()
      .then(
        (g) => live && (setGames(g), setFailed(false)),
        () => live && setFailed(true),
      );
    return () => {
      live = false;
    };
  }, [open, games]);

  const go = useCallback(
    (href: string) => {
      setOpen(false);
      if (hard(path, href)) window.location.assign(href);
      else router.push(href);
    },
    [path, router],
  );

  const entries = useMemo<Entry[]>(
    () => [
      ...(games ?? []).map((g) => ({ id: `g-${g.slug}`, group: "Games" as const, label: g.title, hint: creditLine(g.authorCredit), icon: "play" as const, href: `/g/${g.slug}` })),
      ...NAV.map((n) => ({ id: `p-${n.href}`, group: "Pages" as const, label: n.label, icon: n.icon, href: n.href })),
    ],
    [games],
  );
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? entries.filter((e) => `${e.label} ${e.hint ?? ""}`.toLowerCase().includes(t)) : entries;
  }, [entries, q]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setI((x) => Math.min(shown.length - 1, x + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setI((x) => Math.max(0, x - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const hit = shown[i];
      if (hit) go(hit.href);
    }
  };

  let last = "";
  return (
    <dialog ref={dialog} className={`${u.surface} ${u.lift} ${s.palette}`} aria-label="Search games and pages" onClose={() => setOpen(false)} onClick={(e) => e.target === dialog.current && setOpen(false)}>
      <div className={s.paletteHead}>
        <Icon name="search" size={18} />
        <input
          ref={input}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setI(0);
          }}
          onKeyDown={onKeyDown}
          className={s.paletteInput}
          placeholder="Search games and pages"
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-label="Search games and pages"
          aria-controls="palette-list"
          aria-activedescendant={shown[i] ? `palette-${shown[i].id}` : undefined}
        />
        <span className={u.kbd}>Esc</span>
      </div>
      <ul id="palette-list" role="listbox" className={s.paletteList}>
        {!games && !failed && <li className={s.paletteEmpty}>Reading the games...</li>}
        {shown.length === 0 && <li className={s.paletteEmpty}>Nothing matches.</li>}
        {shown.map((e, idx) => {
          const head = e.group !== last ? e.group : null;
          last = e.group;
          return (
            <li key={e.id} role="presentation">
              {head && (
                <div className={s.paletteGroup} role="presentation">
                  {head}
                </div>
              )}
              <div id={`palette-${e.id}`} role="option" aria-selected={idx === i} className={s.paletteItem} onMouseMove={() => setI(idx)} onClick={() => go(e.href)}>
                <span className={s.paletteIcon} aria-hidden="true">
                  <Icon name={e.icon} size={16} />
                </span>
                <span className={s.paletteLabel}>{e.label}</span>
                {e.hint && <span className={s.paletteHint}>{e.hint}</span>}
              </div>
            </li>
          );
        })}
        {failed && <li className={s.paletteEmpty}>The games could not be loaded; pages still open from here.</li>}
      </ul>
    </dialog>
  );
}
