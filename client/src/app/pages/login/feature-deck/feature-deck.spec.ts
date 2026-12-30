import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoginFeatureDeck } from './feature-deck';
import { PROOF } from '../editor-preview/merge-copy';

function setup() {
    const fixture = TestBed.createComponent(LoginFeatureDeck);
    fixture.componentRef.setInput('term', 'old');
    fixture.componentRef.setInput('documentName', 'Working draft');
    fixture.componentRef.setInput('merged', false);
    fixture.detectChanges();
    return fixture;
}

describe('Login feature deck', () => {
    afterEach(() => TestBed.resetTestingModule());

    // Stable CI identity from PR #60. Preserve the original combined behavioral
    // contract alongside the more detailed tests below; only the obsolete
    // disclosure/document-card markup changed to accessible panels and input.
    it('reflects the real local revision state and opens the notebook on request', () => {
        const fixture = setup();
        const host: HTMLElement = fixture.nativeElement;
        expect(host.querySelectorAll('[role=tab]')).toHaveLength(3);
        expect(host.querySelectorAll('[role=tabpanel]')).toHaveLength(3);
        expect(host.querySelector('.sync-draft strong')?.textContent?.trim()).toBe('old');
        expect(host.querySelector('.sync-result')?.textContent).toContain(
            'Two independent revisions',
        );

        fixture.componentRef.setInput('term', 'quiet');
        fixture.componentRef.setInput('documentName', 'Field research');
        fixture.componentRef.setInput('proof', 'Meet at the quiet station at dawn.');
        fixture.componentRef.setInput('merged', true);
        fixture.componentInstance.selectTopic('return');
        fixture.detectChanges();
        expect(host.querySelector('.sync-result')?.textContent).toContain(
            'Merged in your notebook',
        );
        expect(host.querySelector('.sync-draft strong')?.textContent?.trim()).toBe('quiet');
        expect(host.querySelector<HTMLInputElement>('#workspace-draft-name')?.value).toBe(
            'Field research',
        );
        expect(host.querySelector('.record-status')?.textContent).toContain('Merged locally');

        fixture.componentRef.setInput('term', '   ');
        fixture.componentInstance.selectTopic('write');
        fixture.detectChanges();
        expect(host.querySelector('.sync-draft strong')?.textContent?.trim()).toBe('…');
        const activate = vi.fn();
        fixture.componentInstance.openNotebook.subscribe(activate);
        const link = host.querySelector<HTMLAnchorElement>('.write-pane .feature-action')!;
        expect(link.getAttribute('href')).toBe('/login#playground');
        link.addEventListener('click', (event) => event.preventDefault());
        link.click();
        expect(activate).toHaveBeenCalledTimes(1);
    });

    it('uses a single stable keyboard-selected panel and makes inactive panels inert', () => {
        const fixture = setup();
        const host: HTMLElement = fixture.nativeElement;
        const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role=tab]')];
        const panes = [...host.querySelectorAll<HTMLElement>('[role=tabpanel]')];
        expect(tabs).toHaveLength(3);
        expect(panes.map((panel) => panel.hidden)).toEqual([false, true, true]);
        expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);
        tabs[0].dispatchEvent(
            new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }),
        );
        fixture.detectChanges();
        expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual([
            'false',
            'false',
            'true',
        ]);
        expect(panes.map((pane) => pane.hasAttribute('inert'))).toEqual([true, true, false]);
        tabs[2].dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
        );
        fixture.detectChanges();
        expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    });

    it('reflects the actual local revision and only emits a valid merge action', () => {
        const fixture = setup();
        const host: HTMLElement = fixture.nativeElement;
        const merge = vi.fn();
        fixture.componentInstance.mergeRevisions.subscribe(merge);
        const proofAction = host.querySelector<HTMLButtonElement>('.write-pane .proof-action')!;
        expect(host.querySelector('.sync-draft strong')?.textContent?.trim()).toBe('old');
        expect(proofAction.disabled).toBe(false);
        fixture.componentRef.setInput('term', '   ');
        fixture.detectChanges();
        expect(proofAction.disabled).toBe(true);
        expect(host.querySelector('.sync-draft strong')?.textContent?.trim()).toBe('…');
        fixture.componentRef.setInput('term', 'quiet');
        fixture.detectChanges();
        proofAction.click();
        expect(merge).toHaveBeenCalledTimes(1);
        fixture.componentRef.setInput('mergePending', true);
        fixture.detectChanges();
        expect(proofAction.disabled).toBe(true);
        fixture.componentRef.setInput('proof', 'Meet at the quiet station at dawn.');
        fixture.componentRef.setInput('merged', true);
        fixture.componentRef.setInput('mergePending', false);
        fixture.detectChanges();
        expect(proofAction.disabled).toBe(true);
        expect(host.querySelector('.sync-proof-sheet')?.textContent).toContain(
            'Meet at the quiet station at dawn.',
        );
        fixture.componentRef.setInput('merged', false);
        fixture.componentRef.setInput('proof', PROOF.changed);
        fixture.detectChanges();
        expect(proofAction.disabled).toBe(true);
        expect(proofAction.textContent).toContain('Notebook was edited');
    });

    it('keeps the role exercise separate and preserves edits when switching to read-only', () => {
        const fixture = setup();
        const component = fixture.componentInstance;
        component.selectTopic('access');
        component.selectedRole.set('EDITOR');
        component.updateRoleDraft('A local example.');
        fixture.detectChanges();
        const field = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
        expect(field.readOnly).toBe(false);
        expect(field.value).toBe('A local example.');
        expect(component.roleCanManage()).toBe(false);
        component.selectedRole.set('VIEWER');
        component.updateRoleDraft('should not change');
        fixture.detectChanges();
        expect(field.readOnly).toBe(true);
        expect(field.value).toBe('A local example.');
        component.selectedRole.set('OWNER');
        fixture.detectChanges();
        expect(component.roleCanManage()).toBe(true);
        expect(field.readOnly).toBe(false);
    });

    it('renames and opens the existing notebook using the parent actions and real current state', () => {
        const fixture = setup();
        const component = fixture.componentInstance;
        component.selectTopic('return');
        fixture.componentRef.setInput('notebookState', 'ready');
        fixture.componentRef.setInput('documentName', 'Field research');
        fixture.detectChanges();
        const host: HTMLElement = fixture.nativeElement;
        const rename = vi.fn(),
            open = vi.fn();
        component.renameNotebook.subscribe(rename);
        component.openNotebook.subscribe(open);
        const input = host.querySelector<HTMLInputElement>('#workspace-draft-name')!;
        expect(input.value).toBe('Field research');
        expect(host.querySelector('.record-status')?.textContent).toContain('Notebook open');
        input.value = 'Research notes';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        expect(rename).toHaveBeenCalledWith('Research notes');
        const link = host.querySelector<HTMLAnchorElement>('.return-pane .proof-action')!;
        expect(link.getAttribute('href')).toBe('/login#playground');
        link.addEventListener('click', (event) => event.preventDefault());
        link.click();
        expect(open).toHaveBeenCalledTimes(1);
    });
});
