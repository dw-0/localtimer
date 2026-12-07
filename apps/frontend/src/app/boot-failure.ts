import { toast } from "@spartan-ng/brain/sonner";
import type { SchemaDiagnosis } from "../data/executor";

/**
 * The user-visible half of boot-failure handling. The packaged desktop app
 * has no console the user sees, so both failure modes of starting up need a
 * surface: a dead window with no message, and an app that boots dataless
 * and presents an empty ledger as the truth.
 */

/** The title and body of a dataless-boot warning. */
export interface BootFailureMessage {
  title: string;
  description: string;
}

const DATALESS: BootFailureMessage = {
  title: "Database unavailable",
  description:
    "Localtimer is running without your data — starting the timer records nothing. Quit and restart to try again.",
};

/**
 * Which warning a dataless boot shows (pure, so both causes are testable
 * without a DOM or Tauri). A database from a newer build is not "unavailable"
 * and restarting cannot fix it — telling the user to restart would send them
 * in a circle while the app records nothing. `null` (the probe could not read
 * the file) keeps the generic message: the two causes must stay
 * distinguishable.
 */
export function selectBootFailureMessage(
  diagnosis: SchemaDiagnosis | null,
): BootFailureMessage {
  if (diagnosis?.state === "newerThanThisBuild") {
    return {
      title: "Localtimer needs an update",
      description: `This database was written by a newer Localtimer (schema version ${diagnosis.version}). Your data is intact — update Localtimer to open it. Starting the timer now records nothing.`,
    };
  }
  return DATALESS;
}

/**
 * Persistent toast for a packaged-app boot whose Tauri executor failed and
 * fell back to the dataless stub: the list is empty and the timer records
 * nothing, so the warning must say so explicitly and stay until dismissed.
 * Safe to call before the hlm-toaster has mounted — sonner keeps pending
 * toasts in its store.
 */
export function notifyDatalessBoot(
  diagnosis: SchemaDiagnosis | null = null,
): void {
  const message = selectBootFailureMessage(diagnosis);
  toast.error(message.title, {
    description: message.description,
    duration: Infinity,
  });
}

/**
 * Replaces the window with a readable error when bootstrapApplication
 * itself throws: in a desktop app a white screen looks exactly like a dead
 * app, with no devtools to consult.
 */
export function renderBootFailure(err: unknown): void {
  console.error(err);
  const msg = err instanceof Error ? (err.stack ?? err.message) : String(err);
  document.body.innerHTML =
    '<pre style="padding:2rem;white-space:pre-wrap;font-family:ui-monospace,SFMono-Regular,monospace">' +
    "Localtimer failed to start.\n\n" +
    msg.replace(/</g, "&lt;") +
    "</pre>";
}
