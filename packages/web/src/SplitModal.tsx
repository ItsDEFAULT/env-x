import { useEffect, useState } from 'react';
import { isValidEnvName, maskValue, type Project, type SplitAssign, type SplitItem, type SplitPlan, type SplitResult } from '@envx/core';
import { errorMessage, type Backend } from './backend';
import { Icon, Modal, plural, toneOf } from './ui';

/** Review how one commented `.env` splits into environments, and say where the unclear lines go. */
export function SplitModal(props: {
  backend: Backend;
  project: Project;
  initial: SplitPlan;
  secure: boolean;
  onClose: () => void;
  onDone: (r: SplitResult) => Promise<void>;
}) {
  const { backend, project, initial } = props;
  const [assign, setAssign] = useState<SplitAssign>({});
  const [plan, setPlan] = useState(initial);
  const [reveal, setReveal] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    // A half-typed name is not an answer yet.
    const ready = Object.fromEntries(Object.entries(assign).filter(([, env]) => env === '' || isValidEnvName(env)));
    backend.planSplit(project.id, { env: initial.source, assign: ready }).then(
      (next) => {
        if (!current || !next) return;
        setPlan(next);
        setError('');
      },
      (err) => current && setError(errorMessage(err)),
    );
    return () => {
      current = false;
    };
  }, [backend, project.id, initial.source, assign]);

  async function apply() {
    setBusy(true);
    try {
      await props.onDone(await backend.applySplit(project.id, { env: initial.source, assign, confirm: true }));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  const show = (v: string) => (v === '' ? '(empty)' : reveal ? v : maskValue(v));
  // Lines keep their row while the user types, wherever the plan puts them next.
  const suggested = initial.unsure.filter((i) => i.suggested);
  const open = [...initial.unsure.filter((i) => !i.suggested), ...initial.leftovers];
  const pending = suggested.filter((i) => assign[i.line] === undefined);
  /** Rejecting leaves a line out, unless the user then types where it does belong. */
  const decide = (items: SplitItem[], approve: boolean) =>
    setAssign((a) => ({ ...a, ...Object.fromEntries(items.map((i) => [i.line, approve ? i.suggested! : ''])) }));
  const row = (i: SplitItem) => (
    <tr key={i.line}>
      <td className="key">
        <span className="mono">{i.key}</span>
        <div className="muted small line">line {i.line}</div>
        {i.conflict && <div className="warn-text small line">{i.conflict}</div>}
        {i.suggested && (
          <div className="small line">
            Probably <strong>{i.suggested}</strong>, {i.because}
          </div>
        )}
      </td>
      <td className="value mono">{show(i.value)}</td>
      <td>
        {i.suggested && assign[i.line] === undefined ? (
          <div className="decide">
            <button className="btn small" aria-label={`Approve ${i.suggested} for ${i.key} on line ${i.line}`} onClick={() => decide([i], true)}>
              Approve
            </button>
            <button className="btn small ghost" aria-label={`Reject ${i.suggested} for ${i.key} on line ${i.line}`} onClick={() => decide([i], false)}>
              Reject
            </button>
          </div>
        ) : (
          <input
            list="split-envs"
            placeholder={i.active ? 'Keep as it is' : 'Leave out'}
            aria-label={`Environment for ${i.key} on line ${i.line}`}
            value={assign[i.line] ?? ''}
            onChange={(e) => setAssign((a) => ({ ...a, [i.line]: e.target.value.trim() }))}
            spellCheck={false}
          />
        )}
      </td>
    </tr>
  );

  return (
    <Modal
      title={`Split ${initial.source} into environments`}
      onClose={props.onClose}
      wide
      footer={
        <>
          {pending.length > 0 && <span className="muted small grow">{plural(pending.length, 'suggestion')} left to approve or reject</span>}
          <button className="btn ghost" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || Boolean(error) || pending.length > 0 || plan.envs.length < 2} onClick={apply}>
            {props.secure && <Icon name="lock" size={14} />} Create {plan.envs.length > 1 ? `${plan.envs.length} environments` : 'environments'}
          </button>
        </>
      }
    >
      <div className="split">
        <p className="muted small">
          The variables in effect don't change. The old text is kept as <strong>{initial.source}-original</strong>.
        </p>
        <table className="split-envs">
          <tbody>
            {plan.envs.map((e) => (
              <tr key={e.name} className={toneOf(e.name)}>
                <td>
                  <span className="lamp" />
                  <strong>{e.name}</strong>
                </td>
                <td className="muted">{plural(e.keys, 'variable')}</td>
                <td>
                  {e.name === plan.current
                    ? "Today's values"
                    : `Its own ${plan.assigned
                        .filter((i) => i.env === e.name)
                        .map((i) => i.key)
                        .join(', ')}`}
                  {e.missing.length > 0 && <div className="warn-text">No value for {e.missing.join(', ')}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {plan.mixed && <p className="warn-text">Today's values mix several environments, so {plan.current} keeps them exactly as they are.</p>}
        {plan.existing.length > 0 && <p className="warn-text">Not touched, because they already exist: {plan.existing.join(', ')}</p>}
        {(suggested.length > 0 || open.length > 0) && (
          <button className="btn ghost small reveal" onClick={() => setReveal((r) => !r)}>
            <Icon name={reveal ? 'eyeOff' : 'eye'} size={14} /> {reveal ? 'Hide values' : 'Show values'}
          </button>
        )}
        {suggested.length > 0 && (
          <>
            <div className="split-head">
              <h3>Are these right?</h3>
              {pending.length > 1 && (
                <div className="row">
                  <button className="btn small" onClick={() => decide(pending, true)}>
                    Approve all
                  </button>
                  <button className="btn small ghost" onClick={() => decide(pending, false)}>
                    Reject all
                  </button>
                </div>
              )}
            </div>
            <p className="muted small">These name no environment themselves, so envx went by the lines around them.</p>
            <div className="table-wrap">
              <table className="split-open">
                <tbody>{suggested.map(row)}</tbody>
              </table>
            </div>
          </>
        )}
        {open.length > 0 && (
          <>
            <h3>Where do these belong?</h3>
            <p className="muted small">envx couldn't tell. Type an environment, or leave the line out.</p>
            <div className="table-wrap">
              <table className="split-open">
                <tbody>{open.map(row)}</tbody>
              </table>
            </div>
          </>
        )}
        <datalist id="split-envs">
          {plan.envs.slice(1).map((e) => (
            <option key={e.name} value={e.name} />
          ))}
        </datalist>
        {error && <p className="error-text">{error}</p>}
      </div>
    </Modal>
  );
}
