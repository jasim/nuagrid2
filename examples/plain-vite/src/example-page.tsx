// Shared shell for playground pages: navigation, heading, grid container, status panels, and collapsible tips.

import { useRef, type ReactNode } from "react";
import { EXAMPLE_GROUPS, exampleAt, type ExampleFile } from "./examples";
import "./playground.css";
import "./example.css";

/** Standard playground layout: sidebar navigation, title and one-line summary, grid, and optional details below. */
export function ExamplePage({ file, children }: { readonly file: ExampleFile; readonly children: ReactNode }) {
  const { title, summary } = exampleAt(file);
  const main = useRef<HTMLElement>(null);
  return (
    <div className="playground">
      <ExampleTitle file={file} />
      {/* Move focus programmatically because some pages use the URL hash for view state. */}
      <button type="button" className="control playground__skip" onClick={() => main.current?.focus()}>
        Skip to example
      </button>
      <aside className="playground__sidebar">
        <p className="playground__brand">
          Nuagrid 2 <span>Playground</span>
        </p>
        <ExampleLinks current={file} />
        {import.meta.env.DEV ? (
          <p className="playground__note">
            Edits in <code>packages/core/src</code> reload this page automatically.
          </p>
        ) : null}
      </aside>
      <main className="page" ref={main} tabIndex={-1}>
        <header className="page__header">
          <h1>{title}</h1>
          <p className="page__summary">{summary}</p>
        </header>
        {children}
      </main>
    </div>
  );
}

/** Browser tab title, hoisted into document head by React. */
export function ExampleTitle({ file }: { readonly file: ExampleFile }) {
  return <title>{`${exampleAt(file).title} · Nuagrid 2`}</title>;
}

/** Navigation links to every playground page, grouped by topic. */
export function ExampleLinks({ current }: { readonly current: ExampleFile }) {
  return (
    <nav className="example-links" aria-label="Examples">
      {EXAMPLE_GROUPS.map(({ name, examples }) => (
        <section key={name} aria-label={name}>
          <h2>{name}</h2>
          <ul>
            {examples.map(({ file, title }) => (
              <li key={file}>
                <a href={file === "index.html" ? "/" : `/${file}`} aria-current={file === current ? "page" : undefined}>
                  {title}
                </a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}

/** Flat container for a grid, its toolbar above, and its pager or failed-writes footer below. */
export function Workbench({
  toolbar,
  footer,
  gridClassName = "",
  children,
}: {
  readonly toolbar?: ReactNode;
  readonly footer?: ReactNode;
  readonly gridClassName?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="workbench">
      {toolbar ? <div className="workbench__toolbar">{toolbar}</div> : null}
      <div className={`workbench__grid ${gridClassName}`}>{children}</div>
      <div className="workbench__footer">{footer}</div>
    </div>
  );
}

/** Section below the grid for live state readouts or runtime command controls. */
export function Panel({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="panel" aria-label={title}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

/** Detailed interaction notes tucked behind an info disclosure so the page stays uncluttered. */
export function Guide({ children }: { readonly children: ReactNode }) {
  return (
    <details className="guide">
      <summary className="guide__toggle">
        <span className="info-icon" aria-hidden="true">
          i
        </span>
        What to try on this page
      </summary>
      <div className="guide__topics">{children}</div>
    </details>
  );
}

export function GuideTopic({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section>
      <h3>{title}</h3>
      <p>{children}</p>
    </section>
  );
}
