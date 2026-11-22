// Counts only. Never use source-derived keys, titles, categories, or examples.
export const XMLTV_TYPE_LOSS_REASONS = Object.freeze([
  'explicitTypeConflict', 'peerResolverUnavailable', 'noConfirmedPeerNoCategory',
  'noConfirmedPeerUnclassifiedCategory', 'peerProjectionRejected',
])

export function emptyXmltvTypeLossCounts() {
  return Object.fromEntries(XMLTV_TYPE_LOSS_REASONS.map(key => [key, 0]))
}

// An optional diagnostic must reconcile exactly, or be omitted. Unexpected
// keys are never exported, including if they contain original-source content.
export function validatedXmltvTypeLossCounts(value, expected) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    !Number.isSafeInteger(expected) || expected < 0 ||
    Object.keys(value).length !== XMLTV_TYPE_LOSS_REASONS.length ||
    XMLTV_TYPE_LOSS_REASONS.some(key => !Object.hasOwn(value, key) || !Number.isSafeInteger(value[key]) || value[key] < 0) ||
    XMLTV_TYPE_LOSS_REASONS.reduce((sum, key) => sum + value[key], 0) !== expected) return null
  return Object.fromEntries(XMLTV_TYPE_LOSS_REASONS.map(key => [key, value[key]]))
}
