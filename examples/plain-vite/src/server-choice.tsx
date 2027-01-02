import type { ServerBehavior } from "./simulated-server";

/** Configures how the simulated server responds to subsequent fetches and saves. */
export function ServerChoice({
  server,
  onChange,
}: {
  server: ServerBehavior;
  onChange: (server: ServerBehavior) => void;
}) {
  return (
    <div className="server-choice" role="group" aria-label="Simulated server">
      <span className="server-choice__heading">Simulated server</span>
      <label className="field">
        Saves
        <select
          className="control"
          value={server.saves}
          onChange={(event) => onChange({ ...server, saves: event.target.value as ServerBehavior["saves"] })}
        >
          <option value="made">Succeed</option>
          <option value="refused">Refuse</option>
          <option value="lost">Drop connection</option>
        </select>
      </label>
      <label className="field">
        <input
          type="checkbox"
          checked={server.hasSlowSaves}
          onChange={(event) => onChange({ ...server, hasSlowSaves: event.target.checked })}
        />
        Delay saves (3 s)
      </label>
      <label className="field">
        <input
          type="checkbox"
          checked={server.hasSlowFetches}
          onChange={(event) => onChange({ ...server, hasSlowFetches: event.target.checked })}
        />
        Delay fetches (5 s)
      </label>
    </div>
  );
}
