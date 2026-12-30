import { afterNextRender, Injector } from '@angular/core';
import type { MatMenuTrigger, MenuCloseReason } from '@angular/material/menu';

type MenuPanel = { readonly id: string } | { readonly uniqueSelector: string };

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
    panel: MenuPanel,
    injector: Injector,
): void {
    if (reason === 'tab') return;
    afterNextRender(
        () => {
            if (trigger.menuOpen || !button.isConnected) return;
            const doc = button.ownerDocument;
            const focused = doc.activeElement;
            // Dashboard cards have separate menu instances, so use an exact ID
            // there. The guest has one appearance menu and keeps its existing
            // unique-selector focus contract.
            const insidePanel =
                focused &&
                ('id' in panel
                    ? doc.getElementById(panel.id)?.contains(focused)
                    : focused.closest(panel.uniqueSelector));
            if (focused === doc.body || focused === doc.documentElement || insidePanel) {
                button.focus({ preventScroll: true });
            }
        },
        { injector },
    );
}
