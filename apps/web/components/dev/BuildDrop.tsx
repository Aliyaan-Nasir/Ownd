"use client";

import { useId, useState } from "react";
import type { BuildCheck } from "../../lib/dev/zip";
import { formatBytes } from "../../lib/dev/zip";
import { Button, Icon, Pill, Spinner } from "../ui";
import s from "./dev.module.css";

export interface BuildState {
  file: File | null;
  checking: boolean;
  check: BuildCheck | null;
}

/** Zip drop zone plus the client-side validation report (the server repeats every check). */
export function BuildDrop({ state, onFile, onClear }: { state: BuildState; onFile(file: File): void; onClear(): void }) {
  const [over, setOver] = useState(false);
  const id = useId();
  const { file, checking, check } = state;

  if (!file)
    return (
      <label
        className={`${s.drop} ${over ? s.dropActive : ""}`}
        htmlFor={id}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          const f = e.dataTransfer.files[0];
          if (f) onFile(f);
        }}
      >
        <span className={s.dropIcon}>
          <Icon name="upload" size={20} />
        </span>
        <span className={s.dropTitle}>Drop your build&apos;s .zip here, or choose a file</span>
        <span>HTML5 only, with index.html at the top. Up to 200 MB.</span>
        <input
          id={id}
          type="file"
          accept=".zip,application/zip"
          data-testid="build-input"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onFile(f);
            e.target.value = "";
          }}
        />
      </label>
    );

  const errors = check?.errors ?? [];
  const r = check?.report;
  return (
    <div className={s.report} data-testid="build-report" aria-live="polite">
      <div className={s.reportHead}>
        <span className={s.fileName}>
          <Icon name="file" size={18} /> {file.name}
        </span>
        <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
          {checking ? (
            <Pill>
              <Spinner /> Checking
            </Pill>
          ) : errors.length ? (
            <Pill tone="warn">Needs fixing</Pill>
          ) : (
            <Pill tone="ok">Ready</Pill>
          )}
          <Button variant="ghost" size="sm" onClick={onClear}>
            Replace
          </Button>
        </span>
      </div>
      {r && (
        <>
          <div className={s.reportStats}>
            <div className={s.reportStat}>
              <span className={s.statLabel}>Files</span>
              <span className={s.statValue}>{r.files.toLocaleString("en-US")}</span>
            </div>
            <div className={s.reportStat}>
              <span className={s.statLabel}>Unpacked</span>
              <span className={s.statValue}>{formatBytes(r.bytes)}</span>
            </div>
            <div className={s.reportStat}>
              <span className={s.statLabel}>Entry page</span>
              <span className={s.statValue} title={r.entry}>
                {r.entry || "missing"}
              </span>
            </div>
            <div className={s.reportStat}>
              <span className={s.statLabel}>SHA-256</span>
              <span className={`${s.statValue} mono`} title={r.sha256}>
                {r.sha256.slice(0, 10)}
              </span>
            </div>
          </div>
          <ul className={s.issues}>
            {errors.map((e) => (
              <li key={e} className={`${s.issue} ${s.issueError}`}>
                <Icon name="alert" size={16} />
                <span>{e}</span>
              </li>
            ))}
            {r.warnings.map((w) => (
              <li key={w} className={`${s.issue} ${s.issueWarn}`}>
                <Icon name="alert" size={16} />
                <span>
                  {w}
                  {w.startsWith("Loads files from") && r.externalHosts.length > 0 && (
                    <span className={s.hosts}>
                      {r.externalHosts.map((h) => (
                        <span key={h} className={s.host}>
                          {h}
                        </span>
                      ))}
                    </span>
                  )}
                </span>
              </li>
            ))}
            {!errors.length && !r.warnings.length && (
              <li className={`${s.issue} ${s.issueOk}`}>
                <Icon name="check" size={16} />
                <span>No problems found. Every file loads from your own game origin.</span>
              </li>
            )}
          </ul>
        </>
      )}
    </div>
  );
}
