import { ChevronDown, type LucideIcon } from 'lucide-react';

type Props = {
  icon: LucideIcon;
  title: string;
  summary?: string;
  open?: boolean;
};

/** Same visual order for inspector buttons and native details summaries. */
export function DisclosureLabel({ icon: Icon, title, summary, open }: Props) {
  return (
    <>
      <Icon size={16} className="property-icon" aria-hidden />
      <span className="disclosure-title">{title}</span>
      {summary && !open && (
        <small aria-hidden={open !== undefined || undefined} className="disclosure-value">
          {summary}
        </small>
      )}
      <ChevronDown className="property-chevron" data-open={open} size={16} aria-hidden />
    </>
  );
}
