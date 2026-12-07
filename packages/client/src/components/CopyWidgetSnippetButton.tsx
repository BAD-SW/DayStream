import { useState } from 'react';
import { Button } from '../design-system/components/actions/Button';

/** What the snippet's button does in the widget: book a service, buy a package or membership, or events (spec 51, gap 6, stage 6). */
export type WidgetSnippetAction = 'book' | 'purchase' | 'register' | 'events';

/** The button a business pastes into its website; the widget script opens the widget for it. */
export function widgetSnippet(productId: string, action: WidgetSnippetAction, label: string): string {
  const text = label.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<button data-daystream-product="${productId}" data-daystream-action="${action}">${text}</button>`;
}

/** Copy a snippet to the clipboard; false when the browser refuses. */
export async function copySnippet(snippet: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(snippet); return true; } catch { return false; }
}

interface Props {
  productId: string;
  productName: string;
  action: WidgetSnippetAction;
  /** e.g. a service's online_booking_enabled, or a package/plan's active status. */
  enabled: boolean;
  disabledReason: string;
}

/** Requirement 19 — frontend-only, no backend endpoint: the id/name are already loaded
 * on whichever admin page renders this. The business pastes the copied button as-is and
 * restyles it; they never see or type the underlying DayStream id. */
export function CopyWidgetSnippetButton({ productId, productName, action, enabled, disabledReason }: Props) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    // Clipboard access can be denied (permissions, insecure context) — fail quietly,
    // the button's own label already reverts, nothing else to recover here.
    if (await copySnippet(widgetSnippet(productId, action, productName))) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  }

  return (
    <div style={{ display: 'inline-flex', flexDirection: 'column', gap: '0.25rem' }}>
      <Button variant="outline" size="sm" onClick={handleCopy} disabled={!enabled}>
        {copied ? 'Copied!' : 'Copy widget snippet'}
      </Button>
      {!enabled && (
        <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted, #6b7280)' }}>{disabledReason}</span>
      )}
    </div>
  );
}
