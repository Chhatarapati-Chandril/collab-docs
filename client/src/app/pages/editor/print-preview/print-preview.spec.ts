import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Quill, { Delta } from 'quill';
import { PrintPreview, PrintPreviewData } from './print-preview';
import { createPrintSnapshot } from './print-snapshot';

describe('Read-only print preview dialog', () => {
    let authorized: ReturnType<typeof signal<boolean>>;
    let data: PrintPreviewData;
    let fixture: ComponentFixture<PrintPreview>;
    const dialog = { close: vi.fn() };

    async function render() {
        fixture = TestBed.createComponent(PrintPreview);
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
    }

    beforeEach(() => {
        vi.clearAllMocks();
        authorized = signal(true);
        data = {
            title: 'Preview fixture',
            snapshot: createPrintSnapshot(new Delta().insert('Original source content\n')),
            authorized,
        };
        TestBed.configureTestingModule({
            imports: [PrintPreview],
            providers: [
                { provide: MatDialogRef, useValue: dialog },
                { provide: MAT_DIALOG_DATA, useValue: data },
            ],
        });
    });

    afterEach(() => {
        fixture?.destroy();
        vi.restoreAllMocks();
        TestBed.resetTestingModule();
    });

    it('renders one unbound read-only copy and requests native print only when ready', async () => {
        const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
        await render();
        const root: HTMLElement = fixture.nativeElement;
        expect(root.querySelector('.ql-editor')?.getAttribute('contenteditable')).toBe('false');
        expect(root.querySelector('.ql-editor')?.textContent).toBe('Original source content');
        expect(root.textContent).toContain('Read-only snapshot');
        expect(data.snapshot).toBeNull();
        expect(fixture.componentInstance.ready()).toBe(true);
        expect(
            document.head.querySelector('[data-collabdocs-preview-page]')?.textContent,
        ).toContain('A4 portrait');
        fixture.componentInstance.onPrint();
        expect(print).toHaveBeenCalledTimes(1);
        fixture.componentInstance.close();
        expect(root.querySelector('.ql-editor')?.textContent).toBe('');
        expect(data.title).toBe('');
        expect(document.head.querySelector('[data-collabdocs-preview-page]')).toBeNull();
        expect(dialog.close).toHaveBeenCalledTimes(1);
        fixture.componentInstance.close();
        expect(dialog.close).toHaveBeenCalledTimes(1);
        fixture.componentInstance.onPrint();
        expect(print).toHaveBeenCalledTimes(1);
    });

    it('does not render when access is already uncertain', async () => {
        authorized.set(false);
        await render();
        expect(fixture.nativeElement.querySelector('.ql-editor')).toBeNull();
        expect(data.snapshot).toBeNull();
        expect(data.title).toBe('');
        expect(dialog.close).toHaveBeenCalledTimes(1);
    });

    it('clears a displayed snapshot on reactive loss of authority', async () => {
        await render();
        authorized.set(false);
        fixture.detectChanges();
        await fixture.whenStable();
        expect(fixture.componentInstance.invalidated()).toBe(true);
        expect(data.title).toBe('');
        expect(fixture.nativeElement.querySelector('.ql-editor')?.textContent).toBe('');
        expect(dialog.close).toHaveBeenCalledTimes(1);
    });

    it('checks current authority synchronously in the print handler and beforeprint', async () => {
        const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
        await render();
        authorized.set(false);
        window.dispatchEvent(new Event('beforeprint'));
        expect(fixture.componentInstance.invalidated()).toBe(true);
        expect(dialog.close).toHaveBeenCalledTimes(1);
        fixture.componentInstance.onPrint();
        expect(print).not.toHaveBeenCalled();
    });

    it('never prints an unfinished preview and closes it before browser printing', () => {
        const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
        fixture = TestBed.createComponent(PrintPreview);
        fixture.componentInstance.onPrint();
        expect(print).not.toHaveBeenCalled();
        window.dispatchEvent(new Event('beforeprint'));
        expect(fixture.componentInstance.invalidated()).toBe(true);
        expect(dialog.close).toHaveBeenCalledTimes(1);
        expect(data.snapshot).toBeNull();
    });

    it('reports a browser print error without claiming a successful print', async () => {
        vi.spyOn(window, 'print').mockImplementation(() => {
            throw Error('print denied');
        });
        await render();
        fixture.componentInstance.onPrint();
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toContain('The browser could not open printing');
        expect(fixture.componentInstance.invalidated()).toBe(false);
    });

    it('reports a failed renderer and removes its retained snapshot', async () => {
        vi.spyOn(Quill.prototype, 'setContents').mockImplementation(() => {
            throw Error('fixture error');
        });
        await render();
        expect(fixture.componentInstance.failed()).toBe(true);
        expect(fixture.componentInstance.ready()).toBe(false);
        expect(data.snapshot).toBeNull();
        expect(document.head.querySelector('[data-collabdocs-preview-page]')).toBeNull();
        expect(fixture.nativeElement.textContent).toContain('Unable to prepare this preview');
    });

    it('replaces an undecodable raster by visible text rather than dropping content silently', async () => {
        data.snapshot = createPrintSnapshot(
            new Delta().insert({ image: 'data:image/png;base64,AAAA' }).insert('after image'),
        );
        vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
        vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(0);
        await render();
        expect(fixture.componentInstance.failedImages()).toBe(1);
        expect(fixture.componentInstance.ready()).toBe(true);
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toContain('1 media item(s) replaced');
        expect(fixture.nativeElement.querySelector('.ql-editor')?.textContent).toContain(
            '[Image could not be rendered]',
        );
        expect(fixture.nativeElement.querySelector('.ql-editor img')).toBeNull();
    });

    it('keeps a successfully decoded local raster in the read-only snapshot', async () => {
        data.snapshot = createPrintSnapshot(
            new Delta().insert({ image: 'data:image/png;base64,AAAA' }).insert('\n'),
        );
        vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
        vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(24);
        await render();
        expect(fixture.componentInstance.ready()).toBe(true);
        expect(fixture.componentInstance.failedImages()).toBe(0);
        expect(fixture.nativeElement.querySelector('.ql-editor img')?.getAttribute('src')).toBe(
            'data:image/png;base64,AAAA',
        );
    });

    it('reports omitted media and formatting without loading a remote image', async () => {
        data.snapshot = createPrintSnapshot(
            new Delta()
                .insert('Text', { unrelated: true })
                .insert({ image: 'https://example.invalid/a' }),
        );
        await render();
        expect(fixture.nativeElement.textContent).toContain('1 media item(s) replaced');
        expect(fixture.nativeElement.textContent).toContain('Some unsupported formatting');
        expect(fixture.nativeElement.querySelector('.ql-editor img')).toBeNull();
        expect(fixture.nativeElement.querySelector('.ql-editor')?.textContent).toContain(
            '[Media not shown',
        );
    });
});
