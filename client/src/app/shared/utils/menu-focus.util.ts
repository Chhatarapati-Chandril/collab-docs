import { afterNextRender, Injector } from '@angular/core';
import type { MatMenuTrigger, MenuCloseReason } from '@angular/material/menu';

/**
 * Angular Material schedules its initial menu-item focus after rendering. A
 * fast keyboard dismissal can close the overlay first, leaving that deferred
 * operation to steal or drop focus. Repair only focus that is still lost or
 * inside the closing panel; never change a deliberate Tab/outside destination.
 */
export function restoreMenuFocusAfterClose(
    reason: MenuCloseReason,
    button: HTMLButtonElement,
    trigger: Pick<MatMenuTrigger, 'menuOpen'>,
    panelId: string | undefined,
    injector: Injector,
): void {
    if (reason === 'tab') return;
    afterNextRender(
        () => {
            if (trigger.menuOpen || !button.isConnected) return;
            const doc = button.ownerDocument;
            const focused = doc.activeElement;
            // Use the exact instance, not a class shared by the document menus.
            const panel = panelId ? doc.getElementById(panelId) : null;
            if (
                focused === doc.body ||
                focused === doc.documentElement ||
                (focused && panel?.contains(focused))
            ) {
                button.focus({ preventScroll: true });
            }
        },
        { injector },
    );
}
