import { bootstrapApplication } from "@angular/platform-browser";
import { AppComponent } from "./app/app.component";
import { appConfig } from "./app/app.config";
import { EXECUTOR, createTauriExecutor } from "./data/executor";

async function bootstrap(): Promise<void> {
  const executor = await createTauriExecutor();
  await bootstrapApplication(AppComponent, {
    ...appConfig,
    providers: [
      ...(appConfig.providers ?? []),
      { provide: EXECUTOR, useValue: executor },
    ],
  });
}

bootstrap().catch(console.error);
