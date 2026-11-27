import { useState, type ReactNode } from "react";
import { cx } from "../lib/cx";

const SIDES = ["Receipts", "Compliance Passport", "Classification", "Connect"];

function Frame({ current, children }: { current: string; children: ReactNode }) {
  return (
    <div className="app-frame" data-ui aria-label={`${current} panel in OpenLLM Studio`}>
      <div className="app-frame__bar">
        <strong>Team &amp; Enterprise</strong>
        <span>Settings</span>
      </div>
      <div className="app-frame__body">
        <div className="app-frame__side" aria-label="Settings sections">
          {SIDES.map((side) => (
            <span key={side} data-current={side === current}>
              {side}
            </span>
          ))}
        </div>
        <div className="app-frame__main">{children}</div>
      </div>
    </div>
  );
}

/** The receipts panel, reproduced from the panel the app ships. */
export function ReceiptsApp() {
  return (
    <Frame current="Receipts">
      <div className="app-frame__head">
        <h3 className="app-frame__title">Action receipts</h3>
        <span className="pill pill--ok">Chain verified</span>
      </div>
      <p className="hash app-frame__meta">root hash 4f8c9a2e…b3a1</p>
      <table className="table">
        <caption>Illustrative rows — legacy rows unsigned</caption>
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">Event</th>
            <th scope="col">Actor</th>
            <th scope="col">Model</th>
            <th scope="col">Decision</th>
            <th scope="col">Signature</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="num">14:02:11</td>
            <td><strong>chat</strong></td>
            <td>analyst@clinic</td>
            <td>llama-3.1-8b (local)</td>
            <td>allow</td>
            <td className="hash">9f2c…41</td>
          </tr>
          <tr>
            <td className="num">14:02:09</td>
            <td><strong>tool.call</strong></td>
            <td>agent:semantic-search</td>
            <td>llama-3.1-8b (local)</td>
            <td>completed</td>
            <td className="hash">3a10…7e</td>
          </tr>
          <tr>
            <td className="num">14:01:52</td>
            <td><strong>routing_decision</strong></td>
            <td>gateway:key-7f3</td>
            <td>cloud:provider</td>
            <td><strong>deny</strong></td>
            <td className="hash">b7d4…09</td>
          </tr>
          <tr>
            <td>legacy</td>
            <td><strong>session.start</strong></td>
            <td>unknown</td>
            <td>—</td>
            <td>—</td>
            <td>Unsigned</td>
          </tr>
        </tbody>
      </table>
      <div className="app-frame__foot">
        <span>A signed deny is evidence too. Prompt text is never stored in a receipt.</span>
        <span className="pill">Export JSON</span>
        <span className="pill">Export CSV</span>
      </div>
    </Frame>
  );
}

/** A working tamper test: the copy changes state when the byte changes. */
export function TamperApp() {
  const [changed, setChanged] = useState(false);
  return (
    <Frame current="Receipts">
      <div className="app-frame__head">
        <h3 className="app-frame__title">Verify a copy</h3>
        <span className={cx("pill", changed ? "" : "pill--ok")}>
          {changed ? "Verification failed" : "Verification passed"}
        </span>
      </div>
      <dl className="ruled">
        <div className="ruled__row">
          <dt>Signature</dt>
          <dd>{changed ? "Invalid on the changed copy" : "Valid against the device key"}</dd>
        </div>
        <div className="ruled__row">
          <dt>Audit chain</dt>
          <dd>{changed ? "Index mismatch, hash does not match" : "Every linked record checks out"}</dd>
        </div>
        <div className="ruled__row">
          <dt>Receipt hash</dt>
          <dd className="mono">{changed ? "4f8c9a2e…b3a2" : "4f8c9a2e…b3a1"}</dd>
        </div>
      </dl>
      <div className="app-frame__foot">
        <span>The original stays untouched. Only the copy is checked.</span>
        <button
          type="button"
          className="btn btn--secondary btn--sm"
          onClick={() => setChanged((value) => !value)}
        >
          {changed ? "Restore the copy" : "Change one byte"}
        </button>
      </div>
    </Frame>
  );
}

/** The Compliance Passport panel, reproduced with its own disclaimer. */
export function PassportApp() {
  const fields: Array<[string, string]> = [
    ["Product", "OpenLLM Studio"],
    ["Data inventory", "Local database and model files"],
    ["Posture", "Local by default"],
    ["Controls", "Classification policy, approval rules"],
    ["Audit chain", "Hash-linked receipts"],
    ["SBOM hash", "sha256: 8d21…c0ef"],
  ];
  return (
    <Frame current="Compliance Passport">
      <div className="app-frame__head">
        <h3 className="app-frame__title">Compliance Passport</h3>
        <span className="pill">Not a certification</span>
      </div>
      <p className="notice">
        Device-generated evidence for an assessor, not a certification or legal advice. Fields are self-reported and
        signed by this device’s key.
      </p>
      <dl className="fields">
        {fields.map(([label, value]) => (
          <div className="field" key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="app-frame__foot">
        <span>Generate, verify, then hand the pack over.</span>
        <span className="pill">Download JSON</span>
        <span className="pill">Download PDF</span>
        <span className="pill">Export TRACE</span>
      </div>
    </Frame>
  );
}
