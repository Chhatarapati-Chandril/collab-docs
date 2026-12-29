// Each page is one continuous plane. The arm translates, lifts and bends its
// free edge as the deck opens. The cover ink follows the same projection.
const LEAVES = 37;
const point = (x: number, y: number) => `${x.toFixed(2)} ${y.toFixed(2)}`;
const color = (a: number[], b: number[], t: number) =>
    '#' +
    a
        .map((v, i) =>
            Math.round(v + (b[i] - v) * t)
                .toString(16)
                .padStart(2, '0'),
        )
        .join('');
export function paperLeaves(open: number) {
    const u = Math.max(0, Math.min(100, open)) / 100;
    return Array.from({ length: LEAVES }, (_, id) => {
        const f = id / (LEAVES - 1),
            depth = u * f;
        const x = 120 + 205 * depth,
            y = 201 - 136 * depth - 7 * f;
        const p = (s: number, t: number) =>
            point(
                x + 315 * s - 94 * t + 17 * u * (1 - f) * Math.sin(Math.PI * s) * t,
                y + 66 * s + 150 * t - 39 * u * (1 - f) * Math.sin(s * Math.PI) * t,
            );
        const stroke = (x0: number, y0: number, x1: number, y1: number) =>
            'M' + p(x0, y0) + 'L' + p(x1, y1);
        const face =
            'M' +
            p(0, 0) +
            'L' +
            p(1, 0) +
            'L' +
            p(1, 1) +
            'Q' +
            p(0.5, 1 + 0.1 * u * (1 - f)) +
            ' ' +
            p(0, 1) +
            'Z';
        const rim =
            'M' + p(1, 0) + 'L' + p(1, 1) + 'Q' + p(0.5, 1 + 0.1 * u * (1 - f)) + ' ' + p(0, 1);
        const shadow = color([24, 55, 149], [149, 177, 255], f);
        const mid = id === LEAVES - 1 ? '#f9fcff' : color([144, 174, 253], [211, 225, 255], f);
        const edge = id === LEAVES - 1 ? '#d6e6ff' : '#a9c2ff';
        const rules =
            id === LEAVES - 1
                ? [
                      stroke(0.11, 0.1, 0.88, 0.1),
                      stroke(0.11, 0.52, 0.8, 0.52),
                      stroke(0.11, 0.58, 0.67, 0.58),
                      stroke(0.11, 0.64, 0.74, 0.64),
                      stroke(0.11, 0.83, 0.35, 0.83),
                  ].join(' ')
                : '';
        return {
            id,
            face,
            rim,
            rules,
            shadow,
            mid,
            edge,
            label: `matrix(1.05 .22 -.47 .75 ${p(0.11, 0.3)})`,
            tag: `matrix(1.05 .22 -.47 .75 ${p(0.11, 0.427)})`,
        };
    });
}
