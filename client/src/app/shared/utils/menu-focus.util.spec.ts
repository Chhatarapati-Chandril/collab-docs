import { Component, inject, Injector } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { restoreMenuFocusAfterClose } from './menu-focus.util';

@Component({
    standalone: true,
    template: `
        <button class="trigger">Appearance</button>
        <div id="closing-panel"><button class="choice">System</button></div>
        <button class="outside">Documents</button>
    `,
})
class MenuFocusFixture {
    readonly injector = inject(Injector);
}

describe('Safe Material menu focus recovery', () => {
    let fixture: ComponentFixture<MenuFocusFixture>;
    let trigger: HTMLButtonElement;
    let choice: HTMLButtonElement;
    let outside: HTMLButtonElement;
    const state = { menuOpen: false };

    const render = async () => {
        fixture.detectChanges();
        await fixture.whenStable();
    };

    beforeEach(async () => {
        TestBed.configureTestingModule({ imports: [MenuFocusFixture] });
        fixture = TestBed.createComponent(MenuFocusFixture);
        await render();
        const host: HTMLElement = fixture.nativeElement;
        trigger = host.querySelector('.trigger')!;
        choice = host.querySelector('.choice')!;
        outside = host.querySelector('.outside')!;
        state.menuOpen = false;
    });

    afterEach(() => TestBed.resetTestingModule());

    it('restores focus from a closing menu or the document after deferred item focus', async () => {
        choice.focus();
        restoreMenuFocusAfterClose(
            'keydown',
            trigger,
            state,
            { id: 'closing-panel' },
            fixture.componentInstance.injector,
        );
        await render();
        expect(document.activeElement).toBe(trigger);

        trigger.blur();
        expect(document.activeElement).toBe(document.body);
        restoreMenuFocusAfterClose(
            undefined,
            trigger,
            state,
            { id: 'closing-panel' },
            fixture.componentInstance.injector,
        );
        await render();
        expect(document.activeElement).toBe(trigger);
    });

    it('preserves a deliberate Tab destination and focus on an unrelated control', async () => {
        choice.focus();
        restoreMenuFocusAfterClose(
            'tab',
            trigger,
            state,
            { id: 'closing-panel' },
            fixture.componentInstance.injector,
        );
        outside.focus();
        await render();
        expect(document.activeElement).toBe(outside);

        restoreMenuFocusAfterClose(
            'click',
            trigger,
            state,
            { id: 'closing-panel' },
            fixture.componentInstance.injector,
        );
        await render();
        expect(document.activeElement).toBe(outside);
    });

    it('does not steal focus after reopening or destroying the trigger before rendering', async () => {
        choice.focus();
        restoreMenuFocusAfterClose(
            'keydown',
            trigger,
            state,
            { id: 'closing-panel' },
            fixture.componentInstance.injector,
        );
        state.menuOpen = true;
        await render();
        expect(document.activeElement).toBe(choice);

        state.menuOpen = false;
        restoreMenuFocusAfterClose(
            'keydown',
            trigger,
            state,
            { id: 'closing-panel' },
            fixture.componentInstance.injector,
        );
        trigger.remove();
        await render();
        expect(document.activeElement).toBe(choice);
    });
});
