import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from './confirm-dialog';

describe('ConfirmDialog', () => {
    const close = vi.fn();

    beforeEach(async () => {
        close.mockClear();
        await TestBed.configureTestingModule({
            imports: [ConfirmDialog],
            providers: [
                { provide: MatDialogRef, useValue: { close } },
                {
                    provide: MAT_DIALOG_DATA,
                    useValue: {
                        title: 'Delete document?',
                        message: 'This removes the document.',
                        confirmLabel: 'Delete',
                        cancelLabel: 'Keep it',
                    },
                },
            ],
        }).compileComponents();
    });

    it('renders the caller-provided title and labels', () => {
        const fixture = TestBed.createComponent(ConfirmDialog);
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        expect(host.querySelector('h2')?.textContent).toContain('Delete document?');
        expect(host.querySelector('p')?.textContent).toContain('This removes the document.');
        expect(
            Array.from(host.querySelectorAll('button'), (button) => button.textContent?.trim()),
        ).toEqual(['Keep it', 'Delete']);
    });

    it('returns false on cancel and true on confirmation via button clicks', () => {
        const fixture = TestBed.createComponent(ConfirmDialog);
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        const buttons = host.querySelectorAll('button');
        buttons[0].click();
        expect(close).toHaveBeenLastCalledWith(false);
        buttons[1].click();
        expect(close).toHaveBeenLastCalledWith(true);
    });
});
