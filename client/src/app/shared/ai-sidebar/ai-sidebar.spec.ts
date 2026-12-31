import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Ai } from '../../core/services/ai';
import { Notifier } from '../services/notifier';
import { AiSidebar } from './ai-sidebar';

describe('Assistant window viewport and drag boundaries', () => {
    let fixture: ComponentFixture<AiSidebar>;
    let header: HTMLElement;
    const originalWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth')!;
    const originalHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight')!;

    function viewport(width: number, height: number) {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
    }

    function pointer(type: string, x: number, y: number, target = header) {
        target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
    }

    beforeEach(() => {
        TestBed.configureTestingModule({
            imports: [AiSidebar],
            providers: [
                { provide: Ai, useValue: {} },
                { provide: Notifier, useValue: { showError: vi.fn() } },
            ],
        });
        fixture = TestBed.createComponent(AiSidebar);
        fixture.componentRef.setInput('documentId', 'fixture');
        fixture.detectChanges();
        header = fixture.nativeElement.querySelector('.window-header');
        const panel: HTMLElement = fixture.nativeElement.querySelector('.gemini-floating-window');
        // jsdom has no physical layout; supply a visible panel rectangle and
        // dispatch actual DOM events into the rendered component handlers.
        vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({
            x: 850,
            y: 100,
            left: 850,
            top: 100,
            right: 1330,
            bottom: 700,
            width: 480,
            height: 600,
            toJSON: () => ({}),
        });
    });

    afterEach(() => {
        fixture?.destroy();
        Object.defineProperty(window, 'innerWidth', originalWidth);
        Object.defineProperty(window, 'innerHeight', originalHeight);
        TestBed.resetTestingModule();
    });

    it('does not drag in narrow or short landscape viewports', () => {
        for (const [width, height] of [
            [390, 844],
            [844, 390],
            [1024, 500],
        ]) {
            viewport(width, height);
            pointer('pointerdown', 100, 100);
            pointer('pointermove', 300, 300);
            pointer('pointerup', 300, 300);
            expect(fixture.componentInstance.position()).toEqual({ x: 0, y: 0 });
        }
    });

    it('clamps desktop drag at the visible viewport and stops after pointer release', () => {
        viewport(1365, 768);
        pointer('pointerdown', 100, 100);
        pointer('pointermove', 300, 300);
        expect(fixture.componentInstance.position()).toEqual({ x: 27, y: 60 });
        pointer('pointerup', 300, 300);
        pointer('pointermove', 200, 150);
        expect(fixture.componentInstance.position()).toEqual({ x: 27, y: 60 });
        fixture.componentInstance.toggleMaximize();
        expect(fixture.componentInstance.position()).toEqual({ x: 0, y: 0 });
        pointer('pointerdown', 100, 100);
        pointer('pointermove', 300, 300);
        pointer('pointerup', 300, 300);
        expect(fixture.componentInstance.position()).toEqual({ x: 0, y: 0 });
    });

    it('keeps the Collab AI identity, draft and keyboard focus through minimizing and restoring', async () => {
        viewport(1365, 768);
        const root: HTMLElement = fixture.nativeElement;
        const workspace = root.querySelector('.gemini-floating-window')!;
        expect(workspace.getAttribute('aria-label')).toBe('Floating Collab AI Assistant');
        expect(root.querySelector('.brand-title')?.textContent?.trim()).toBe('Collab AI');
        expect(root.querySelector('.window-header mat-icon')).toBeNull();
        fixture.componentInstance.chatInput.setValue('Keep this draft');
        const minimize = root.querySelector<HTMLButtonElement>('[aria-label="Minimize"]')!;
        minimize.focus();
        minimize.click();
        fixture.detectChanges();
        await fixture.whenStable();
        const restore = root.querySelector<HTMLButtonElement>('.pill-restore')!;
        expect(restore.getAttribute('aria-label')).toBe('Restore Collab AI Assistant');
        expect(restore.querySelector('svg')).not.toBeNull();
        expect(document.activeElement).toBe(restore);
        fixture.componentInstance.isStreaming.set(true);
        fixture.detectChanges();
        expect(restore.getAttribute('aria-label')).toContain('generating reply');
        fixture.componentInstance.isStreaming.set(false);
        restore.click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(fixture.componentInstance.chatInput.value).toBe('Keep this draft');
        expect(document.activeElement).toBe(root.querySelector('[aria-label="Minimize"]'));
    });

    it('does not start dragging when using a header action', () => {
        viewport(1365, 768);
        const closeButton: HTMLButtonElement = header.querySelector('[aria-label="Close"]')!;
        pointer('pointerdown', 100, 100, closeButton);
        pointer('pointermove', 300, 300);
        pointer('pointerup', 300, 300);
        expect(fixture.componentInstance.position()).toEqual({ x: 0, y: 0 });
    });
});
