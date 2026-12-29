import { describe, expect, it } from 'vitest';
import { getAvatarColors, getColorForUser } from './avatar.util';

// Independently calculate sRGB for the fixed HSL palette using the chroma/sector formula.
function paletteRgb(hue: number): number[] {
    const chroma = 0.63;
    const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
    const sectors = [
        [chroma, x, 0],
        [x, chroma, 0],
        [0, chroma, x],
        [0, x, chroma],
        [x, 0, chroma],
        [chroma, 0, x],
    ];
    return sectors[Math.floor(hue / 60)].map((v) => Math.round((v + 0.135) * 255) / 255);
}
function relativeLuminance(rgb: number[]): number {
    const srgb = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return srgb[0] * 0.2126 + srgb[1] * 0.7152 + srgb[2] * 0.0722;
}

describe('Accessible avatar foregrounds', () => {
    it('preserves every deterministic palette color and chooses at least 4.5 to 1 contrast', () => {
        for (let hue = 0; hue < 360; hue++) {
            const color = `hsl(${hue}, 70%, 45%)`;
            const pair = getAvatarColors(color);
            const luminance = relativeLuminance(paletteRgb(hue));
            const contrast =
                pair.foreground === '#ffffff'
                    ? 1.05 / (luminance + 0.05)
                    : (luminance + 0.05) / 0.05;
            expect(pair.background).toBe(color);
            expect(contrast).toBeGreaterThanOrEqual(4.5);
        }
        const color = getColorForUser('fixture-owner');
        expect(getAvatarColors(color).background).toBe(color);
    });

    it('handles opaque hex colors including reproduced light-green contrast failure', () => {
        expect(getAvatarColors('#50c322')).toEqual({
            background: '#50c322',
            foreground: '#000000',
        });
        expect(getAvatarColors('#1253ad')).toEqual({
            background: '#1253ad',
            foreground: '#ffffff',
        });
        expect(getAvatarColors('#ffffff').foreground).toBe('#000000');
        expect(getAvatarColors('#000000').foreground).toBe('#ffffff');
    });

    it('normalizes unsupported and malformed peer colors to a readable opaque grey', () => {
        for (const color of [
            null,
            undefined,
            42,
            {},
            '',
            'transparent',
            '#abcd',
            'hsl(999, 70%, 45%)',
            'hsl(0, 110%, 45%)',
            'hsl(0, 70%, 105%)',
            'hsl(., 70%, 45%)',
        ]) {
            expect(getAvatarColors(color)).toEqual({
                background: '#9e9e9e',
                foreground: '#000000',
            });
        }
        expect(getAvatarColors(' HSL(360, 70%, 45%) ').background).toBe('HSL(360, 70%, 45%)');
    });
});
