import { Injectable, inject } from "@angular/core";
import { Project } from "./domain";
import { EXECUTOR } from "./executor";
import { ReferenceTable } from "./reference-table";

@Injectable({ providedIn: "root" })
export class ProjectsService {
  private readonly ref = new ReferenceTable(inject(EXECUTOR), "projects");

  list(): Promise<Project[]> {
    return this.ref.list<Project>();
  }

  create(name: string): Promise<Project> {
    return this.ref.create<Project>(name);
  }

  /** Existing project by name, or a new one — CSV import upserts. */
  ensure(name: string): Promise<Project> {
    return this.ref.ensure<Project>(name);
  }

  setColor(id: number, color: string): Promise<void> {
    return this.ref.setColor(id, color);
  }

  rename(id: number, name: string): Promise<void> {
    return this.ref.rename(id, name);
  }

  remove(id: number): Promise<void> {
    return this.ref.remove(id);
  }

  usageCounts(): Promise<Record<number, number>> {
    return this.ref.usageCounts();
  }
}
