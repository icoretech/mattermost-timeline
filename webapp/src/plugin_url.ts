import { Client4 } from "mattermost-redux/client";
import manifest from "./manifest";

export function pluginURL(path: string): string {
  return `${(window.basename || "").replace(/\/$/, "")}/plugins/${manifest.id}${path}`;
}

// Mattermost validates cookie-authenticated plugin writes against the current
// session token when strict CSRF enforcement is enabled.
export function pluginMutationHeaders(): Record<string, string> {
  const csrf = Client4.getCSRFFromCookie();
  return {
    "X-Requested-With": "XMLHttpRequest",
    ...(csrf ? { "X-CSRF-Token": csrf } : {}),
  };
}
