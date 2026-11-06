import { toast } from "@spartan-ng/brain/sonner";

/**
 * The user-visible half of the terminal error handling: the packaged
 * desktop app has no console the user sees, so a failed write must toast.
 */
export function reportFailure(label: string, err: unknown): void {
  console.error(label, err);
  toast.error(label, {
    description: err instanceof Error ? err.message : String(err),
  });
}

/**
 * The one terminal handler for fire-and-forget mutation paths. Every path
 * that was a bare `void promise` before now ends here: an unhandled
 * rejection would leave a failed write invisible (silent data divergence)
 * — the toast is the user-visible cue.
 */
export function safeRun(label: string, fn: () => Promise<unknown>): void {
  void fn().catch((err) => reportFailure(label, err));
}
