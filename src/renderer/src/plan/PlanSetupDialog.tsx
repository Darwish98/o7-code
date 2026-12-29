import { ErrorNote } from '../components/SignIn'
import { useEffect, useState, type JSX } from "react";
import { PLAN_FILE, PLANNING_DIR } from "../../../shared/flows/patterns";
import { InterviewPane } from "./InterviewPane";
import { Journey } from "./Journey";
import { Icon } from "../components/Icon";
import { journeyOf, type JourneyStep } from "../../../shared/plan/journey";
import { templateMarkdown } from "../../../shared/plan/planTemplate";
import type { RunEvent } from "../../../shared/flows/runs";

export interface PlanSetupTarget {
  projectId: string;
  projectName: string;
}

/** Resolves once `runId` has a `run.finished` event (live, or already in the
 *  stored log if it finished before this could subscribe). Same shape as
 *  LandAllDialog's - both wait on a run without depending on RunsProvider's
 *  own React state, so it works even if this dialog is closed mid-wait. */
function waitForFinish(
  runId: string,
): Promise<Extract<RunEvent, { type: "run.finished" }>> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (e: Extract<RunEvent, { type: "run.finished" }>): void => {
      if (settled) return;
      settled = true;
      off();
      resolve(e);
    };
    const off = window.agentShip.onRunEvent((e) => {
      if (e.runId === runId && e.type === "run.finished") finish(e);
    });
    void window.agentShip.listRuns().then((list) => {
      const fin = list
        .find((r) => r.runId === runId)
        ?.events.find(
          (e): e is Extract<RunEvent, { type: "run.finished" }> =>
            e.type === "run.finished",
        );
      if (fin) finish(fin);
    });
  });
}

/**
 * Shown when the Board's Autopilot switch is flipped on for a project that
 * has no plan yet. Gets one of two ways: paste one you already wrote, or
 * describe the idea and have an agent expand it into one. Either way, once
 * PLAN.md exists `onReady` hands off to the normal run confirmation - this
 * dialog's only job is getting a plan to exist, never starting Autopilot
 * itself.
 */
export function PlanSetupDialog({
  target,
  onClose,
  onReady,
}: {
  target: PlanSetupTarget;
  onClose: () => void;
  onReady: () => void;
}): JSX.Element {
  const [tab, setTab] = useState<"interview" | "idea" | "paste">("interview");
  /** The step of the journey the interview is on. */
  const [step, setStep] = useState<JourneyStep>("describe");
  /** The finished plan, laid out to read before it is saved. */
  const [reading, setReading] = useState(false);
  const [idea, setIdea] = useState("");
  const [pasted, setPasted] = useState("");
  const [busy, setBusy] = useState(false);
  const [ivBusy, setIvBusy] = useState(false);
  const locked = busy || ivBusy;
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape" && !locked) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, locked]);

  async function savePasted(): Promise<void> {
    if (!pasted.trim()) return;
    setBusy(true);
    setError("");
    const r = await window.agentShip.savePlan(target.projectId, pasted);
    setBusy(false);
    if (r.ok) onReady();
    else setError(r.error ?? "Could not save the plan.");
  }

  async function generate(): Promise<void> {
    if (!idea.trim()) return;
    setBusy(true);
    setError("");
    setStage("Writing the plan…");
    const started = await window.agentShip.generatePlan(target.projectId, idea);
    if (!started.ok) {
      setBusy(false);
      setStage("");
      setError(started.error);
      return;
    }
    const fin = await waitForFinish(started.runId);
    setBusy(false);
    setStage("");
    if (fin.status === "passed") onReady();
    else
      setError(
        `Could not write the plan: ${fin.reason || fin.status}. You can watch it on the Board, or try again.`,
      );
  }

  return (
    <div className="ps" role="dialog" aria-modal="true" aria-label={`Plan ${target.projectName}`}>
      <header className="ps-head">
        <h2>{target.projectName}</h2>
        <Journey journey={journeyOf({ hasPlan: false, run: null, at: tab === "interview" ? step : "describe" })} />
        <button type="button" className="btn btn-ghost pm-close" aria-label="Close" title={locked ? "Busy: wait a moment" : "Close"} disabled={locked} onClick={onClose}>
          <Icon name="x" size={16} />
        </button>
      </header>
      <div className={`ps-body${tab !== "interview" || step === "describe" ? "" : reading ? " ps-body-wide" : " ps-body-stage"}`}>
        {(tab !== "interview" || step === "describe") && (
        <div className="ps-tabs" role="tablist" aria-label="How to start">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "interview"}
            className={`ps-tab${tab === "interview" ? " ps-tab-on" : ""}`}
            disabled={locked}
            onClick={() => setTab("interview")}
          >
            Interview me
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "idea"}
            className={`ps-tab${tab === "idea" ? " ps-tab-on" : ""}`}
            disabled={locked}
            onClick={() => setTab("idea")}
          >
            Skip the questions
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "paste"}
            className={`ps-tab${tab === "paste" ? " ps-tab-on" : ""}`}
            disabled={locked}
            onClick={() => setTab("paste")}
          >
            I have a plan
          </button>
        </div>
        )}

        {/* Stays mounted behind the other tabs so a half-done interview survives a look at them. */}
        <div className="ps-interview" hidden={tab !== "interview"}>
          <InterviewPane
            projectId={target.projectId}
            projectName={target.projectName}
            onBusy={setIvBusy}
            onWritten={onReady}
            onClose={onClose}
            onPhase={(ph, planned) => {
              setStep(ph === "intro" ? "describe" : ph === "preview" || planned ? "plan" : "pick");
              setReading(ph === "preview");
            }}
          />
        </div>

        {tab === "interview" ? null : tab === "idea" ? (
          <>
            <p className="rd-note">
              No questions: an agent turns your description into a plan of
              small tasks, each tested before it ships, and writes the overview
              and design notes behind it in <code>{PLANNING_DIR}/</code>. It
              costs at most $2 of your usage. You approve the plan before
              anything is built.
            </p>
            <label className="modal-field">
              The idea
              <textarea
                rows={5}
                placeholder="e.g. Add dark mode support across the app, driven by a single setting."
                value={idea}
                disabled={busy}
                onChange={(e) => setIdea(e.target.value)}
              />
            </label>
          </>
        ) : (
          <>
            <p className="rd-note">
              Saved as your plan (<code>{PLAN_FILE}</code>) exactly as written.
              Nothing is generated or changed.{" "}
              <button
                type="button"
                className="btn"
                disabled={busy || !!pasted.trim()}
                onClick={() =>
                  setPasted(templateMarkdown("plan", target.projectName))
                }
              >
                Start from the template
              </button>
            </p>
            <label className="modal-field">
              Plan text
              <textarea
                rows={10}
                placeholder="Paste your plan here."
                value={pasted}
                disabled={busy}
                onChange={(e) => setPasted(e.target.value)}
              />
            </label>
          </>
        )}

        {tab !== "interview" && stage && <p className="rd-note">{stage}</p>}
        {tab !== "interview" && error && (
          <ErrorNote text={error} />
        )}

        {tab !== "interview" && (
          <div className="modal-actions">
            <button
              type="button"
              className="btn"
              disabled={locked}
              onClick={onClose}
            >
              Cancel
            </button>
            {tab === "idea" ? (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !idea.trim()}
                onClick={() => void generate()}
              >
                {busy ? "Writing…" : "Generate the plan"}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !pasted.trim()}
                onClick={() => void savePasted()}
              >
                {busy ? "Saving…" : "Save the plan"}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
