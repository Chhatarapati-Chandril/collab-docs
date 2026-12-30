import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { LoginProductGuide } from './product-guide';

describe('Login product guide', () => {
    afterEach(() => TestBed.resetTestingModule());

    it('renders native exclusive disclosures and only one initial answer', () => {
        const fixture = TestBed.createComponent(LoginProductGuide);
        fixture.detectChanges();
        const host: HTMLElement = fixture.nativeElement;
        const questions = [...host.querySelectorAll<HTMLDetailsElement>('details')];
        expect(questions).toHaveLength(4);
        expect(questions.map((item) => item.open)).toEqual([true, false, false, false]);
        expect(new Set(questions.map((item) => item.getAttribute('name')))).toEqual(
            new Set(['collabdocs-product-questions']),
        );
        expect(
            new Set(questions.map((item) => item.querySelector('summary')?.textContent)).size,
        ).toBe(4);
        expect(questions[1].querySelector('.answer')?.textContent).toContain('stay in memory');
        expect(questions[3].querySelector('.answer')?.textContent).toContain('document context');
    });

    it('keeps the actual sign-in anchor and public source separate from the local demo', () => {
        const fixture = TestBed.createComponent(LoginProductGuide);
        fixture.detectChanges();
        const host: HTMLElement = fixture.nativeElement;
        expect(host.querySelector('.guide-action')?.getAttribute('href')).toBe('/login#top');
        const source = host.querySelector('.guide-footer a') as HTMLAnchorElement;
        expect(source.href).toBe('https://github.com/Chhatarapati-Chandril/collab-docs');
        expect(source.relList.contains('noopener')).toBe(true);
        expect(source.relList.contains('noreferrer')).toBe(true);
    });
});
