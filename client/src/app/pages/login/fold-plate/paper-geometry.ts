// Orthographic projection of the two actual studio-rendered manuscript faces.
// A bounded rigid transform keeps each printed surface and its physical sheet
// together as two drafts close. Corners are also the keyboard focus/hit path.
const faces = [
    [
        [89.93, 11.26],
        [570.95, 70.26],
        [498.24, 661.81],
        [17.22, 602.81],
    ],
    [
        [299.87, 133.37],
        [777.14, 49.31],
        [880.75, 636.25],
        [403.47, 720.31],
    ],
];
export function paperLeaves(value: number) {
    const t = (92 - Math.min(100, Math.max(0, value))) / 92;
    return faces.map((corners, id) => {
        const angle = ((id === 0 ? -15 : 2) * t * Math.PI) / 180,
            c = Math.cos(angle),
            s = Math.sin(angle);
        const px = 445,
            py = 330,
            dx = px - px * c + py * s + (id === 0 ? 159 : -14) * t,
            dy = py - px * s - py * c + (id === 0 ? 47 : -4) * t;
        const p = (x: number, y: number) =>
            (c * x - s * y + dx).toFixed(2) + ' ' + (s * x + c * y + dy).toFixed(2);
        return {
            id,
            rules: id === 1,
            face: corners.map(([x, y], i) => (i ? 'L' : 'M') + p(x, y)).join('') + 'Z',
            pose: 'matrix(' + [c, s, -s, c, dx, dy].map((n) => n.toFixed(5)).join(' ') + ')',
        };
    });
}
