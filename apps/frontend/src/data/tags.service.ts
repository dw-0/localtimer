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

  /** Same list plus `sourceField` (the custom field that created the tag). */
  listWithSourceField(): Promise<Tag[]> {
    return this.ref.listWithSourceField<Tag>();
  }

  /** Manual tag (no provenance) or rule-created one with a Jira field id. */
  create(label: string, sourceField?: string | null): Promise<Tag> {
    return this.ref.create<Tag>(label, sourceField);
  }

  /** Existing tag by label, or a new one — CSV import upserts. */
  ensure(label: string, sourceField?: string | null): Promise<Tag> {
    return this.ref.ensure<Tag>(label, sourceField);
  }

  /** Case-insensitive tag lookup; null when nothing matches. */
  findByLabel(label: string): Promise<Tag | null> {
    return this.ref.findByLabel<Tag>(label);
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
