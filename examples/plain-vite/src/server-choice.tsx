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
    <div className="page__actions">
      <label>
        Saves{" "}
        <select
          value={server.saves}
          onChange={(event) => onChange({ ...server, saves: event.target.value as ServerBehavior["saves"] })}
        >
          <option value="made">are made</option>
          <option value="refused">are refused</option>
          <option value="lost">are lost: the connection drops</option>
        </select>
      </label>
      <label>
        <input
          type="checkbox"
          checked={server.hasSlowSaves}
          onChange={(event) => onChange({ ...server, hasSlowSaves: event.target.checked })}
        />{" "}
        A save takes 3 seconds
      </label>
      <label>
        <input
          type="checkbox"
          checked={server.hasSlowFetches}
          onChange={(event) => onChange({ ...server, hasSlowFetches: event.target.checked })}
        />{" "}
        A fetch takes 5 seconds
      </label>
    </div>
  );
}
