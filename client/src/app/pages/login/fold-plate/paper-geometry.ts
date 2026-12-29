// An orthographic projection of curved leaves sharing one binding. This is our own
// illustration: no WebGL, bitmap, frame assets, animation loop, or remote renderer.
const LEAVES = 37;
type Point = readonly [number, number];
const coordinates = ([x, y]: Point) => x.toFixed(1) + ' ' + y.toFixed(1);
const mix = (a: readonly number[], b: readonly number[], f: number) =>
    '#' +
    a
        .map((v, i) =>
            Math.round(v + (b[i] - v) * f)
                .toString(16)
                .padStart(2, '0'),
        )
        .join('');

export function paperLeaves(open: number) {
    const spread = 0.26 + (0.74 * Math.min(100, Math.max(0, open))) / 100;
    return Array.from({ length: LEAVES }, (_, index) => {
        const fraction = index / (LEAVES - 1);
        const angle = (-1.53 + fraction * 3.1) * spread + (1 - spread) * 0.36;
        const project = (s: number, t: number): Point => {
            const a = angle + 0.35 * Math.sin(Math.PI * s) - 0.28 * s * s + 0.11 * (t - 0.5) * s;
            const x = 240 * s * Math.sin(a);
            const h = 239 * s * Math.cos(a) - 20 * s * s + 11 * Math.sin(Math.PI * t) * s * s;
            const z = 228 * t + 13 * s * s * Math.cos(angle);
            return [
                302 + 1.14 * x + 0.57 * z,
                355 + 0.128 * x - 1.03 * h - 0.43 * z + 6 * Math.sin(Math.PI * t) * s * s,
            ];
        };
        // Three quadratic arcs keep each edge smooth at large desktop scales.
        const curve = (s: number, end: number, t: number) => {
            let path = '';
            for (let i = 0; i < 3; i++) {
                const a = s + ((end - s) * i) / 3,
                    b = s + ((end - s) * (i + 1)) / 3;
                const p = project(a, t),
                    q = project(b, t),
                    m = project((a + b) / 2, t);
                path +=
                    'Q' +
                    coordinates([2 * m[0] - (p[0] + q[0]) / 2, 2 * m[1] - (p[1] + q[1]) / 2]) +
                    ' ' +
                    coordinates(q);
            }
            return path;
        };
        const rim =
            'M' + coordinates(project(0, 1)) + curve(0, 1, 1) + 'L' + coordinates(project(1, 0));
        const face = rim + curve(1, 0, 0) + 'Z';
        const shadow = mix(
            [56, 18, 31],
            [255, 112, 48],
            0.3 + 0.67 * (0.5 + 0.5 * Math.cos((fraction - 0.25) * Math.PI * 2)) ** 0.55,
        );
        const mid = mix(
            [124, 27, 36],
            [255, 162, 85],
            0.25 + 0.66 * Math.abs(Math.sin(fraction * Math.PI * 1.4)),
        );
        const edge = mix([247, 128, 67], [255, 218, 139], 0.7 * Math.abs(Math.sin(fraction * 2)));
        const rules =
            index === LEAVES - 1
                ? Array.from({ length: 7 }, (_, j) => {
                      const t = 0.18 + j * 0.05;
                      return (
                          'M' + coordinates(project(0.48, t)) + curve(0.48, j === 6 ? 0.66 : 0.8, t)
                      );
                  }).join(' ')
                : '';
        return { id: index, face, rim, rules, shadow, mid, edge };
    });
}
