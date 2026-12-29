import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { MatMenuModule, MatMenuTrigger } from '@angular/material/menu';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StableMenuFocus } from './stable-menu-focus';

@Component({
    standalone: true,
    imports: [MatMenuModule, StableMenuFocus],
    template: `
        <button appStableMenuFocus [matMenuTriggerFor]="menu">Actions</button>
        <mat-menu #menu="matMenu">
            <button mat-menu-item>Share</button>
        </mat-menu>
        <button class="outside">Documents</button>
    `,
})
class MenuTriggerFixture {}

describe('Opt-in action menu dismissal', () => {
    let fixture: ComponentFixture<MenuTriggerFixture>;
    let button: HTMLButtonElement;
    let trigger: MatMenuTrigger;

    const render = async () => {
        fixture.detectChanges();
        await fixture.whenStable();
    };

    beforeEach(async () => {
        TestBed.configureTestingModule({ imports: [MenuTriggerFixture] });
        fixture = TestBed.createComponent(MenuTriggerFixture);
        await render();
        const debug = fixture.debugElement.query(By.directive(MatMenuTrigger));
        trigger = debug.injector.get(MatMenuTrigger);
        button = debug.nativeElement;
    });
    afterEach(() => TestBed.resetTestingModule());

    it('closes on Escape while the trigger still owns focus before the first menu render', async () => {
        button.focus();
        trigger.openMenu();
        expect(trigger.menuOpen).toBe(true);
        button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(trigger.menuOpen).toBe(false);
        await render();
        expect(document.activeElement).toBe(button);
    });

    it('lets an outside control retain focus after menu closure', async () => {
        trigger.openMenu();
        await render();
        trigger.closeMenu();
        const outside: HTMLButtonElement = fixture.nativeElement.querySelector('.outside');
        outside.focus();
        await render();
        expect(document.activeElement).toBe(outside);
    });
});
