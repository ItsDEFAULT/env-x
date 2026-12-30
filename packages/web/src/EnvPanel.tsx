import { useEffect, useMemo, useRef, useState } from 'react';
import { diffEnv, isValidKey, maskValue, parseEnv, setVar, toRecord, unsetVar, type Project } from '@envx/core';
import { errorCode, errorMessage, type Backend } from './backend';
import { CopyButton, Icon, Modal, plural, Segmented, useToast } from './ui';

interface Props {
  backend: Backend;
  project: Project;
  env: string;
  /** Bumped by the parent after changes, to reload the text. */
  version: number;
  active: boolean;
  /** Using or changing this env asks for confirmation. */
  secure: boolean;
  envNames: string[];
  onRenamed: (env: string) => void;
  onChanged: () => Promise<void>;
}

type View = 'vars' | 'raw' | 'compare';

export function EnvPanel({ backend, project, env, version, active, secure, envNames, onRenamed, onChanged }: Props) {
  const toast = useToast();
  const [text, setText] = useState<string | null>(null);
  const [view, setView] = useState<View>('vars');
  const [revealAll, setRevealAll] = useState(false);
  const [filter, setFilter] = useState('');
  const [modal, setModal] = useState<'rename' | 'delete' | 'unsecure' | null>(null);
  const [driftRetry, setDriftRetry] = useState<string | null>(null);
  const [secureRetry, setSecureRetry] = useState<{ text: string; force: boolean } | null>(null);

  useEffect(() => {
    backend.readEnv(project.id, env).then(setText, (err) => toast(errorMessage(err), 'error'));
  }, [backend, project.id, env, version, toast]);

  /** Persist a new full text; ask first if the env is secure or the target was edited by hand. */
  async function save(next: string, force = false, confirm = false): Promise<boolean> {
    try {
      await backend.saveEnv(project.id, env, next, { force, confirm });
      setText(next);
      setDriftRetry(null);
      setSecureRetry(null);
      if (active) toast(`Saved ${env} and updated ${project.target}`);
      else toast(`Saved ${env}`);
      await onChanged();
      return true;
    } catch (err) {
      if (errorCode(err) === 'CONFIRM') setSecureRetry({ text: next, force });
      else if (errorCode(err) === 'DRIFT') {
        setSecureRetry(null);
        setDriftRetry(next);
      } else toast(errorMessage(err), 'error');
      return false;
    }
  }

  async function setSecure(next: boolean) {
    try {
      await backend.setSecure(project.id, env, next);
      toast(next ? `${env} now asks for confirmation before it is used or changed` : `${env} is no longer marked secure`);
      setModal(null);
      await onChanged();
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  }

  return (
    <section className="panel">
      <div className="toolbar">
        <Segmented
          label="View"
          value={view}
          onChange={setView}
          options={[
            { value: 'vars', label: 'Variables' },
            { value: 'raw', label: 'Raw' },
            { value: 'compare', label: 'Compare' },
          ]}
        />
        {view !== 'raw' && (
          <input className="filter" placeholder="Filter by name" aria-label="Filter by name" value={filter} onChange={(e) => setFilter(e.target.value)} />
        )}
        <div className="actions">
          {view !== 'raw' && (
            <button className="icon-btn" title={revealAll ? 'Hide values' : 'Show values'} aria-label="Show values" aria-pressed={revealAll} onClick={() => setRevealAll((r) => !r)}>
              <Icon name={revealAll ? 'eyeOff' : 'eye'} />
            </button>
          )}
          <button
            className="icon-btn"
            title={secure ? 'Secure: asks before it is used or changed. Click to remove the mark.' : 'Mark as secure: ask before it is used or changed'}
            aria-label="Secure"
            aria-pressed={secure}
            onClick={() => (secure ? setModal('unsecure') : setSecure(true))}
          >
            <Icon name="lock" />
          </button>
          <button className="icon-btn" title={`Rename ${env}`} aria-label={`Rename ${env}`} onClick={() => setModal('rename')}>
            <Icon name="pencil" />
          </button>
          <button
            className="icon-btn"
            title={active ? 'Switch to another environment before deleting this one' : `Delete ${env}`}
            aria-label={`Delete ${env}`}
            disabled={active}
            onClick={() => setModal('delete')}
          >
            <Icon name="trash" />
          </button>
        </div>
      </div>

      {text === null ? (
        <div className="loading">Loading…</div>
      ) : view === 'vars' ? (
        <VarsView text={text} filter={filter} revealAll={revealAll} onSave={save} />
      ) : view === 'raw' ? (
        <RawView text={text} onSave={save} />
      ) : (
        <CompareView backend={backend} project={project} env={env} text={text} envNames={envNames} filter={filter} revealAll={revealAll} />
      )}

      {driftRetry !== null && (
        <Modal
          title={`${project.target} was edited outside envx`}
          onClose={() => setDriftRetry(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setDriftRetry(null)}>
                Cancel
              </button>
              <button className="btn danger" onClick={() => save(driftRetry, true, secure)}>
                Overwrite {project.target}
              </button>
            </>
          }
        >
          <p>
            Someone (or something) changed <code>{project.target}</code> since envx last wrote it. Saving now replaces those edits.
            To keep them, cancel and use <strong>Save edits now</strong> above first.
          </p>
        </Modal>
      )}
      {secureRetry !== null && (
        <Modal
          title={`Change ${env}?`}
          onClose={() => setSecureRetry(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setSecureRetry(null)}>
                Cancel
              </button>
              <button className="btn primary" onClick={() => save(secureRetry.text, secureRetry.force, true)}>
                <Icon name="lock" size={14} /> <span className="truncate">Save {env}</span>
              </button>
            </>
          }
        >
          <p>
            <strong>{env}</strong> is marked secure. Save your changes to it?
          </p>
        </Modal>
      )}
      {modal === 'unsecure' && (
        <Modal
          title={`Remove the secure mark from ${env}?`}
          onClose={() => setModal(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setModal(null)}>
                Cancel
              </button>
              <button className="btn danger" onClick={() => setSecure(false)}>
                Remove mark
              </button>
            </>
          }
        >
          <p>Using or changing {env} will no longer ask for confirmation, here, in the terminal, or from AI agents.</p>
        </Modal>
      )}
      {modal === 'rename' && (
        <RenameModal
          env={env}
          onClose={() => setModal(null)}
          onRename={async (to) => {
            await backend.renameEnv(project.id, env, to);
            onRenamed(to);
            toast(`Renamed ${env} to ${to}`);
            await onChanged();
          }}
        />
      )}
      {modal === 'delete' && (
        <Modal
          title={`Delete ${env}?`}
          onClose={() => setModal(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setModal(null)}>
                Cancel
              </button>
              <button
                className="btn danger"
                onClick={async () => {
                  try {
                    await backend.deleteEnv(project.id, env, { confirm: true });
                    toast(`Deleted ${env}`);
                    setModal(null);
                    await onChanged();
                  } catch (err) {
                    toast(errorMessage(err), 'error');
                  }
                }}
              >
                Delete
              </button>
            </>
          }
        >
          <p>
            This removes the <strong>{env}</strong> environment and its {plural(parseEnv(text ?? '').length, 'variable')} from envx. This
            can't be undone.
          </p>
        </Modal>
      )}
    </section>
  );
}

// ── variables ───────────────────────────────────────────────────────────────

/** How often each key's value changed since this view opened; a new count restarts the row's highlight. */
function useChanges(entries: { key: string; value: string }[]): Record<string, number> {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const before = useRef(entries);
  useEffect(() => {
    const old = new Map(before.current.map((e) => [e.key, e.value]));
    before.current = entries;
    const changed = entries.filter((e) => old.get(e.key) !== e.value);
    if (changed.length) setCounts((c) => ({ ...c, ...Object.fromEntries(changed.map((e) => [e.key, (c[e.key] ?? 0) + 1])) }));
  }, [entries]);
  return counts;
}

function VarsView({ text, filter, revealAll, onSave }: { text: string; filter: string; revealAll: boolean; onSave: (next: string) => Promise<boolean> }) {
  const entries = useMemo(() => {
    // Show each key once, with its effective (last) value.
    const record = toRecord(text);
    return Object.keys(record).map((key) => ({ key, value: record[key] }));
  }, [text]);
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [newKey, setNewKey] = useState('');
  const [newValue, setNewValue] = useState('');
  const changes = useChanges(entries);

  const shown = entries.filter((e) => e.key.toLowerCase().includes(filter.toLowerCase()));
  const keyError = newKey && !isValidKey(newKey) ? 'Use letters, digits and _ (no spaces), not starting with a digit.' : '';

  const toggle = (key: string) =>
    setRevealed((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  async function add() {
    if (!newKey || keyError) return;
    if (await onSave(setVar(text, newKey, newValue))) {
      setNewKey('');
      setNewValue('');
    }
  }

  return (
    <div className="vars">
      <div className="table-wrap">
        <table>
          <tbody>
            {shown.map(({ key, value }) => {
              const visible = revealAll || revealed.has(key);
              return (
                <tr key={`${key} ${changes[key] ?? 0}`} className={changes[key] ? 'flash' : undefined}>
                  <td className="key mono">{key}</td>
                  <td className="value mono">
                    {editing === key ? (
                      <form
                        className="inline-edit"
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (await onSave(setVar(text, key, draft))) setEditing(null);
                        }}
                      >
                        <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setEditing(null)} spellCheck={false} aria-label={`Value of ${key}`} />
                        <button className="icon-btn" title="Save" aria-label="Save">
                          <Icon name="check" size={14} />
                        </button>
                      </form>
                    ) : value === '' ? (
                      <span className="muted">(empty)</span>
                    ) : visible ? (
                      <span key="shown" className="revealed">{value}</span>
                    ) : (
                      <span key="hidden" className="masked">{maskValue(value)}</span>
                    )}
                  </td>
                  <td className="row-actions">
                    {editing !== key && (
                      <>
                        {!revealAll && value !== '' && (
                          <button className="icon-btn" title={visible ? `Hide ${key}` : `Show ${key}`} aria-label={visible ? `Hide ${key}` : `Show ${key}`} onClick={() => toggle(key)}>
                            <Icon name={visible ? 'eyeOff' : 'eye'} size={14} />
                          </button>
                        )}
                        <CopyButton text={value} />
                        <button
                          className="icon-btn"
                          title={`Edit ${key}`}
                          aria-label={`Edit ${key}`}
                          onClick={() => {
                            setEditing(key);
                            setDraft(value);
                          }}
                        >
                          <Icon name="pencil" size={14} />
                        </button>
                        <button className="icon-btn" title={`Remove ${key}`} aria-label={`Remove ${key}`} onClick={() => onSave(unsetVar(text, key))}>
                          <Icon name="trash" size={14} />
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
            {shown.length === 0 && (
              <tr>
                <td colSpan={3} className="muted">
                  {entries.length === 0 ? 'No variables yet. Add the first one below.' : `No variable matches "${filter}".`}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <form
        className="add-var"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input className="mono" placeholder="NEW_KEY" aria-label="New variable name" value={newKey} onChange={(e) => setNewKey(e.target.value.trim())} spellCheck={false} aria-invalid={Boolean(keyError)} />
        <input className="mono" placeholder="value" aria-label="New variable value" value={newValue} onChange={(e) => setNewValue(e.target.value)} spellCheck={false} />
        <button className="btn" disabled={!newKey || Boolean(keyError)}>
          <Icon name="plus" size={14} /> Add
        </button>
      </form>
      {keyError && <p className="error-text small">{keyError}</p>}
    </div>
  );
}

// ── raw ─────────────────────────────────────────────────────────────────────

function RawView({ text, onSave }: { text: string; onSave: (next: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState(text);
  useEffect(() => setDraft(text), [text]);
  const dirty = draft !== text;
  return (
    <div className="raw">
      <textarea
        className="mono"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 's') {
            e.preventDefault();
            if (dirty) onSave(draft);
          }
        }}
        spellCheck={false}
        rows={Math.min(28, Math.max(10, draft.split('\n').length + 2))}
        aria-label="Environment file"
      />
      <div className="raw-foot">
        <span className="muted small">{dirty ? 'Unsaved changes · Ctrl/⌘ + S to save' : 'Comments and ordering are kept exactly as written.'}</span>
        <button className="btn ghost" disabled={!dirty} onClick={() => setDraft(text)}>
          Revert
        </button>
        <button className="btn primary" disabled={!dirty} onClick={() => onSave(draft)}>
          Save
        </button>
      </div>
    </div>
  );
}

// ── compare ─────────────────────────────────────────────────────────────────

function CompareView(props: { backend: Backend; project: Project; env: string; text: string; envNames: string[]; filter: string; revealAll: boolean }) {
  const others = props.envNames.filter((e) => e !== props.env);
  const [other, setOther] = useState(others[0] ?? '');
  const [otherText, setOtherText] = useState<string | null>(null);

  useEffect(() => {
    if (!other) return;
    setOtherText(null);
    props.backend.readEnv(props.project.id, other).then(setOtherText, () => setOtherText(''));
  }, [props.backend, props.project.id, other]);

  if (!other) return <p className="muted">There is nothing to compare with yet. Create a second environment first.</p>;

  const a = toRecord(props.text);
  const b = toRecord(otherText ?? '');
  const d = otherText === null ? null : diffEnv(props.text, otherText);
  const show = (v: string | undefined) => (v === undefined ? '—' : v === '' ? '(empty)' : props.revealAll ? v : maskValue(v));
  const rows = d
    ? [
        ...d.changed.map((k) => ({ k, kind: 'changed' })),
        ...d.removed.map((k) => ({ k, kind: 'only-here' })),
        ...d.added.map((k) => ({ k, kind: 'only-there' })),
        ...d.unchanged.map((k) => ({ k, kind: 'same' })),
      ].filter((r) => r.k.toLowerCase().includes(props.filter.toLowerCase()))
    : [];
  const how: Record<string, string> = { changed: 'differs', 'only-here': `only in ${props.env}`, 'only-there': `only in ${other}`, same: 'same' };

  return (
    <div className="compare">
      <div className="compare-head">
        <strong>{props.env}</strong>
        <span className="muted">and</span>
        <select aria-label="Compare with" value={other} onChange={(e) => setOther(e.target.value)}>
          {others.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
        {d && (
          <span className="muted small">
            {d.changed.length + d.removed.length + d.added.length === 0
              ? 'Both have the same variables and values.'
              : `${d.changed.length + d.removed.length + d.added.length} of ${plural(Object.keys({ ...a, ...b }).length, 'variable')} differ.`}
          </span>
        )}
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>{props.env}</th>
              <th>{other}</th>
              <th>
                <span className="sr-only">Difference</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ k, kind }) => (
              <tr key={k} className={kind}>
                <td className="key mono">{k}</td>
                <td className="value mono">{show(a[k])}</td>
                <td className="value mono">{show(b[k])}</td>
                <td className="how">{how[kind]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function RenameModal(props: { env: string; onClose: () => void; onRename: (to: string) => Promise<void> }) {
  const [name, setName] = useState(props.env);
  const [error, setError] = useState('');
  const submit = async () => {
    try {
      await props.onRename(name.trim());
      props.onClose();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <Modal
      title={`Rename ${props.env}`}
      onClose={props.onClose}
      footer={
        <>
          <button className="btn ghost" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!name.trim() || name.trim() === props.env} onClick={submit}>
            Rename
          </button>
        </>
      }
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label>
          <span>New name</span>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} />
        </label>
        {error && <p className="error-text">{error}</p>}
        <button hidden />
      </form>
    </Modal>
  );
}
