import { Collapse } from './Motion';
import { useRef, useState } from 'react';
import { DisclosureLabel } from './DisclosureLabel';
import type { ReactNode } from 'react';
import {
  Bone,
  Box,
  Camera,
  Hash,
  Sparkles,
  Crosshair,
  Footprints,
  Hand,
  Layers,
  Link2,
  ListVideo,
  Move3D,
  Scan,
  SlidersHorizontal,
  Spline,
  Blend,
  Shapes,
  type LucideIcon,
} from 'lucide-react';

const sectionIcons: Record<string, LucideIcon> = {
  transform: Move3D,
  'numeric-values': Hash,
  'auto-motion': Sparkles,
  attachment: Link2,
  grip: Hand,
  interpolation: Spline,
  'limb-posing': Bone,
  'controller-limits': Footprints,
  selection: Crosshair,
  camera: Camera,
  'animation-camera': Camera,
  'body-source': ListVideo,
  'source-exclusions': Bone,
  layers: Layers,
  'active-layer': Layers,
  'layer-space': Box,
  'layer-mask': Scan,
  'control-layer-blend': Blend,
  'prop-asset': Shapes,
  'retarget-size': Scan,
  'retarget-contacts': Footprints,
  'retarget-correction': Bone,
};
export function PropertySection({
  id,
  title,
  summary,
  children,
  defaultOpen = true,
  collapsible = true,
  headerAction,
}: {
  id: string;
  title: string;
  summary?: string;
  children: ReactNode;
  defaultOpen?: boolean;
  collapsible?: boolean;
  headerAction?: ReactNode;
}) {
  const [open, setOpen] = useState(() => {
    try {
      const value = localStorage.getItem('pose-property-' + id);
      return value === null ? defaultOpen : value === 'true';
    } catch {
      return defaultOpen;
    }
  });
  const Icon = sectionIcons[id] ?? SlidersHorizontal;
  const section = useRef<HTMLElement>(null);
  const reveal = useRef(false);
  // Only a user-opened section should move the inspector. Don't scroll the
  // whole page or the canvas, and keep the header visible for tall groups.
  const revealSection = () => {
    const node = section.current;
    const list = node?.closest('.inspector-scroll');
    if (!node || !list || !reveal.current) return;
    reveal.current = false;
    const area = list.getBoundingClientRect(),
      rect = node.getBoundingClientRect();
    const by = Math.min(rect.top - area.top, rect.bottom - area.bottom + 4);
    if (by > 0)
      list.scrollBy({
        top: by,
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
  };
  const disclosure = (
    <button
      type="button"
      className={headerAction == null ? 'property-header' : 'property-header-toggle'}
      aria-expanded={open}
      aria-description={!open ? summary : undefined}
      aria-controls={'property-' + id}
      onClick={() => {
        reveal.current = !open;
        setOpen(!open);
        if (!open)
          requestAnimationFrame(() => {
            const animation = section.current?.querySelector(':scope > .motion-collapse');
            if (!animation?.getAnimations?.().length) revealSection();
          });
        try {
          localStorage.setItem('pose-property-' + id, String(!open));
        } catch {}
      }}
    >
      <DisclosureLabel icon={Icon} title={title} summary={summary} open={open} />
    </button>
  );
  return (
    <section
      ref={section}
      className="property-section"
      data-property-section={id}
      onTransitionEnd={(event) => {
        if (
          event.propertyName === 'grid-template-rows' &&
          (event.target as HTMLElement).parentElement === event.currentTarget
        )
          revealSection();
      }}
    >
      {collapsible &&
        (headerAction == null ? (
          disclosure
        ) : (
          <div className="property-header property-header-with-action">
            {disclosure}
            <div className="property-header-action">{headerAction}</div>
          </div>
        ))}
      <Collapse open={!collapsible || open}>
        <div className="property-content" id={'property-' + id}>
          {children}
        </div>
      </Collapse>
    </section>
  );
}
