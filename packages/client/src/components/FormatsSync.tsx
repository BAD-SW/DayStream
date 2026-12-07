import { useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { getPreference } from '../api/preferences';
import { applyDisplayFormats } from '../utils/displayFormats';
import type { DisplayFormats } from '../utils/displayFormats';

/**
 * Uses the signed-in person's own date and time formats (saved to their account) on this device.
 * Until it loads, and while signed out, the formats last used on this device are kept.
 */
export function FormatsSync() {
  const { user } = useAuth();
  useEffect(() => {
    if (!user?.id) return;
    let off = false;
    getPreference<DisplayFormats>('display.formats')
      .then((saved) => { if (!off) applyDisplayFormats(saved); })
      .catch(() => { /* keep this device's formats */ });
    return () => { off = true; };
  }, [user?.id]);
  return null;
}
