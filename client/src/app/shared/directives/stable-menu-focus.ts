import { AfterViewInit, DestroyRef, Directive, ElementRef, inject, Injector } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatMenu, MatMenuTrigger } from '@angular/material/menu';
import { restoreMenuFocusAfterClose } from '../utils/menu-focus.util';

/**
 * Opt-in dismissal recovery for workspace action-menu triggers. Escape can
 * arrive while focus is still on the trigger, before Material focuses the
 * panel. Do not apply this directive to unrelated editor/Material controls.
 */
@Directive({
    selector: '[appStableMenuFocus]',
    standalone: true,
    host: { '(keydown.escape)': 'closeMenu()' },
})
export class StableMenuFocus implements AfterViewInit {
    private readonly trigger = inject(MatMenuTrigger, { self: true });
    private readonly element = inject<ElementRef<HTMLButtonElement>>(ElementRef);
    private readonly injector = inject(Injector);
    private readonly destroyRef = inject(DestroyRef);

    ngAfterViewInit(): void {
        const menu = this.trigger.menu;
        if (!(menu instanceof MatMenu)) return;
        menu.closed.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((reason) => {
            restoreMenuFocusAfterClose(
                reason,
                this.element.nativeElement,
                this.trigger,
                { id: menu.panelId },
                this.injector,
            );
        });
    }

    closeMenu(): void {
        this.trigger.closeMenu();
    }
}
