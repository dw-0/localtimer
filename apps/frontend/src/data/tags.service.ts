import { Injectable, inject } from "@angular/core";
import { Tag } from "./domain";
import { EXECUTOR } from "./executor";
import { ReferenceTable } from "./reference-table";

@Injectable({ providedIn: "root" })
export class TagsService {
  private readonly ref = new ReferenceTable(inject(EXECUTOR), "tags");

  list(): Promise<Tag[]> {
    return this.ref.list<Tag>();
  }

  create(label: string): Promise<Tag> {
    return this.ref.create<Tag>(label);
  }

  /** Existing tag by label, or a new one — CSV import upserts. */
  ensure(label: string): Promise<Tag> {
    return this.ref.ensure<Tag>(label);
  }

  setColor(id: number, color: string): Promise<void> {
    return this.ref.setColor(id, color);
  }

  rename(id: number, label: string): Promise<void> {
    return this.ref.rename(id, label);
  }

  remove(id: number): Promise<void> {
    return this.ref.remove(id);
  }

  usageCounts(): Promise<Record<number, number>> {
    return this.ref.usageCounts();
  }
}
