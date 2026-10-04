import { bootstrapApplication } from "@angular/platform-browser";
import { AppComponent } from "./app/app.component";
import { appConfig } from "./app/app.config";
import { EXECUTOR, createTauriExecutor, type Executor } from "./data/executor";

const browserStub: Executor = {
  select: <T>(): Promise<T[]> => Promise.resolve([]),
  execute: (): Promise<void> => Promise.resolve(),
  // no data, nothing to roll back
  transaction: async (fn: () => Promise<void>): Promise<void> => {
    await fn();
  },
};

async function bootstrap(): Promise<void> {
  // Tauri's plugin-sql rejects in a plain browser; fall back to an empty
  // executor so `pnpm frontend:web:dev` boots (dataless) outside Tauri.
  const executor = await createTauriExecutor().catch(() => browserStub);
  await bootstrapApplication(AppComponent, {
    ...appConfig,
    providers: [
      ...(appConfig.providers ?? []),
      { provide: EXECUTOR, useValue: executor },
    ],
  });
}

bootstrap().catch(console.error);
