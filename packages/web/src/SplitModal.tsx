import { useEffect, useState } from 'react';
import { isValidEnvName, maskValue, type Project, type SplitAssign, type SplitItem, type SplitPlan, type SplitResult } from '@envx/core';
import { errorMessage, type Backend } from './backend';
import { Icon, Modal } from './ui';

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
  const open = [...initial.unsure, ...initial.leftovers];
  const row = (i: SplitItem) => (
    <tr key={i.line}>
      <td className="key mono">
        {i.key}
        <div className="muted small">line {i.line}</div>
      </td>
      <td className="value mono">{show(i.value)}</td>
      <td>
        <input
          list="split-envs"
          placeholder="Leave out"
          aria-label={`Environment for ${i.key} on line ${i.line}`}
          value={assign[i.line] ?? ''}
          onChange={(e) => setAssign((a) => ({ ...a, [i.line]: e.target.value.trim() }))}
          spellCheck={false}
        />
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
          <button className="btn ghost" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || Boolean(error) || plan.envs.length < 2} onClick={apply}>
            {props.secure && <Icon name="lock" size={14} />} Create {plan.envs.length > 1 ? `${plan.envs.length} environments` : 'environments'}
          </button>
        </>
      }
    >
      <div className="split">
        <p className="muted small">
          The variables in effect don't change. The old text is kept as <strong>{initial.source}-original</strong>.
        </p>
        <ul className="split-envs">
          {plan.envs.map((e) => (
            <li key={e.name}>
              <strong>{e.name}</strong> <span className="muted small">{e.keys} keys</span>
              {e.name === plan.current ? (
                <span className="small muted">Today's values</span>
              ) : (
                <span className="small muted mono">
                  {plan.assigned
                    .filter((i) => i.env === e.name)
                    .map((i) => i.key)
                    .join(', ')}
                </span>
              )}
              {e.missing.length > 0 && <span className="small warn-text">No value for {e.missing.join(', ')}</span>}
            </li>
          ))}
        </ul>
        {plan.mixed && <p className="note">Today's values mix several environments, so {plan.current} keeps them exactly as they are.</p>}
        {plan.existing.length > 0 && <p className="note">Not touched, because they already exist: {plan.existing.join(', ')}</p>}
        {open.length > 0 && (
          <>
            <div className="split-head">
              <h3>Where do these belong?</h3>
              <button className="btn ghost small" onClick={() => setReveal((r) => !r)}>
                <Icon name={reveal ? 'eyeOff' : 'eye'} size={14} /> {reveal ? 'Hide values' : 'Show values'}
              </button>
            </div>
            <p className="muted small">envx couldn't tell. Type an environment, or leave the line out.</p>
            <div className="table-wrap">
              <table className="vars-table">
                <tbody>{open.map(row)}</tbody>
              </table>
            </div>
            <datalist id="split-envs">
              {plan.envs.slice(1).map((e) => (
                <option key={e.name} value={e.name} />
              ))}
            </datalist>
          </>
        )}
        {error && <p className="error-text">{error}</p>}
      </div>
    </Modal>
  );
}
