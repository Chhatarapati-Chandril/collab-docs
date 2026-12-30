import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoginFeatureDeck } from './feature-deck';

describe('Login feature deck', () => {
    afterEach(() => TestBed.resetTestingModule());

    it('reflects the real local revision state and opens the notebook on request', () => {
        const fixture = TestBed.createComponent(LoginFeatureDeck);
        fixture.componentRef.setInput('term', 'old');
        fixture.componentRef.setInput('documentName', 'Working draft');
        fixture.componentRef.setInput('merged', false);
        fixture.detectChanges();
        const host: HTMLElement = fixture.nativeElement;
        expect(host.querySelectorAll('details')).toHaveLength(3);
        expect(host.querySelector('.sync-draft strong')?.textContent?.trim()).toBe('old');
        expect(host.querySelector('.sync-result')?.textContent).toContain(
            'Two independent revisions',
        );

        fixture.componentRef.setInput('term', 'quiet');
        fixture.componentRef.setInput('documentName', 'Field research');
        fixture.componentRef.setInput('merged', true);
        fixture.detectChanges();
        expect(host.querySelector('.sync-result')?.textContent).toContain(
            'Merged in your notebook',
        );
        expect(host.querySelector('.sync-draft strong')?.textContent?.trim()).toBe('quiet');
        expect(host.querySelector('.document-mini strong')?.textContent?.trim()).toBe(
            'Field research',
        );

        fixture.componentRef.setInput('term', '   ');
        fixture.detectChanges();
        expect(host.querySelector('.sync-draft strong')?.textContent?.trim()).toBe('…');
        const activate = vi.fn();
        fixture.componentInstance.openNotebook.subscribe(activate);
        const link = host.querySelector<HTMLAnchorElement>('.feature-action')!;
        expect(link.getAttribute('href')).toBe('/login#playground');
        link.addEventListener('click', (event) => event.preventDefault());
        link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        expect(activate).toHaveBeenCalledTimes(1);
    });
});
