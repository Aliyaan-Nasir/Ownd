"use client";

import { useEffect } from "react";
import type { Notice, PlayController } from "../../lib/play/controller";
import { Icon, IconButton } from "../ui";
import s from "./play.module.css";

const WARN = new Set(["error", "budget90", "sponsor"]);

function Toast({ n, c }: { n: Notice; c: PlayController }) {
  useEffect(() => {
    if (n.sticky) return;
    const t = setTimeout(() => c.dismissNotice(n.id), 9_000);
    return () => clearTimeout(t);
  }, [n.sticky, n.id, c]);
  return (
    <div className={`${s.notice} ${WARN.has(n.kind) ? s.noticeWarn : ""}`} role={WARN.has(n.kind) ? "alert" : "status"} data-testid={`notice-${n.kind}`}>
      <span className={s.noticeIcon} aria-hidden="true">
        <Icon name={n.kind === "crash" || n.kind === "error" ? "alert" : n.kind === "report" ? "flag" : n.kind.startsWith("budget") ? "wallet" : "spark"} size={18} />
      </span>
      <div>
        <p className={s.noticeTitle}>{n.title}</p>
        {n.body && <p className={s.noticeBody}>{n.body}</p>}
      </div>
      <IconButton label="Dismiss" className={s.noticeClose} onClick={() => c.dismissNotice(n.id)}>
        <Icon name="close" size={14} />
      </IconButton>
    </div>
  );
}

export function Notices({ c, notices }: { c: PlayController; notices: Notice[] }) {
  if (!notices.length) return null;
  return (
    <div className={s.notices}>
      {notices.slice(-3).map((n) => (
        <Toast key={n.id} n={n} c={c} />
      ))}
    </div>
  );
}
