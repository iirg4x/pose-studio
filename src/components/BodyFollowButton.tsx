import { canFollowManny } from '../scene/mannyFollow';
import { PersonStanding } from 'lucide-react';
import { useStudioSelector } from '../hooks';
import { studio } from '../core/store';

export function BodyFollowButton({ compact = false }: { compact?: boolean }) {
  const available = useStudioSelector(
    (s) =>
      !!s.project &&
      canFollowManny(s.project, s.frame) &&
      !s.retargetMode &&
      !s.gameView &&
      !s.workspace?.previewCharacterId,
  );
  const enabled = useStudioSelector((s) => s.bodyFollow);
  const busy = useStudioSelector((s) => s.interacting);
  if (!available) return null;
  return (
    <button
      type="button"
      className="body-follow"
      aria-label="Body follow"
      aria-pressed={enabled}
      disabled={busy}
      title="Body follow · Use Move to drag a hand, foot or the hips. Turn off to isolate controls."
      onClick={() =>
        studio.patch({
          bodyFollow: !enabled,
          message: enabled
            ? 'Body follow off'
            : 'Body follow on · Use Move to drag a hand, foot or the hips',
        })
      }
    >
      <PersonStanding size={compact ? 17 : 16} />
      <span>{compact ? 'Follow' : 'Body follow'}</span>
    </button>
  );
}
