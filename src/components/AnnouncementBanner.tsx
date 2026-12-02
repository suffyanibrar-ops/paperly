import { useEffect, useState } from "react";
import { Alert } from "@/components/ui";
import { getAnnouncement, type Announcement } from "@/lib/adminStore";
import { X } from "lucide-react";

const DISMISS_KEY = "paperly.admin.announcementDismissedAt";

/**
 * Site-wide announcement banner, configured from the admin panel.
 * A dismissal is remembered for the current browser session so repeat
 * page views stay calm; a new announcement id clears the dismissal.
 */
export function AnnouncementBanner() {
  const [announcement, setAnnouncement] = useState<Announcement | null>(() => getAnnouncement());
  const [dismissed, setDismissed] = useState<string | null>(() => {
    try {
      return window.sessionStorage.getItem(DISMISS_KEY);
    } catch {
      return null;
    }
  });

  useEffect(() => {
    const sync = () => setAnnouncement(getAnnouncement());
    window.addEventListener("paperly:admin", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("paperly:admin", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  if (!announcement || !announcement.active || !announcement.message.trim()) return null;
  if (dismissed === announcement.id) return null;

  const dismiss = () => {
    setDismissed(announcement.id);
    try {
      window.sessionStorage.setItem(DISMISS_KEY, announcement.id);
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="container-page pt-3" role="region" aria-label="Announcement">
      <div className="relative">
        <Alert
          tone={announcement.tone === "warning" ? "warning" : announcement.tone === "success" ? "success" : "info"}
          title={announcement.tone === "warning" ? "Notice" : undefined}
        >
          {announcement.message}
        </Alert>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss announcement"
          className="absolute right-2 top-2 rounded-md p-1 text-current opacity-60 transition-opacity hover:opacity-100"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
