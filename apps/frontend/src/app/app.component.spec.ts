import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "../data/executor";
import { AppComponent } from "./app.component";

describe("AppComponent", () => {
  it("renders the timer header skeleton", async () => {
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [{ provide: EXECUTOR, useValue: new NodeSqliteExecutor() }],
    }).compileComponents();

    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;

    expect(
      el.querySelector('input[placeholder^="What are you working on"]'),
    ).toBeTruthy();
    expect(el.textContent).toContain("Start");
  });
});
