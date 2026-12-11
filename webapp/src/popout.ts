import manifest from "./manifest";

// Browser popouts use window.opener, whereas the desktop app uses IPC.
export function canMessageTimelineParent(): boolean {
  return Boolean(
    window.WebappUtils?.popouts?.isPopoutWindow() &&
      window.location.pathname.endsWith(`/plugin/${manifest.id}`) &&
      (window.opener || ("desktopAPI" in window && window.desktopAPI)),
  );
}
