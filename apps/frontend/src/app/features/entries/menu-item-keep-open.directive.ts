/* eslint-disable @angular-eslint/directive-selector -- selectors mirror the Helm components they style */
import { type BooleanInput } from "@angular/cdk/coercion";
import { CdkMenuItem } from "@angular/cdk/menu";
import {
  Directive,
  HOST_TAG_NAME,
  booleanAttribute,
  inject,
  input,
} from "@angular/core";
import { HlmDropdownMenuFocusOnHover } from "@spartan-ng/helm/dropdown-menu";
import { classes } from "@spartan-ng/helm/utils";

/** @internal. Use HlmDropdownMenuItemKeepOpen instead. */
@Directive({
  selector: "[hlmDropdownMenuItemKeepOpenCdk]",
  providers: [
    { provide: CdkMenuItem, useExisting: HlmDropdownMenuItemKeepOpenCdk },
  ],
})
export class HlmDropdownMenuItemKeepOpenCdk extends CdkMenuItem {
  /** Plain CdkMenuItem always closes the menu on click; honor this instead. */
  public readonly keepOpen = input<boolean, BooleanInput>(false, {
    transform: booleanAttribute,
  });

  public override trigger(options?: { keepOpen: boolean }) {
    super.trigger({ ...options, keepOpen: this.keepOpen() });
  }
}

/**
 * A dropdown/context menu item that can stay open after a click (`keepOpen`),
 * e.g. for a two-step delete confirmation. Styled like HlmDropdownMenuItem.
 */
@Directive({
  selector: "[hlmDropdownMenuItemKeepOpen]",
  hostDirectives: [
    {
      directive: HlmDropdownMenuItemKeepOpenCdk,
      inputs: ["cdkMenuItemDisabled: disabled", "keepOpen"],
      outputs: ["cdkMenuItemTriggered: triggered"],
    },
    HlmDropdownMenuFocusOnHover,
  ],
  host: {
    "data-slot": "dropdown-menu-item",
    "[attr.disabled]": '_isButton && disabled() ? "" : null',
    "[attr.data-disabled]": 'disabled() ? "" : null',
    "[attr.data-variant]": "variant()",
    "[attr.data-inset]": 'inset() ? "" : null',
  },
})
export class HlmDropdownMenuItemKeepOpen {
  protected readonly _isButton = inject(HOST_TAG_NAME) === "button";

  public readonly disabled = input<boolean, BooleanInput>(false, {
    transform: booleanAttribute,
  });

  public readonly variant = input<"default" | "destructive">("default");

  public readonly inset = input<boolean, BooleanInput>(false, {
    transform: booleanAttribute,
  });

  constructor() {
    classes(
      () =>
        "hover:bg-accent focus:bg-accent hover:text-accent-foreground focus:text-accent-foreground data-[variant=destructive]:text-destructive data-[variant=destructive]:hover:bg-destructive/10 data-[variant=destructive]:focus:bg-destructive/10 dark:data-[variant=destructive]:hover:bg-destructive/20 dark:data-[variant=destructive]:focus:bg-destructive/20 data-[variant=destructive]:hover:text-destructive data-[variant=destructive]:focus:text-destructive data-[variant=destructive]:*:[ng-icon]:text-destructive not-data-[variant=destructive]:hover:**:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground gap-1.5 rounded-md px-1.5 py-1 text-sm data-inset:ps-7 [&_ng-icon:not([class*='text-'])]:text-[length:--spacing(4)] group/dropdown-menu-item relative flex w-full cursor-default items-center outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 [&_ng-icon]:pointer-events-none [&_ng-icon]:shrink-0",
    );
  }
}
