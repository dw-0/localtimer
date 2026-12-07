import { bootstrapApplication } from "@angular/platform-browser";
import { AppComponent } from "./app/app.component";
import { appConfig } from "./app/app.config";
import { notifyDatalessBoot, renderBootFailure } from "./app/boot-failure";
import { suppressNativeContextMenu } from "./app/context-menu";
import {
  EXECUTOR,
  createTauriExecutor,
  probeSchemaDiagnosis,
  type Executor,
  type SchemaDiagnosis,
} from "./data/executor";
import { WebSqliteExecutor } from "./data/web-sqlite-executor";

const browserStub: Executor = {
  select: <T>(): Promise<T[]> => Promise.resolve([]),
  execute: (): Promise<void> => Promise.resolve(),
  transaction: (): Promise<void> => Promise.resolve(),
};

async function bootstrap(): Promise<void> {
  // The stub keeps `pnpm frontend:web:dev` booting (dataless) outside
  // Tauri, where plugin-sql always rejects. The log distinguishes a failure
  // inside Tauri (corrupt database file / plugin failure) from that expected
  // dev-mode rejection, so a dataless prod boot stays distinguishable.
  const inTauri = "__TAURI_INTERNALS__" in window;
  if (inTauri) {
    // WKWebView natively offers "Reload Page" on right-click; swallow it so a
    // custom context menu is the only one.
    window.addEventListener("contextmenu", suppressNativeContextMenu);
  }
  let executor: Executor;
  // The journal diagnosis of a failed boot, kept for the warning below; the
  // probe runs only on that path, so a healthy boot pays nothing for it.
  let diagnosis: SchemaDiagnosis | null = null;
  if (inTauri) {
    executor = await createTauriExecutor().catch(async (err: unknown) => {
      // A failure inside the packaged app is real (corrupt database file /
      // plugin failure) — the dataless stub keeps the app up and the boot
      // warning below says so explicitly.
      console.error(
        "Tauri executor failed inside the packaged app; falling back to a dataless stub",
        err,
      );
      diagnosis = await probeSchemaDiagnosis();
      return browserStub;
    });
  } else {
    // Browser dev/QA: real SQLite (sql.js) persisted to localStorage, so the
    // whole app is exercisable in a plain tab with reload-surviving data.
    executor = await WebSqliteExecutor.create().catch((err: unknown) => {
      console.error(
        "web executor failed to load (sql.js); falling back to a dataless stub",
        err,
      );
      return browserStub;
    });
  }
  await bootstrapApplication(AppComponent, {
    ...appConfig,
    providers: [
      ...(appConfig.providers ?? []),
      { provide: EXECUTOR, useValue: executor },
    ],
  });
  // A dataless boot inside the packaged app presents an empty ledger as the
  // truth; say so explicitly and keep the warning until dismissed.
  if (inTauri && executor === browserStub) notifyDatalessBoot(diagnosis);
}

bootstrap().catch(renderBootFailure);
