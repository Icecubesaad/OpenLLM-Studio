import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { BorderBeam } from "border-beam";
import { ThinkingOrb, type OrbState } from "thinking-orbs";
import { BrandMark } from "./Brand";
import { Icon as GlyphIcon, IconTile, type IconName } from "./icons";
import { cx } from "../lib/cx";
import { useInView, useReducedMotion } from "../lib/hooks";

type Phase = "planning" | "reading" | "editing" | "approval" | "testing" | "done";

interface Beat {
  id: "user" | "plan" | "search" | "read" | "edit" | "write" | "approval" | "allow" | "output" | "final";
  /** Milliseconds to wait before this beat appears. */
  delay: number;
  phase: Phase;
  planDone: number;
  /** Context tokens in use after this beat, in thousands. */
  ctx: number;
}

const BEATS: Beat[] = [
  { id: "user", delay: 500, phase: "planning", planDone: 0, ctx: 2.1 },
  { id: "plan", delay: 1100, phase: "planning", planDone: 0, ctx: 2.9 },
  { id: "search", delay: 1300, phase: "reading", planDone: 0, ctx: 4.6 },
  { id: "read", delay: 1000, phase: "reading", planDone: 1, ctx: 6.8 },
  { id: "edit", delay: 1500, phase: "editing", planDone: 1, ctx: 9.2 },
  { id: "write", delay: 1300, phase: "editing", planDone: 2, ctx: 11.4 },
  { id: "approval", delay: 1100, phase: "approval", planDone: 3, ctx: 11.9 },
  { id: "allow", delay: 2400, phase: "testing", planDone: 3, ctx: 11.9 },
  { id: "output", delay: 1400, phase: "testing", planDone: 3, ctx: 12.6 },
  { id: "final", delay: 1300, phase: "done", planDone: 4, ctx: 13.4 },
];

const BEAT_INDEX = Object.fromEntries(BEATS.map((beat, index) => [beat.id, index])) as Record<Beat["id"], number>;

const PLAN_STEPS = [
  "Find where retries are issued",
  "Add exponential backoff with jitter, capped at 30 s",
  "Write tests for delay growth and the cap",
  "Run the billing tests",
];

const PHASE_LABEL: Record<Exclude<Phase, "done">, { text: string; orb: OrbState }> = {
  planning: { text: "Planning", orb: "weaving" },
  reading: { text: "Reading code", orb: "searching" },
  editing: { text: "Editing files", orb: "composing" },
  approval: { text: "Waiting for your approval", orb: "breathing" },
  testing: { text: "Running tests", orb: "solving" },
};

const MODEL = { name: "qwen2.5-coder-14b-instruct", quant: "Q4_K_M", ctxMax: 32 };

const DIFF: Array<{ kind: "ctx" | "add" | "del"; text: string }> = [
  { kind: "ctx", text: "export async function retryWithBackoff<T>(fn: () => Promise<T>) {" },
  { kind: "del", text: "  for (let i = 0; i < 5; i++) {" },
  { kind: "del", text: "    try { return await fn(); } catch { await sleep(1000); }" },
  { kind: "add", text: "  for (let attempt = 0; ; attempt++) {" },
  { kind: "add", text: "    try { return await fn(); } catch (err) {" },
  { kind: "add", text: "      if (attempt >= 5) throw err;" },
  { kind: "add", text: "      const cap = Math.min(30_000, 250 * 2 ** attempt);" },
  { kind: "add", text: "      await sleep(cap * (0.8 + Math.random() * 0.4));" },
  { kind: "add", text: "    }" },
  { kind: "ctx", text: "  }" },
];

function Icon({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true" className={className}>
      {children}
    </svg>
  );
}

function Tool({ icon, name, arg, result }: { icon: IconName; name: string; arg: string; result: string }) {
  return (
    <div className="demo-event flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl bg-white/[0.04] px-3 py-2.5">
      <IconTile name={icon} tone="quiet" size="sm" />
      <span className="font-mono text-[12.5px] font-medium text-coral-soft">{name}</span>
      <span className="min-w-0 truncate font-mono text-[12.5px] text-ink-soft">{arg}</span>
      <span className="text-[13px] text-ink-muted sm:ml-auto">{result}</span>
    </div>
  );
}

function PlanCard({ done }: { done: number }) {
  return (
    <div className="demo-event rounded-2xl bg-white/[0.045] p-4 ring-1 ring-inset ring-white/[0.06]">
      <div className="flex items-center justify-between text-[13.5px]">
        <span className="font-semibold text-ink">Plan</span>
        <span className="num text-ink-muted">
          {done} of {PLAN_STEPS.length} done
        </span>
      </div>
      <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-white/[0.08]" aria-hidden="true">
        <div className="h-full rounded-full bg-gradient-to-r from-coral to-coral-soft transition-[width] duration-500" style={{ width: `${(done / PLAN_STEPS.length) * 100}%` }} />
      </div>
      <ul className="mt-4 space-y-3">
        {PLAN_STEPS.map((step, index) => {
          const state = index < done ? "done" : index === done ? "current" : "todo";
          return (
            <li key={step} className="flex items-start gap-3 text-[14px] leading-[1.45]">
              <span className="mt-[1px] flex h-[19px] w-[19px] flex-none items-center justify-center" aria-hidden="true">
                {state === "done" ? (
                  <span className="flex h-[19px] w-[19px] items-center justify-center rounded-full bg-signal/20 text-signal">
                    <Icon>
                      <path d="M3 7.3l2.7 2.7L11 4.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                    </Icon>
                  </span>
                ) : state === "current" ? (
                  <span className="flex h-[19px] w-[19px] items-center justify-center rounded-full bg-coral/20 ring-1 ring-inset ring-coral/50">
                    <span className="h-2 w-2 rounded-full bg-coral" />
                  </span>
                ) : (
                  <span className="h-[19px] w-[19px] rounded-full ring-1 ring-inset ring-white/[0.16]" />
                )}
              </span>
              <span className={cx(state === "done" ? "text-ink-muted line-through decoration-ink-dim" : "text-ink-soft")}>
                {step}
                <span className="sr-only">{state === "done" ? " (done)" : state === "current" ? " (in progress)" : ""}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function DiffCard() {
  return (
    <div className="demo-event overflow-hidden rounded-2xl bg-canvas-inset/80 ring-1 ring-inset ring-white/[0.07]">
      <div className="flex items-center justify-between gap-3 bg-white/[0.035] px-4 py-2.5">
        <span className="flex min-w-0 items-center gap-2.5">
          <GlyphIcon name="file" size={16} className="text-ink-muted" />
          <span className="min-w-0 truncate font-mono text-[12.5px] text-ink-soft">src/billing/retry.ts</span>
        </span>
        <span className="num flex flex-none gap-2 font-mono text-[12.5px]">
          <span className="text-[#a8d8b8]">+6</span>
          <span className="text-[#e7aaaa]">−2</span>
        </span>
      </div>
      <pre className="scroll-quiet m-0 overflow-x-auto py-2 font-mono text-[12.5px] leading-[1.7]">
        {DIFF.map((line, index) => (
          <div
            key={index}
            className={cx(
              "flex min-w-max px-4",
              line.kind === "add" && "bg-[rgba(122,192,144,0.1)] text-[#a8d8b8]",
              line.kind === "del" && "bg-[rgba(224,112,112,0.1)] text-[#e7aaaa]",
              line.kind === "ctx" && "text-ink-muted",
            )}
          >
            <span className="w-4 flex-none select-none" aria-hidden="true">
              {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
            </span>
            <span className="whitespace-pre">{line.text}</span>
          </div>
        ))}
      </pre>
    </div>
  );
}

function ApprovalCard({ allowed, onAllow }: { allowed: boolean; onAllow: () => void }) {
  return (
    <div
      className={cx(
        "demo-event rounded-2xl p-4 ring-1 ring-inset transition-colors",
        allowed ? "bg-white/[0.045] ring-white/[0.07]" : "bg-[linear-gradient(135deg,rgba(193,95,60,0.16),rgba(193,95,60,0.05))] ring-coral/40",
      )}
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <IconTile name="shield" size="sm" tone={allowed ? "quiet" : "coral"} />
        <span className="text-[14px] font-semibold text-ink">Approve action</span>
        <span className="chip px-2.5 py-0.5 font-mono text-[12px]">run_command</span>
      </div>
      <code className="mt-3 block break-all rounded-xl bg-canvas-inset/90 px-3.5 py-2.5 font-mono text-[12.5px] text-ink-soft">
        npx vitest run src/billing
      </code>
      <div className="mt-3.5 flex items-center gap-2.5 text-[13px]">
        {allowed ? (
          <span className="chip chip-ok">
            <Icon>
              <path d="M2.5 7.5l3 3 6-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </Icon>
            Allowed once
          </span>
        ) : (
          <>
            <button type="button" onClick={onAllow} className="btn-primary h-9 px-5 text-[13.5px]">
              Allow once
            </button>
            <button type="button" disabled className="btn-secondary h-9 px-5 text-[13.5px]">
              Deny
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function TestOutput() {
  const rows = [
    "retries with exponential backoff",
    "adds jitter within ±20%",
    "caps the delay at 30 s",
    "stops after five attempts",
  ];
  return (
    <div className="demo-event rounded-2xl bg-canvas-inset/80 p-4 font-mono text-[12.5px] leading-[1.75] ring-1 ring-inset ring-white/[0.07]">
      {rows.map((row) => (
        <div key={row} className="flex gap-2.5 text-ink-muted">
          <span className="text-signal" aria-hidden="true">
            ✓
          </span>
          <span className="sr-only">Passed:</span>
          <span className="min-w-0">{row}</span>
        </div>
      ))}
      <div className="mt-3 flex items-center gap-3 font-sans text-[13px] text-ink-soft">
        <span>Tests</span>
        <span className="chip chip-ok num px-2.5 py-0.5 font-mono text-[12px]">4 passed (4)</span>
      </div>
    </div>
  );
}

function EngineStrip({ tokS, ctx, running }: { tokS: number; ctx: number; running: boolean }) {
  const fill = Math.min(100, (ctx / MODEL.ctxMax) * 100);
  const chip = "chip px-2.5 py-[3px] font-mono text-[12px]";
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2" aria-label="Engine status">
      <span className={cx(chip, "min-w-0 max-w-full")}>
        <span className="h-1.5 w-1.5 flex-none rounded-full bg-signal" aria-hidden="true" />
        <span className="truncate text-ink-soft">{MODEL.name}</span>
      </span>
      <span className={chip}>{MODEL.quant}</span>
      <span className={cx(chip, "num min-w-[10ch] justify-center")}>{running ? `${tokS.toFixed(1)} tok/s` : "idle"}</span>
      <span className={cx(chip, "num")}>
        <span className="relative h-1.5 w-9 overflow-hidden rounded-full bg-white/[0.1]" aria-hidden="true">
          <span className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-coral to-coral-soft transition-[width] duration-500" style={{ width: `${fill}%` }} />
        </span>
        ctx {ctx.toFixed(1)}k/{MODEL.ctxMax}k
      </span>
    </div>
  );
}

export function AgentDemo() {
  const reduced = useReducedMotion();
  const rootRef = useRef<HTMLDivElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const inView = useInView(rootRef);

  // Reduced motion: show the finished session and let the viewer start it.
  const [step, setStep] = useState(() => (reduced ? BEATS.length : 0));
  const [playing, setPlaying] = useState(() => !reduced);
  const [tick, setTick] = useState(0);

  const finished = step >= BEATS.length;
  const running = playing && !finished && inView;
  const beat = BEATS[Math.min(step, BEATS.length) - 1];
  const phase: Phase = beat?.phase ?? "planning";
  const seen = (id: Beat["id"]) => step > BEAT_INDEX[id];

  useEffect(() => {
    if (!running) return;
    const timer = window.setTimeout(() => setStep((value) => value + 1), BEATS[step].delay);
    return () => window.clearTimeout(timer);
  }, [running, step]);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 650);
    return () => window.clearInterval(timer);
  }, [running]);

  useEffect(() => {
    const el = logRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [step]);

  const toggle = useCallback(() => {
    if (finished) {
      stick.current = true;
      setStep(0);
      setPlaying(true);
    } else {
      setPlaying((value) => !value);
    }
  }, [finished]);

  const allow = useCallback(() => setStep((value) => Math.max(value, BEAT_INDEX.allow + 1)), []);

  const tokS = 41.6 + Math.sin(tick * 1.7) * 2.1 + ((tick * 7) % 5) * 0.15;
  const ctx = beat?.ctx ?? 0;
  const label = phase === "done" ? null : PHASE_LABEL[phase];
  const control = finished ? "Replay" : playing ? "Pause" : "Play";

  return (
    <div ref={rootRef} className="relative isolate">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-x-10 -inset-y-12 -z-10 bg-[radial-gradient(60%_55%_at_50%_45%,rgba(193,95,60,0.3),transparent_72%)]"
      />
      <div
        role="region"
        aria-label="Scripted preview of the OpenLLM Studio agent"
        className="flex h-[640px] w-full flex-col overflow-hidden rounded-[26px] border border-white/[0.1] bg-[linear-gradient(180deg,rgba(41,38,34,0.96)_0%,rgba(28,27,25,0.98)_100%)] shadow-[inset_0_1px_0_rgba(250,249,245,0.08),0_50px_100px_-40px_rgba(0,0,0,0.9),0_30px_90px_-50px_rgba(193,95,60,0.55)] sm:h-[700px]"
      >
        <div className="flex h-[60px] flex-none items-center justify-between gap-3 px-5">
          <div className="flex min-w-0 items-center gap-3">
            <BrandMark size={22} />
            <span className="min-w-0 truncate text-[14px] text-ink-soft">
              <span className="font-mono text-[13px] text-ink">billing-worker</span>
              <span className="mx-2.5 text-ink-dim" aria-hidden="true">/</span>
              Add backoff to retries
            </span>
          </div>
          <button type="button" onClick={toggle} className="btn-secondary h-9 flex-none gap-2 px-4 text-[13px]">
            <Icon>
              {control === "Pause" ? (
                <path d="M4.5 3v8M9.5 3v8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              ) : control === "Play" ? (
                <path d="M4.5 3l6 4-6 4V3z" fill="currentColor" />
              ) : (
                <path d="M2.5 7a4.5 4.5 0 107.8-3M10.5 1.5v3h-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              )}
            </Icon>
            {control}
            <span className="sr-only"> preview</span>
          </button>
        </div>

        <div
          ref={logRef}
          tabIndex={0}
          role="region"
          aria-label="Agent transcript"
          onWheel={(event) => {
            const el = event.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          }}
          onTouchMove={(event) => {
            const el = event.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          }}
          className="scroll-quiet mx-2.5 min-h-0 flex-1 space-y-3 overflow-y-auto rounded-[20px] bg-canvas-inset/55 px-4 py-4 sm:px-5"
        >
          {seen("user") && (
            <div className="demo-event ml-auto max-w-[94%] rounded-[20px] rounded-br-md bg-white/[0.08] px-4 py-3 text-[14px] leading-[1.55] text-ink">
              Retries in the billing worker hammer the API after a 429. Add exponential backoff with jitter and cover it with a test.
            </div>
          )}
          {seen("plan") && <PlanCard done={beat?.planDone ?? 0} />}
          {seen("search") && <Tool icon="search" name="search_code" arg={'"retry"'} result="4 matches in 3 files" />}
          {seen("read") && <Tool icon="file" name="read_file" arg="src/billing/retry.ts" result="41 lines" />}
          {seen("edit") && <DiffCard />}
          {seen("write") && <Tool icon="fileCheck" name="write_file" arg="src/billing/retry.test.ts" result="4 tests" />}
          {seen("approval") && <ApprovalCard allowed={seen("allow")} onAllow={allow} />}
          {seen("output") && <TestOutput />}
          {seen("final") && (
            <p className="demo-event px-1 text-[14px] leading-[1.65] text-ink-soft">
              Retries now wait <code className="rounded-md bg-white/[0.07] px-1.5 py-0.5 font-mono text-[12.5px] text-ink">250 ms × 2ⁿ</code> with ±20% jitter, capped at 30 s, and stop
              after five attempts. All four tests pass. One file edited, one test file added.
            </p>
          )}
        </div>

        <div className="flex-none space-y-3 p-3.5 pt-3">
          <div className="flex h-6 items-center gap-2.5 px-1.5 text-[13px] text-ink-soft" role="status">
            {label ? (
              <>
                <ThinkingOrb state={label.orb} size={20} theme="dark" paused={!running} aria-hidden="true" />
                <span>{label.text}</span>
              </>
            ) : (
              <span className="flex items-center gap-2 text-signal">
                <Icon>
                  <path d="M2.5 7.5l3 3 6-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </Icon>
                Finished
              </span>
            )}
          </div>
          <BorderBeam active={running && !reduced} size="md" colorVariant="sunset" strength={0.85} theme="dark" borderRadius={20}>
            <div
              className={cx(
                "rounded-[20px] border bg-canvas-surface px-4 py-3.5 shadow-[inset_0_1px_0_rgba(250,249,245,0.05)]",
                running && reduced ? "border-coral/50" : "border-white/[0.1]",
              )}
            >
              <p className="mb-3 text-[14px] text-ink-muted">
                {running ? "Working on your task" : "Ask the agent to change something"}
              </p>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
                <span className="chip chip-coral flex-none px-2.5 py-[3px] text-[12px]">
                  <GlyphIcon name="shield" size={13} />
                  Full access
                </span>
                <EngineStrip tokS={tokS} ctx={ctx} running={running && phase !== "approval"} />
              </div>
            </div>
          </BorderBeam>
        </div>
      </div>
      <p className="mt-4 text-center text-[13.5px] text-ink-muted">
        Scripted preview, not a recording. The model, speed and test counts are illustrative.
      </p>
    </div>
  );
}
