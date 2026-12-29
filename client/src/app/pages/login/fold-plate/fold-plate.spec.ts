import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { FoldPlate, foldSample } from './fold-plate';
import { paperLeaves } from './paper-geometry';
describe('Fold plate', () => {
    it('opens a single binding into distinct pages with finite coordinates and an inked cover', () => {
        const opened = paperLeaves(100),
            closed = paperLeaves(0);
        expect(opened).toHaveLength(2);
        expect(new Set(opened.map((v) => v.face)).size).toBe(2);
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
            slider = host.querySelector<HTMLInputElement>('input[type="range"]')!,
            page = host.querySelector('[data-sheet="0"]')!;
        const before = page.getAttribute('transform');
        slider.value = '35';
        slider.dispatchEvent(new Event('input'));
        fixture.detectChanges();
        expect(slider.getAttribute('aria-valuetext')).toBe('35% open');
        expect(host.querySelector('[data-sheet="0"]')).toBe(page);
        expect(page.getAttribute('transform')).not.toBe(before);
    });

    it('takes a bounded reversible number of stops through the paper projection', () => {
        const points = Array.from({ length: 1100 }, (_, i) => foldSample(20, 92, i));
        expect(foldSample(20, 92, -1)).toBe(20);
        expect(points[460]).toBe(56);
        expect(points.at(-1)).toBe(92);
        expect(new Set(points).size).toBeLessThanOrEqual(29);
        expect([...points].sort((a, b) => a - b)).toEqual(points);
        expect(foldSample(92, 20, 460)).toBe(56);
        expect(foldSample(92, 20, 1000)).toBe(20);
    });
    it('can close and reopen instantly when reduced motion is requested', async () => {
        const media = Object.assign(new EventTarget(), { matches: true });
        vi.stubGlobal('matchMedia', () => media);
        const fixture = TestBed.createComponent(FoldPlate);
        try {
            fixture.detectChanges();
            await fixture.whenStable();
            const plate = fixture.componentInstance;
            expect(plate.open()).toBe(92);
            plate.turn();
            expect(plate.open()).toBe(20);
            plate.turn();
            expect(plate.open()).toBe(92);
        } finally {
            fixture.destroy();
            vi.unstubAllGlobals();
        }
    });
});
