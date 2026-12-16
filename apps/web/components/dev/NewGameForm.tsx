"use client";

import { SLUG_RE, type BuildReport, type GamePublic } from "@ownd/core";
import Link from "next/link";
import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import { describeError, getApi, isApiError } from "../../lib/api";
import { previewPlan, priceBounds, slugify } from "../../lib/dev/plan";
import { expireDevSession, useDevSession } from "../../lib/dev/session";
import { checkBuild } from "../../lib/dev/zip";
import { Button, Field, Icon, LinkButton, PageHeader, Skeleton, ui } from "../ui";
import { BuildDrop, type BuildState } from "./BuildDrop";
import s from "./dev.module.css";
import { PlanPanel } from "./PlanPanel";
import { readScreen, ScreenFields, screenDraft, type ScreenDraft } from "./ScreenFields";
import { SharePanel } from "./SharePanel";
import { SignInCard } from "./SignInCard";

const LICENCES = [
  { id: "MIT", label: "MIT" },
  { id: "Apache-2.0", label: "Apache 2.0" },
  { id: "BSD-3-Clause", label: "BSD 3-Clause" },
  { id: "BSD-2-Clause", label: "BSD 2-Clause" },
  { id: "ISC", label: "ISC" },
  { id: "MPL-2.0", label: "Mozilla Public License 2.0" },
  { id: "GPL-3.0-only", label: "GPL 3.0" },
  { id: "CC-BY-4.0", label: "Creative Commons BY 4.0" },
  { id: "CC-BY-SA-4.0", label: "Creative Commons BY-SA 4.0" },
  { id: "LicenseRef-Proprietary", label: "All rights reserved (proprietary)" },
  { id: "other", label: "Other SPDX id" },
];

const PUBKEY_RE = /^0[23][0-9a-f]{64}$/;
/** The prices this deployment accepts; the form starts at $3, or the highest price where that is over the cap. */
const BOUNDS = priceBounds();
const DEFAULT_PRICE = (Math.min(300, BOUNDS.maxCents) / 100).toFixed(2);

type Step = "idle" | "creating" | "uploading" | "payout" | "done" | "error";

function isUrl(v: string): boolean {
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function intIn(v: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(v.trim())) return null;
  const n = Number(v);
  return n >= min && n <= max ? n : null;
}

function Section({ num, title, hint, children, id }: { num: string; title: string; hint?: ReactNode; children: ReactNode; id: string }) {
  return (
    <section className={`${ui.panel} ${s.section}`} aria-labelledby={id}>
      <div className={s.sectionHead}>
        <span className={s.sectionNum} aria-hidden="true">
          {num}
        </span>
        <h2 id={id} className={ui.panelTitle}>
          {title}
        </h2>
        {hint && <p className={s.sectionHint}>{hint}</p>}
      </div>
      {children}
    </section>
  );
}

export function NewGameForm() {
  const ids = useId();
  const fid = (k: string) => `${ids}-${k}`;
  const [build, setBuild] = useState<BuildState>({ file: null, checking: false, check: null });
  const buildRun = useRef(0);
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [blurb, setBlurb] = useState("");
  const [credit, setCredit] = useState("");
  const [licence, setLicence] = useState("MIT");
  const [licenceOther, setLicenceOther] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [permission, setPermission] = useState<"granted" | "not_endorsed">("granted");
  const [statement, setStatement] = useState("");
  const [price, setPrice] = useState(DEFAULT_PRICE);
  const [median, setMedian] = useState("147");
  const [free, setFree] = useState("10");
  const [idle, setIdle] = useState("60");
  const [screen, setScreen] = useState<ScreenDraft>(() => screenDraft(null));
  const [payout, setPayout] = useState<"pilot_account" | "own_node">("pilot_account");
  const [pubkey, setPubkey] = useState("");
  const [rpcUrl, setRpcUrl] = useState("");
  const [rpcToken, setRpcToken] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [step, setStep] = useState<Step>("idle");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [slugTaken, setSlugTaken] = useState<string | null>(null);
  const [created, setCreated] = useState<GamePublic | null>(null);
  const [report, setReport] = useState<BuildReport | null>(null);

  const effectiveSlug = slugTouched ? slug : slugify(title);
  const priceCents = Math.round(Number(price) * 100);
  const medianN = intIn(median, 1, 10_000);
  const freeN = intIn(free, 0, 1_000);
  const preview = useMemo(() => previewPlan({ priceCents, medianMinutes: medianN ?? NaN, freeMinutes: freeN ?? NaN }), [priceCents, medianN, freeN]);

  const errors: Record<string, string | null> = {
    build: !build.file ? "Add a .zip of your build." : build.checking ? "Still checking the build." : build.check?.errors.length ? "Fix the problems in the build first." : null,
    title: title.trim().length < 2 ? "Give the game a title (2-80 characters)." : title.trim().length > 80 ? "Keep the title under 80 characters." : null,
    slug: !SLUG_RE.test(effectiveSlug) ? "Use lowercase letters, digits and dashes (up to 40)." : slugTaken === effectiveSlug ? "That link is already taken. Pick another." : null,
    credit: credit.trim().length < 2 ? "Credit the author, for example \"Made by Ada Lovelace\"." : null,
    licence: licence === "other" && !/^[A-Za-z0-9.+-]{2,64}$/.test(licenceOther.trim()) ? "Enter an SPDX licence id, for example 0BSD." : null,
    sourceUrl: sourceUrl.trim() && !isUrl(sourceUrl.trim()) ? "Enter a full URL starting with https://" : null,
    statement: statement.trim().length < 10 ? "Write a sentence or two (at least 10 characters)." : null,
    price: !(priceCents >= BOUNDS.minCents && priceCents <= BOUNDS.maxCents) ? BOUNDS.error : null,
    median: intIn(median, 20, 300) === null ? "Enter 20-300 minutes." : null,
    free: intIn(free, 0, 30) === null ? "Enter 0-30 minutes." : null,
    idle: intIn(idle, 30, 300) === null ? "Enter 30-300 seconds." : null,
    screen: readScreen(screen).error,
    plan: preview.errors.length ? preview.errors[0] ?? null : null,
    pubkey: payout === "own_node" && !PUBKEY_RE.test(pubkey.trim()) ? "A 33-byte compressed public key: 66 hex characters starting 02 or 03." : null,
    rpcUrl: payout === "own_node" && !isUrl(rpcUrl.trim()) ? "Enter your node's RPC URL." : null,
  };
  const firstError = Object.entries(errors).find(([, v]) => v)?.[1] ?? null;
  const show = (k: string) => (attempted ? errors[k] : null);

  const onFile = async (file: File) => {
    const run = ++buildRun.current;
    setBuild({ file, checking: true, check: null });
    try {
      const check = await checkBuild(file, file.name);
      if (run === buildRun.current) setBuild({ file, checking: false, check });
    } catch (e) {
      if (run === buildRun.current)
        setBuild({ file, checking: false, check: { report: { files: 0, bytes: file.size, entry: "", externalHosts: [], warnings: [], sha256: "" }, errors: [describeError(e)] } });
    }
    if (!title && run === buildRun.current) {
      const guess = file.name.replace(/\.zip$/i, "").replace(/[-_]+/g, " ").trim();
      if (guess) setTitle(guess.replace(/\b\w/g, (c) => c.toUpperCase()));
    }
  };

  const submit = async () => {
    setAttempted(true);
    setSubmitError(null);
    if (firstError) {
      setSubmitError("Some fields need attention before you publish.");
      return;
    }
    const api = getApi();
    let game = created;
    try {
      if (!game) {
        setStep("creating");
        game = await api.createGame({
          title: title.trim(),
          slug: effectiveSlug,
          blurb: blurb.trim(),
          authorCredit: credit.trim(),
          licenceSpdx: licence === "other" ? licenceOther.trim() : licence,
          sourceUrl: sourceUrl.trim() || null,
          permission,
          permissionStatement: statement.trim(),
          priceCents,
          medianMinutes: Number(median),
          freeMinutes: Number(free),
          idleTimeoutS: Number(idle),
          viewport: readScreen(screen).viewport,
        });
        setCreated(game);
      }
      if (!report) {
        setStep("uploading");
        const r = await api.uploadBuild(game.id, build.file as File, (build.file as File).name);
        setReport(r);
      }
      setStep("payout");
      await api.setPayout(payout === "own_node" ? { mode: "own_node", nodePubkey: pubkey.trim(), rpcUrl: rpcUrl.trim(), rpcToken: rpcToken.trim() || null } : { mode: "pilot_account" });
      setStep("done");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      if (isApiError(e, "unauthorized")) {
        expireDevSession();
        return;
      }
      if (!game && isApiError(e) && /taken/i.test(e.message)) setSlugTaken(effectiveSlug);
      setSubmitError(describeError(e));
      setStep("error");
    }
  };

  if (step === "done" && created)
    return (
      <div data-testid="publish-done">
        <SharePanel
          slug={created.slug}
          title={created.title}
          heading={
            <div className={s.shareDone}>
              <span className={s.doneMark}>
                <Icon name="check" size={20} />
              </span>
              <div>
                <h2 className={ui.panelTitle}>{created.title} is live</h2>
                <p className={s.muted}>Share the link or the badge. Players get {created.freeMinutes} free minutes, then pay as they go until they own it.</p>
              </div>
            </div>
          }
        >
          <div className={s.shareActions}>
            <LinkButton href={`/dev/games/${encodeURIComponent(created.id)}`} variant="primary">
              Open the dashboard <Icon name="arrow-right" size={16} />
            </LinkButton>
            <Link href={`/g/${created.slug}`} className={`${ui.btn} ${ui.secondary}`}>
              View the game page
            </Link>
            <LinkButton href="/dev" variant="ghost">
              Back to your games
            </LinkButton>
          </div>
        </SharePanel>
      </div>
    );

  const busy = step === "creating" || step === "uploading" || step === "payout";
  const stepLabel = (k: Step, label: string) => {
    const order: Step[] = ["creating", "uploading", "payout", "done"];
    const at = order.indexOf(step);
    const me = order.indexOf(k);
    const cls = at > me ? s.stepDone : at === me && busy ? s.stepNow : "";
    return (
      <li className={`${s.stepItem} ${cls}`}>
        {at > me ? <Icon name="check" size={16} /> : <Icon name="arrow-right" size={16} />} {label}
      </li>
    );
  };

  return (
    <form
      className={s.formLayout}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className={s.sections}>
        <Section num="1" id={fid("s1")} title="Upload your build" hint="We check it here first; the server checks it again before the game goes live.">
          <BuildDrop
            state={build}
            onFile={(f) => void onFile(f)}
            onClear={() => {
              buildRun.current += 1;
              setBuild({ file: null, checking: false, check: null });
              setReport(null);
            }}
          />
          {show("build") && (
            <span className={ui.fieldError} role="alert">
              {show("build")}
            </span>
          )}
        </Section>

        <Section num="2" id={fid("s2")} title="About the game">
          <div className={s.grid2}>
            <Field label="Title" htmlFor={fid("title")} error={show("title")}>
              <input id={fid("title")} className={ui.input} value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} aria-invalid={!!show("title") || undefined} />
            </Field>
            <Field label="Link" htmlFor={fid("slug")} error={show("slug") ?? (slugTaken === effectiveSlug ? errors.slug : null)} hint="Your game page and its own game origin use this name.">
              <div className={s.prefixed}>
                <span className={s.prefix}>/g/</span>
                <input
                  id={fid("slug")}
                  className={ui.input}
                  value={effectiveSlug}
                  maxLength={40}
                  onChange={(e) => {
                    setSlugTouched(true);
                    setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"));
                  }}
                  aria-invalid={!!show("slug") || undefined}
                  spellCheck={false}
                />
              </div>
            </Field>
          </div>
          <Field label="Short description" htmlFor={fid("blurb")} hint={`${blurb.length}/400 - shown on library cards and the game page.`}>
            <textarea id={fid("blurb")} className={ui.input} value={blurb} maxLength={400} onChange={(e) => setBlurb(e.target.value)} />
          </Field>
          <div className={s.grid2}>
            <Field label="Author credit" htmlFor={fid("credit")} error={show("credit")} hint="Shown under the title on every page.">
              <input id={fid("credit")} className={ui.input} value={credit} maxLength={200} placeholder="Made by Ada Lovelace" onChange={(e) => setCredit(e.target.value)} aria-invalid={!!show("credit") || undefined} />
            </Field>
            <Field label="Source URL (optional)" htmlFor={fid("source")} error={show("sourceUrl")}>
              <input id={fid("source")} className={ui.input} value={sourceUrl} inputMode="url" placeholder="https://github.com/you/game" onChange={(e) => setSourceUrl(e.target.value)} aria-invalid={!!show("sourceUrl") || undefined} />
            </Field>
          </div>
          <div className={s.grid2}>
            <Field label="Licence" htmlFor={fid("licence")}>
              <div className={s.selectWrap}>
                <select id={fid("licence")} className={`${ui.input} ${s.select}`} value={licence} onChange={(e) => setLicence(e.target.value)}>
                  {LICENCES.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.label}
                    </option>
                  ))}
                </select>
                <span className={s.selectChevron} aria-hidden="true">
                  <Icon name="arrow-right" size={16} />
                </span>
              </div>
            </Field>
            {licence === "other" && (
              <Field label="SPDX id" htmlFor={fid("spdx")} error={show("licence")}>
                <input id={fid("spdx")} className={ui.input} value={licenceOther} placeholder="0BSD" onChange={(e) => setLicenceOther(e.target.value)} aria-invalid={!!show("licence") || undefined} />
              </Field>
            )}
          </div>
        </Section>

        <Section num="3" id={fid("s3")} title="Permission" hint="Ownd lists games with the author's permission, or open-licence games clearly labelled as not endorsed.">
          <div className={s.choices} role="radiogroup" aria-labelledby={fid("s3")}>
            <div className={s.choice}>
              <label className={s.choiceLabel}>
                <input type="radio" name="permission" checked={permission === "granted"} onChange={() => setPermission("granted")} />
                <span className={s.choiceText}>
                  <strong>I made this game, or I have the author&apos;s written permission</strong>
                  Ownd shows your credit with no extra label.
                </span>
              </label>
            </div>
            <div className={s.choice}>
              <label className={s.choiceLabel}>
                <input type="radio" name="permission" checked={permission === "not_endorsed"} onChange={() => setPermission("not_endorsed")} data-testid="permission-not-endorsed" />
                <span className={s.choiceText}>
                  <strong>Listed under its open licence, without the author&apos;s endorsement</strong>
                  Ownd credits the author and shows &quot;Not endorsed by the author&quot;. Permissive licences only (for example MIT).
                </span>
              </label>
            </div>
          </div>
          <Field label="Permission statement" htmlFor={fid("statement")} error={show("statement")} hint="Kept on record with the listing.">
            <textarea
              id={fid("statement")}
              className={ui.input}
              value={statement}
              maxLength={1000}
              placeholder={permission === "granted" ? "I am the author of this game and I list it on Ownd." : "Listed under its MIT licence with credit to the author, who has not endorsed this listing."}
              onChange={(e) => setStatement(e.target.value)}
              aria-invalid={!!show("statement") || undefined}
            />
          </Field>
        </Section>

        <Section num="4" id={fid("s4")} title="Price and playthrough" hint="Players own the game after three quarters of a typical playthrough; the rate is worked out from your price.">
          <div className={s.grid4}>
            <Field label="Price" htmlFor={fid("price")} error={show("price")} hint={BOUNDS.hint}>
              <div className={s.prefixed}>
                <span className={s.prefix}>$</span>
                <input id={fid("price")} className={`${ui.input} tnum`} value={price} inputMode="decimal" onChange={(e) => setPrice(e.target.value)} aria-invalid={!!show("price") || undefined} />
              </div>
            </Field>
            <Field label="Typical playthrough" htmlFor={fid("median")} error={show("median")} hint="Minutes, 20-300">
              <input id={fid("median")} className={`${ui.input} tnum`} value={median} inputMode="numeric" onChange={(e) => setMedian(e.target.value)} aria-invalid={!!show("median") || undefined} />
            </Field>
            <Field label="Free minutes" htmlFor={fid("free")} error={show("free")} hint="0-30, default 10">
              <input id={fid("free")} className={`${ui.input} tnum`} value={free} inputMode="numeric" onChange={(e) => setFree(e.target.value)} aria-invalid={!!show("free") || undefined} />
            </Field>
            <Field label="Idle pause" htmlFor={fid("idle")} error={show("idle")} hint="Seconds, 30-300">
              <input id={fid("idle")} className={`${ui.input} tnum`} value={idle} inputMode="numeric" onChange={(e) => setIdle(e.target.value)} aria-invalid={!!show("idle") || undefined} />
            </Field>
          </div>
        </Section>

        <Section num="5" id={fid("screen")} title="Screen" hint="Phones and small windows show the whole game: a game built for a set size is scaled down to fit.">
          <ScreenFields value={screen} onChange={setScreen} showError={attempted} name="screen" />
        </Section>

        <Section num="6" id={fid("s5")} title="Payout" hint="Where each paid minute goes. You can change this later.">
          <div className={s.choices} role="radiogroup" aria-labelledby={fid("s5")}>
            <div className={s.choice}>
              <label className={s.choiceLabel}>
                <input type="radio" name="payout" checked={payout === "own_node"} onChange={() => setPayout("own_node")} data-testid="payout-own" />
                <span className={s.choiceText}>
                  <strong>My own Fiber node</strong>
                  The Ownd hub opens a channel to your node, and every minute arrives there within a second. Ownd only creates invoices; it can never move your funds.
                </span>
              </label>
              {payout === "own_node" && (
                <div className={s.choiceBody}>
                  <Field label="Node public key" htmlFor={fid("pubkey")} error={show("pubkey")}>
                    <input id={fid("pubkey")} className={`${ui.input} mono`} value={pubkey} placeholder="02..." spellCheck={false} onChange={(e) => setPubkey(e.target.value.trim().toLowerCase())} aria-invalid={!!show("pubkey") || undefined} />
                  </Field>
                  <div className={s.grid2}>
                    <Field label="RPC URL" htmlFor={fid("rpc")} error={show("rpcUrl")}>
                      <input id={fid("rpc")} className={ui.input} value={rpcUrl} placeholder="https://node.example.com:8227" onChange={(e) => setRpcUrl(e.target.value)} aria-invalid={!!show("rpcUrl") || undefined} />
                    </Field>
                    <Field label="Invoice-only token (optional)" htmlFor={fid("token")} hint="A Biscuit that can create and read invoices only.">
                      <input id={fid("token")} className={ui.input} type="password" autoComplete="off" value={rpcToken} onChange={(e) => setRpcToken(e.target.value)} />
                    </Field>
                  </div>
                </div>
              )}
            </div>
            <div className={s.choice}>
              <label className={s.choiceLabel}>
                <input type="radio" name="payout" checked={payout === "pilot_account"} onChange={() => setPayout("pilot_account")} data-testid="payout-pilot" />
                <span className={s.choiceText}>
                  <strong>Pilot account (custodial, run by Ownd)</strong>
                  No node needed. Ownd&apos;s node receives your minutes and holds them for you until you connect your own node. While you use it, Ownd controls these funds.
                </span>
              </label>
            </div>
          </div>
        </Section>
      </div>

      <aside className={s.aside}>
        <PlanPanel preview={preview} priceCents={Number.isFinite(priceCents) ? priceCents : 0} freeMinutes={freeN ?? 0} />
        <div className={`${ui.panel} ${s.plan}`}>
          <div className={s.submitBar}>
            <Button type="submit" variant="primary" size="lg" block busy={busy} data-testid="publish">
              {created ? "Finish publishing" : "Publish game"}
            </Button>
            {(busy || step === "error") && (
              <ol className={s.steps} aria-live="polite">
                {stepLabel("creating", "Create the listing")}
                {stepLabel("uploading", "Upload and check the build")}
                {stepLabel("payout", "Save the payout")}
              </ol>
            )}
            {submitError && (step === "error" || firstError) && (
              <p className={s.error} role="alert" data-testid="publish-error">
                {submitError}
                {attempted && firstError && submitError !== firstError ? ` ${firstError}` : ""}
              </p>
            )}
            <p className={s.fine}>Players see the price, the rate and the cap before their first paid minute. Increases never apply to players who already started.</p>
          </div>
        </div>
      </aside>
    </form>
  );
}

export function NewGamePage() {
  const session = useDevSession();
  return (
    <>
      <a href="/dev" className={s.back}>
        <Icon name="arrow-left" size={16} /> Your games
      </a>
      <PageHeader
        eyebrow="New game"
        title="Upload a game"
        description="A zip, a price and a playthrough length. Players start free; every minute after that pays you toward the price."
      />
      {session.status === "loading" ? (
        <Skeleton height={320} radius={18} />
      ) : session.status === "signed-out" ? (
        <div className={s.narrow}>
          <SignInCard title="Sign in to list a game" />
        </div>
      ) : (
        <NewGameForm />
      )}
    </>
  );
}
