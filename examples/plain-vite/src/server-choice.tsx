import type { ServerBehavior } from "./simulated-server";

/** How the simulated server answers from now on. What was asked of it before is answered as it was then. */
export function ServerChoice({
  server,
  onChange,
}: {
  server: ServerBehavior;
  onChange: (server: ServerBehavior) => void;
}) {
  return (
    <div className="server-choice" role="group" aria-label="Simulated server">
      <span>Simulated server:</span>
      <label className="field">
        Saves
        <select
          className="control"
          value={server.saves}
          onChange={(event) => onChange({ ...server, saves: event.target.value as ServerBehavior["saves"] })}
        >
          <option value="made">are made</option>
          <option value="refused">are refused</option>
          <option value="lost">are lost</option>
        </select>
      </label>
      <label className="field">
        <input
          type="checkbox"
          checked={server.hasSlowSaves}
          onChange={(event) => onChange({ ...server, hasSlowSaves: event.target.checked })}
        />
        Slow saves (3 s)
      </label>
      <label className="field">
        <input
          type="checkbox"
          checked={server.hasSlowFetches}
          onChange={(event) => onChange({ ...server, hasSlowFetches: event.target.checked })}
        />
        Slow fetches (5 s)
      </label>
    </div>
  );
}
