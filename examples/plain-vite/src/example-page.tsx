// What every page of the playground has around its grid: the navigation, a heading, and the boxes its parts go in.

import { useRef, type ReactNode } from "react";
import { EXAMPLE_GROUPS, exampleAt, type ExampleFile } from "./examples";
import "./playground.css";
import "./example.css";

/** A page in the order the user needs its parts: what it shows, the grid with its controls, and then how to try it. */
export function ExamplePage({ file, children }: { readonly file: ExampleFile; readonly children: ReactNode }) {
  const { title, summary } = exampleAt(file);
  const main = useRef<HTMLElement>(null);
  return (
    <div className="playground">
      <ExampleTitle file={file} />
      {/* It moves focus itself, because some pages keep what they show in the address after the #. */}
      <button type="button" className="control playground__skip" onClick={() => main.current?.focus()}>
        Skip to the example
      </button>
      <aside className="playground__sidebar">
        <p className="playground__brand">
          Nuagrid 2 <span>Playground</span>
        </p>
        <ExampleLinks current={file} />
        {import.meta.env.DEV ? (
          <p className="playground__note">
            The page reloads when you edit <code>packages/core/src</code>.
          </p>
        ) : null}
      </aside>
      <main className="page" ref={main} tabIndex={-1}>
        <header>
          <h1>{title}</h1>
          <p className="page__summary">{summary}</p>
        </header>
        {children}
      </main>
    </div>
  );
}

/** What the browser's tab says. React puts it in the page's head. */
export function ExampleTitle({ file }: { readonly file: ExampleFile }) {
  return <title>{`${exampleAt(file).title} · Nuagrid 2`}</title>;
}

/** A link to every page, under the name of its group. */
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

/** The box of a grid. Its controls are above the rows, and the pager and the failed saves below them. */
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

/** Controls or figures that are about the grid and that its users would not see in an app. */
export function Panel({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="panel" aria-label={title}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

/** What there is to try on the page, by topic. */
export function Guide({ children }: { readonly children: ReactNode }) {
  return (
    <section className="guide" aria-label="Try it">
      <h2>Try it</h2>
      <div className="guide__topics">{children}</div>
    </section>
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
