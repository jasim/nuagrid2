// How many event listeners the page's own code holds, for the unmount spec.
// Imported first by `main.tsx`, before anything adds one.
//
// It counts as the browser does, one for each target, type, capture flag and
// function, on the window, the document and every node in it. Left out are
// those of a removed node, which go with it; those of scripts the page did not
// serve, since Bombadil adds its own; and those added with `once` or a `signal`,
// whose end cannot be seen here, so one that is left behind is not found.

const { addEventListener, removeEventListener } = EventTarget.prototype;
type Listener = EventListenerOrEventListenerObject;
/** By target, then by function: the type and capture flag of each listener. */
const listenersByTarget = new Map<EventTarget, Map<Listener, Set<string>>>();

const kindOf = (type: string, options: boolean | EventListenerOptions | undefined) =>
  `${type} ${typeof options === "boolean" ? options : (options?.capture ?? false)}`;

/** Whether the caller of `addEventListener` is a script of this page: the third line of the stack, after this function and the one below. */
const isCalledByPage = () => (new Error().stack ?? "").split("\n")[3]?.includes(`${location.origin}/`) ?? false;

EventTarget.prototype.addEventListener = function (
  type: string,
  listener: Listener | null,
  options?: boolean | AddEventListenerOptions,
) {
  addEventListener.call(this, type, listener, options);
  if (!listener || (typeof options === "object" && (options.once || options.signal)) || !isCalledByPage()) return;
  const byListener = listenersByTarget.get(this) ?? new Map<Listener, Set<string>>();
  listenersByTarget.set(this, byListener);
  byListener.set(listener, (byListener.get(listener) ?? new Set()).add(kindOf(type, options)));
};

EventTarget.prototype.removeEventListener = function (
  type: string,
  listener: Listener | null,
  options?: boolean | EventListenerOptions,
) {
  removeEventListener.call(this, type, listener, options);
  if (listener) listenersByTarget.get(this)?.get(listener)?.delete(kindOf(type, options));
};

export function countPageListeners(): number {
  let count = 0;
  for (const [target, byListener] of listenersByTarget) {
    if (target instanceof Node && !target.isConnected) continue;
    for (const kinds of byListener.values()) count += kinds.size;
  }
  return count;
}
