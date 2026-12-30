import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { canonicalEnv } from '@envx/core';

// ── icons ───────────────────────────────────────────────────────────────────

const PATHS: Record<string, string> = {
  plus: 'M12 5v14M5 12h14',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  eyeOff: 'M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.2M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a9.6 9.6 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3',
  pencil: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  check: 'M5 12l5 5L20 7',
  x: 'M6 6l12 12M18 6L6 18',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  terminal: 'M4 17l6-5-6-5M12 19h8',
  bot: 'M12 8V4M8 4h8M5 8h14v11H5zM9 13h.01M15 13h.01M2 13v3M22 13v3',
  download: 'M12 4v12M6 11l6 6 6-6M4 20h16',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  alert: 'M12 9v4M12 17h.01M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  diff: 'M6 3v12M18 9v12M3 6h6M15 18h6M6 21a3 3 0 1 0 0-6M18 3a3 3 0 1 0 0 6',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4',
  arrowUp: 'M12 19V5M5 12l7-7 7 7',
  file: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  monitor: 'M3 5h18v11H3zM9 20h6M12 16v4',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
};

export function Icon({ name, size = 16 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

// ── modal ───────────────────────────────────────────────────────────────────

export function Modal(props: {
  title: string;
  /** Omit to make the dialog impossible to dismiss (no close button, Escape or backdrop click). */
  onClose?: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    // Keep an input the content focused itself (autoFocus); otherwise focus the dialog, not
    // whatever showModal() picks first (e.g. a scrollable code block).
    const wanted = document.activeElement;
    dialog.showModal();
    if (wanted instanceof HTMLElement && wanted !== document.body && dialog.contains(wanted)) wanted.focus();
    else dialog.focus();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={props.wide ? 'modal wide' : 'modal'}
      onCancel={(e) => {
        e.preventDefault();
        props.onClose?.();
      }}
      onClick={(e) => e.target === ref.current && props.onClose?.()}
    >
      <div className="modal-head">
        <h2>{props.title}</h2>
        {props.onClose && (
          <button className="icon-btn" onClick={props.onClose} aria-label="Close">
            <Icon name="x" />
          </button>
        )}
      </div>
      <div className="modal-body">{props.children}</div>
      {props.footer && <div className="modal-foot">{props.footer}</div>}
    </dialog>
  );
}

// ── toasts ──────────────────────────────────────────────────────────────────

type Toast = { id: number; text: string; tone: 'ok' | 'warn' | 'error'; leaving?: boolean };
const TOAST_TONE = { ok: 'tone-local', warn: 'tone-staging', error: 'tone-production' };
const TOAST_EXIT_MS = 260;
const ToastContext = createContext<(text: string, tone?: Toast['tone']) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: Toast['tone'] = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, tone }]);
    const life = tone === 'error' ? 7000 : 3500;
    setTimeout(() => setToasts((t) => t.map((x) => (x.id === id ? { ...x, leaving: true } : x))), life);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), life + TOAST_EXIT_MS);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${TOAST_TONE[t.tone]} ${t.leaving ? 'leaving' : ''}`}>
            <Icon name={t.tone === 'ok' ? 'check' : 'alert'} size={15} />
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);

// ── environments ────────────────────────────────────────────────────────────

const TONES: Record<string, string> = { local: 'local', development: 'local', staging: 'staging', production: 'production' };
const TEST_ENVS = ['test', 'qa', 'uat', 'preview', 'sandbox', 'demo', 'beta'];

/** Color class of an environment, the same everywhere. `production.local` and `production-edits` count as production. */
export function toneOf(env: string | null): string {
  const name = canonicalEnv((env ?? '').split(/[.-]/)[0]);
  return `tone-${TONES[name] ?? (TEST_ENVS.includes(name) ? 'test' : 'other')}`;
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ── movement ────────────────────────────────────────────────────────────────

/**
 * Lets markers inside a container glide to the element they mark. The child with `data-on` places
 * `.thumb`, the one with `data-live` places `.live`; CSS does the moving.
 */
export function useGlide<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const box = ref.current!;
    const place = () => {
      for (const [mark, prefix] of [['data-on', '--'], ['data-live', '--live-']]) {
        const el = box.querySelector<HTMLElement>(`[${mark}]`);
        box.toggleAttribute(mark, el !== null);
        if (!el) continue;
        for (const [name, px] of [['x', el.offsetLeft], ['y', el.offsetTop], ['w', el.offsetWidth], ['h', el.offsetHeight]]) {
          box.style.setProperty(`${prefix}${name}`, `${px}px`);
        }
      }
    };
    place();
    // Markers appear in place the first time and only travel after that.
    const frame = requestAnimationFrame(() => box.setAttribute('data-ready', ''));
    const watch = new ResizeObserver(place);
    for (const el of [box, ...box.children]) watch.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
    };
  });
  return ref;
}

export function Segmented<T extends string>(props: {
  label: string;
  value: T;
  options: { value: T; label: string; icon?: string }[];
  onChange: (value: T) => void;
}) {
  const ref = useGlide<HTMLDivElement>();
  const icons = props.options.every((o) => o.icon);
  return (
    <div ref={ref} className={`segmented ${icons ? 'icons' : ''}`} role="group" aria-label={props.label}>
      <span className="thumb" />
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === props.value}
          data-on={o.value === props.value ? '' : undefined}
          aria-label={o.icon ? o.label : undefined}
          title={o.icon ? o.label : undefined}
          onClick={() => props.onChange(o.value)}
        >
          {o.icon ? <Icon name={o.icon} size={15} /> : o.label}
        </button>
      ))}
    </div>
  );
}

// ── misc ────────────────────────────────────────────────────────────────────

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className={label ? 'btn ghost small' : 'icon-btn'}
      title="Copy"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      <Icon name={done ? 'check' : 'copy'} size={14} />
      {label && <span>{done ? 'Copied' : label}</span>}
    </button>
  );
}

export function Code({ children }: { children: string }) {
  return (
    <div className="code">
      <pre>{children}</pre>
      <CopyButton text={children} />
    </div>
  );
}

// ── theme ───────────────────────────────────────────────────────────────────

type Theme = 'system' | 'light' | 'dark';
const THEME_KEY = 'envx.theme';

/** Follow the system, or force light or dark. index.html applies a remembered choice before first paint. */
export function ThemePicker() {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme as Theme | undefined) ?? 'system');

  function choose(next: Theme) {
    setTheme(next);
    const apply = () => {
      if (next === 'system') delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = next;
    };
    if (document.startViewTransition) document.startViewTransition(apply);
    else apply();
    try {
      if (next === 'system') localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, next);
    } catch {
      // Not remembered, but still applied for this visit.
    }
  }

  return (
    <Segmented
      label="Theme"
      value={theme}
      onChange={choose}
      options={[
        { value: 'system', label: 'Follow the system', icon: 'monitor' },
        { value: 'light', label: 'Light theme', icon: 'sun' },
        { value: 'dark', label: 'Dark theme', icon: 'moon' },
      ]}
    />
  );
}

export function Brand() {
  return (
    <div className="brand">
      <img src="./icon.svg" alt="" width={26} height={26} />
      <span>envx</span>
    </div>
  );
}

export const REPO_URL = 'https://github.com/ItsDEFAULT/env-x';

export const INSTALL_CLI = 'npm install -g @env-x/cli';

export const AGENT_PROMPT = 'Install @env-x/cli from npm, run `envx guide`, and follow it to set up envx for my projects.';

/** The file a project writes, with its folder when this app may know it. */
export function displayRoot(root: string, file: string): string {
  if (root.startsWith('handle:')) return `${file}, in the folder you shared with this browser`;
  return `${root}${root.includes('\\') ? '\\' : '/'}${file}`;
}
