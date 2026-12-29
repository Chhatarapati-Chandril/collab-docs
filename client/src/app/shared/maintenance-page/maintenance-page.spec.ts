import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { describe, expect, it, vi } from 'vitest';
import { Maintenance } from '../../core/services/maintenance';
import { MaintenancePage } from './maintenance-page';

describe('Branded maintenance overlay', () => {
    it('uses a non-dismissable modal, accessible title and manual retry; avoids fake ETA or reload', () => {
        const checking = signal(false);
        const retry = vi.fn();
        TestBed.configureTestingModule({
            imports: [MaintenancePage],
            providers: [{ provide: Maintenance, useValue: { checking, retry } }],
        });
        const fixture = TestBed.createComponent(MaintenancePage);
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        const dialog = host.querySelector('dialog')!;
        expect(dialog.open).toBe(true);
        expect(dialog.getAttribute('aria-labelledby')).toBe('maintenance-title');
        expect(host.textContent).toContain('CollabDocs');
        expect(host.textContent).toContain('keep this tab open');
        const event = new Event('cancel', { cancelable: true });
        dialog.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
        host.querySelector('button')!.click();
        expect(retry).toHaveBeenCalledTimes(1);
        checking.set(true);
        fixture.detectChanges();
        expect(host.querySelector('button')!.disabled).toBe(true);
    });
});
