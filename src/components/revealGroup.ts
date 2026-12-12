/**
 * Show fields after a user opens a group. Scroll only its editor, never the
 * page or viewport. Leave tall groups aligned with their heading.
 */
export function revealGroup(group: Element | null) {
  if (!group) return;
  const list = group.closest('.inspector-scroll, .curve-property-scroll');
  if (!list) return;

  requestAnimationFrame(async () => {
    const body = group.querySelector(':scope > .motion-collapse');
    if (!body) return;
    const transitions = body.getAnimations?.() ?? [];
    if (transitions.length) await Promise.allSettled(transitions.map((t) => t.finished));
    if (!body.isConnected || body.hasAttribute('inert')) return;

    const area = list.getBoundingClientRect();
    const rect = group.getBoundingClientRect();
    const by = Math.min(rect.top - area.top, rect.bottom - area.bottom + 4);
    if (by > 0)
      list.scrollBy({
        top: by,
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
  });
}
