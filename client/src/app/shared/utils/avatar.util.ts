/**
 * Generates up to two initials from a user's name.
 * e.g. "John Doe" -> "JD"
 */
export function getInitial(name: string): string {
    if (!name) return '';
    return name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((word) => word[0]?.toUpperCase() ?? '')
        .join('');
}

function getHue(identifier: string): number {
    if (!identifier) return 0;
    let hash = 0;
    for (let i = 0; i < identifier.length; i++) {
        hash = identifier.charCodeAt(i) + ((hash << 5) - hash);
    }
    return Math.abs(hash % 360);
}

/**
 * Deterministically generates a vibrant HSL color string based on a user ID or name string.
 * This ensures the same user always gets the same avatar color across the application.
 */
export function getColorForUser(identifier: string): string {
    if (!identifier) return '#9e9e9e'; // Default grey for missing identifiers
    return `hsl(${getHue(identifier)}, 70%, 45%)`;
}

/**
 * Deterministically generates a muted, pastel HSL color string based on a document ID.
 * Useful for large background areas.
 */
export function getColorForId(identifier: string): string {
    if (!identifier) return 'var(--mat-sys-surface-container-highest)';
    return `hsl(${getHue(identifier)}, 40%, var(--doc-bg-lightness, 92%))`;
}

/** A readable foreground for an opaque avatar color. Invalid/unsupported peer colors fall back to grey. */
export function getAvatarColors(color: unknown): {
    background: string;
    foreground: '#000000' | '#ffffff';
} {
    const candidate = typeof color === 'string' ? color.trim() : '';
    let background = '#9e9e9e';
    let channels = [158 / 255, 158 / 255, 158 / 255];
    const hex = /^#([0-9a-f]{6})$/i.exec(candidate);
    const hsl = /^hsl\(\s*([\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*\)$/i.exec(candidate);
    if (hex) {
        background = candidate;
        const value = Number.parseInt(hex[1], 16);
        channels = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((n) => n / 255);
    } else if (hsl) {
        const [hue, saturation, lightness] = hsl.slice(1).map(Number);
        if (
            hue >= 0 &&
            hue <= 360 &&
            saturation >= 0 &&
            saturation <= 100 &&
            lightness >= 0 &&
            lightness <= 100
        ) {
            const light = lightness / 100;
            const amplitude = (saturation / 100) * Math.min(light, 1 - light);
            // CSS Color 4 HSL to sRGB, avoiding DOM-dependent parsing in services/tests.
            const component = (n: number) => {
                const k = (n + hue / 30) % 12;
                return light - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1));
            };
            channels = [component(0), component(8), component(4)];
            background = candidate;
        }
    }
    const linear = channels.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
    const whiteContrast = 1.05 / (luminance + 0.05);
    const blackContrast = (luminance + 0.05) / 0.05;
    return { background, foreground: whiteContrast > blackContrast ? '#ffffff' : '#000000' };
}
