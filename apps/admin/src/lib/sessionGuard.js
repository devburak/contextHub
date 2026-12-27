/**
 * Keeps one browser tab tied to the user and tenant it was opened with.
 *
 * All tabs share one session cookie, so another tab can switch the tenant, sign
 * out or sign in as someone else while this tab still shows the old tenant. A
 * request from this tab may only be repeated when the session belongs to the
 * same user and tenant. In every other case the person has to decide: repeating
 * it would save what was written for one tenant into another.
 */
let identity = null
let conflict = null
let waiting = []
const listeners = new Set()

const text = (value) => (value === null || value === undefined ? null : String(value))

/** The user and tenant of a session state as returned by the API. */
export function identityOf(session) {
  const userId = text(session?.user?.id ?? session?.user?._id)
  return userId ? { userId, tenantId: text(session.activeMembership?.tenantId) } : null
}

export function sameIdentity(left, right) {
  return Boolean(left && right && left.userId === right.userId && left.tenantId === right.tenantId)
}

export const getSessionIdentity = () => identity
export const getSessionConflict = () => conflict

export function subscribeSessionConflict(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function setConflict(next) {
  if (conflict === next) return
  conflict = next
  listeners.forEach((listener) => listener())
}

function releaseWaiting(resumed) {
  const released = waiting
  waiting = []
  released.forEach((settle) => settle(resumed))
}

/** Binds the tab to a session that the person chose in this tab. */
export function setSessionIdentity(next) {
  const resumed = sameIdentity(identity, next)
  identity = next
  setConflict(null)
  releaseWaiting(resumed)
}

/** Another tab brought the session back to the user and tenant of this tab. */
export function resolveSessionConflict() {
  if (!conflict) return
  setConflict(null)
  releaseWaiting(true)
}

/**
 * Reports that the session no longer matches this tab. `session` is the current
 * session state, or null when there is none. `prompt` asks to show the choice
 * again even if the person put it aside before.
 */
export function reportSessionConflict(session, { prompt = false } = {}) {
  const current = identityOf(session)
  const type = !current ? 'ended' : current.userId !== identity?.userId ? 'account' : 'tenant'
  const unchanged = conflict
    && conflict.type === type
    && conflict.session?.csrfToken === session?.csrfToken
  if (unchanged && !prompt) return
  setConflict({ type, session: session || null })
}

/** Resolves to true once the tab can continue, or false when it moved on. */
export function waitForSession() {
  return new Promise((resolve) => { waiting.push(resolve) })
}
