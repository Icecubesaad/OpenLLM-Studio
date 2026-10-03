import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { BorderBeam } from "border-beam";
import { ThinkingOrb, type OrbState } from "thinking-orbs";
import { BrandMark } from "./Brand";
import { cx } from "./ui";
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

function Tool({ name, arg, result }: { name: string; arg: string; result: string }) {
  return (
    <div className="demo-event flex min-w-0 flex-wrap items-baseline gap-x-2 font-mono text-[12px] leading-5">
      <span className="text-coral-soft">{name}</span>
      <span className="min-w-0 truncate text-ink-soft">{arg}</span>
      <span className="text-ink-muted">{result}</span>
    </div>
  );
}

function PlanCard({ done }: { done: number }) {
  return (
    <div className="demo-event rounded-control border border-canvas-hairline-strong bg-canvas-raised p-3.5">
      <div className="mb-2.5 flex items-center justify-between text-[12px]">
        <span className="font-medium text-ink-soft">Plan</span>
        <span className="num text-ink-muted">
          {done} of {PLAN_STEPS.length} done
        </span>
      </div>
      <ul className="space-y-2">
        {PLAN_STEPS.map((step, index) => {
          const state = index < done ? "done" : index === done ? "current" : "todo";
          return (
            <li key={step} className="flex items-start gap-2.5 text-[13px] leading-[1.4]">
              <span className="mt-[2px] flex h-4 w-4 flex-none items-center justify-center" aria-hidden="true">
                {state === "done" ? (
                  <Icon className="text-signal">
                    <path d="M2.5 7.5l3 3 6-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  </Icon>
                ) : state === "current" ? (
                  <span className="h-2 w-2 rounded-full bg-coral" />
                ) : (
                  <span className="h-2.5 w-2.5 rounded-full border border-canvas-hairline-strong" />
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
    <div className="demo-event overflow-hidden rounded-control border border-canvas-hairline-strong bg-canvas-inset">
      <div className="flex items-center justify-between gap-3 border-b border-canvas-hairline px-3 py-2 text-[12px]">
        <span className="min-w-0 truncate font-mono text-ink-soft">src/billing/retry.ts</span>
        <span className="num flex-none font-mono">
          <span className="text-[#a8d8b8]">+6</span> <span className="text-[#e7aaaa]">−2</span>
        </span>
      </div>
      <pre className="scroll-quiet m-0 overflow-x-auto py-1.5 font-mono text-[12px] leading-[1.6]">
        {DIFF.map((line, index) => (
          <div
            key={index}
            className={cx(
              "flex min-w-max px-3",
              line.kind === "add" && "bg-[rgba(122,192,144,0.09)] text-[#a8d8b8]",
              line.kind === "del" && "bg-[rgba(224,112,112,0.09)] text-[#e7aaaa]",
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
        "demo-event rounded-control border bg-canvas-raised p-3.5 transition-colors",
        allowed ? "border-canvas-hairline-strong" : "border-coral/50",
      )}
    >
      <div className="flex flex-wrap items-center gap-2 text-[12px]">
        <span className="font-medium text-ink-soft">Approve action</span>
        <span className="rounded-chip bg-canvas-elevated px-1.5 py-0.5 font-mono text-[11px] text-ink-muted">run_command</span>
      </div>
      <code className="mt-2.5 block break-all rounded-chip bg-canvas-inset px-2.5 py-2 font-mono text-[12px] text-ink-soft">
        npx vitest run src/billing
      </code>
      <div className="mt-3 flex items-center gap-2 text-[12px]">
        {allowed ? (
          <span className="flex items-center gap-1.5 text-signal">
            <Icon>
              <path d="M2.5 7.5l3 3 6-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </Icon>
            Allowed once
          </span>
        ) : (
          <>
            <button
              type="button"
              onClick={onAllow}
              className="rounded-chip bg-signal/20 px-3 py-1.5 font-medium text-signal transition-colors hover:bg-signal/30"
            >
              Allow once
            </button>
            <button type="button" disabled className="rounded-chip bg-canvas-elevated px-3 py-1.5 font-medium text-ink-muted opacity-60">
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
    <div className="demo-event rounded-control border border-canvas-hairline bg-canvas-inset px-3 py-2.5 font-mono text-[12px] leading-[1.7]">
      {rows.map((row) => (
        <div key={row} className="flex gap-2 text-ink-muted">
          <span className="text-signal" aria-hidden="true">
            ✓
          </span>
          <span className="sr-only">Passed:</span>
          <span className="min-w-0">{row}</span>
        </div>
      ))}
      <div className="mt-1.5 flex gap-3 border-t border-canvas-hairline pt-1.5 text-ink-soft">
        <span>Tests</span>
        <span className="num text-signal">4 passed (4)</span>
      </div>
    </div>
  );
}

function EngineStrip({ tokS, ctx, running }: { tokS: number; ctx: number; running: boolean }) {
  const fill = Math.min(100, (ctx / MODEL.ctxMax) * 100);
  return (
    <div
      className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-ink-muted"
      aria-label="Engine status"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="h-1.5 w-1.5 flex-none rounded-full bg-signal" aria-hidden="true" />
        <span className="truncate text-ink-soft">{MODEL.name}</span>
      </span>
      <span className="sm:border-l sm:border-canvas-hairline-strong sm:pl-3">{MODEL.quant}</span>
      <span className="num min-w-[7.5ch] sm:border-l sm:border-canvas-hairline-strong sm:pl-3">
        {running ? `${tokS.toFixed(1)} tok/s` : "idle"}
      </span>
      <span className="num flex items-center gap-2 sm:border-l sm:border-canvas-hairline-strong sm:pl-3">
        <span className="relative h-1 w-10 overflow-hidden rounded-full bg-canvas-elevated" aria-hidden="true">
          <span className="absolute inset-y-0 left-0 rounded-full bg-coral transition-[width] duration-500" style={{ width: `${fill}%` }} />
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
    <div ref={rootRef}>
      <div
        role="region"
        aria-label="Scripted preview of the OpenLLM Studio agent"
        className="flex h-[620px] w-full flex-col overflow-hidden rounded-focal border border-canvas-hairline-strong bg-canvas-raised shadow-[0_30px_80px_-30px_rgba(0,0,0,0.7)] sm:h-[680px]"
      >
        <div className="flex h-11 flex-none items-center justify-between gap-3 border-b border-canvas-hairline bg-canvas-raised px-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandMark size={18} />
            <span className="min-w-0 truncate text-[13px] text-ink-soft">
              <span className="font-mono text-ink">billing-worker</span>
              <span className="mx-2 text-ink-dim" aria-hidden="true">/</span>
              Add backoff to retries
            </span>
          </div>
          <button
            type="button"
            onClick={toggle}
            className="flex h-7 flex-none items-center gap-1.5 rounded-chip border border-canvas-hairline-strong px-2.5 text-[12px] text-ink-soft transition-colors hover:bg-canvas-elevated hover:text-ink"
          >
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
          className="scroll-quiet min-h-0 flex-1 space-y-3 overflow-y-auto bg-canvas px-4 py-4"
        >
          {seen("user") && (
            <div className="demo-event rounded-control bg-canvas-surface px-3.5 py-2.5 text-[13px] leading-[1.5] text-ink">
              Retries in the billing worker hammer the API after a 429. Add exponential backoff with jitter and cover it with a test.
            </div>
          )}
          {seen("plan") && <PlanCard done={beat?.planDone ?? 0} />}
          {seen("search") && <Tool name="search_code" arg={'"retry"'} result="4 matches in 3 files" />}
          {seen("read") && <Tool name="read_file" arg="src/billing/retry.ts" result="41 lines" />}
          {seen("edit") && <DiffCard />}
          {seen("write") && <Tool name="write_file" arg="src/billing/retry.test.ts" result="4 tests" />}
          {seen("approval") && <ApprovalCard allowed={seen("allow")} onAllow={allow} />}
          {seen("output") && <TestOutput />}
          {seen("final") && (
            <p className="demo-event text-[13px] leading-[1.55] text-ink-soft">
              Retries now wait <code className="font-mono text-[12px] text-ink">250 ms × 2ⁿ</code> with ±20% jitter, capped at 30 s, and stop
              after five attempts. All four tests pass. One file edited, one test file added.
            </p>
          )}
        </div>

        <div className="flex-none space-y-2.5 border-t border-canvas-hairline bg-canvas-raised p-3">
          <div className="flex h-5 items-center gap-2 text-[12px] text-ink-muted" role="status">
            {label ? (
              <>
                <ThinkingOrb state={label.orb} size={20} theme="dark" paused={!running} aria-hidden="true" />
                <span>{label.text}</span>
              </>
            ) : (
              <span className="flex items-center gap-1.5 text-signal">
                <Icon>
                  <path d="M2.5 7.5l3 3 6-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </Icon>
                Finished
              </span>
            )}
          </div>
          <BorderBeam active={running && !reduced} size="md" colorVariant="sunset" strength={0.85} theme="dark">
            <div
              className={cx(
                "rounded-focal border bg-canvas-surface px-3.5 py-3",
                running && reduced ? "border-coral/50" : "border-canvas-hairline-strong",
              )}
            >
              <p className="mb-3 text-[13px] text-ink-muted">
                {running ? "Working on your task" : "Ask the agent to change something"}
              </p>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="flex-none rounded-chip bg-canvas-elevated px-2 py-1 text-[11px] font-medium text-ink-soft">Full access</span>
                <EngineStrip tokS={tokS} ctx={ctx} running={running && phase !== "approval"} />
              </div>
            </div>
          </BorderBeam>
        </div>
      </div>
      <p className="mt-3 text-[13px] text-ink-muted">
        Scripted preview, not a recording. The model, speed and test counts are illustrative.
      </p>
    </div>
  );
}
