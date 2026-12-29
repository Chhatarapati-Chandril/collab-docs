import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { FoldPlate } from './fold-plate';
import { paperLeaves } from './paper-geometry';
describe('Fold plate', () => {
    it('opens a single binding into distinct pages with finite coordinates and an inked cover', () => {
        const opened = paperLeaves(100),
            closed = paperLeaves(0);
        expect(opened).toHaveLength(37);
        expect(new Set(opened.map((v) => v.face)).size).toBe(37);
        expect(opened[0].face).not.toEqual(closed[0].face);
        expect(opened.every((v) => !v.face.includes('NaN') && v.face.endsWith('Z'))).toBe(true);
        expect(opened.filter((v) => v.rules)).toHaveLength(1);
        expect(paperLeaves(-1)).toEqual(closed);
        expect(paperLeaves(110)).toEqual(opened);
    });
    it('responds to native slider input without recreating the leaves', () => {
        const fixture = TestBed.createComponent(FoldPlate);
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement,
            slider = host.querySelector('input')!,
            page = host.querySelector('path')!;
        const before = page.getAttribute('d');
        slider.value = '35';
        slider.dispatchEvent(new Event('input'));
        fixture.detectChanges();
        expect(slider.getAttribute('aria-valuetext')).toBe('35% open');
        expect(host.querySelector('path')).toBe(page);
        expect(page.getAttribute('d')).not.toBe(before);
    });
});
