// Evaluate rendered CSS rather than testing design-token spellings. Canvas resolves
// computed rgb(), color(srgb …), or color-mix() results into the same sRGB space.
function inspectStudioPalette() {
    const pixel = document.createElement('canvas');
    pixel.width = pixel.height = 1;
    const ctx = pixel.getContext('2d', { willReadFrequently: true });
    const rgb = (selector, property) => {
        ctx.fillStyle = getComputedStyle(document.querySelector(selector))[property];
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
        if (a !== 255) throw new Error('Expected an opaque reference color for ' + selector);
        return [r, g, b];
    };
    const lightness = (color) =>
        color
            .map((v) => v / 255)
            .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const textPairs = [
        ['.dek', '.folio'],
        ['.merge', '.merge'],
        ['.explain', '.folio'],
        ['.notebook-name', '.demo-header'],
        ['.hero .eyebrow', '.folio'],
        ['h1 em', '.folio'],
        ['.margin-note p', '.playground'],
        ['.notebook-edge a', '.playground'],
        ['.notebook-annotation strong', '.playground'],
        ['.demo-badge', '.demo-header'],
        ['.demo-start', '.demo-start'],
        ['.preview-kicker', '.demo-frame'],
        ['.demo-teammate', '.demo-collab'],
        ['.demo-footer', '.demo-frame'],
        ['.guide-action', '.guide-action'],
        ['.masthead .wordmark', '.masthead'],
        ['.chapter-navigation a', '.masthead'],
        ['.chapter-navigation a:nth-child(2)', '.masthead'],
        ['.appearance', '.masthead'],
        ['.masthead-sign-in', '.masthead-sign-in'],
    ];
    return {
        textPairs: textPairs.map(([ink, paper]) => ({
            ink,
            ratio: contrast(lightness(rgb(ink, 'color')), lightness(rgb(paper, 'backgroundColor'))),
        })),
        surfaces: ['.playground', '.demo-header'].map((s) => rgb(s, 'backgroundColor')),
        // The user's dark theme is an actual neutral ink hierarchy, not
        // visually blue/colored surfaces hidden behind a token name.
        inkSurfaces: document.querySelector('.landing').classList.contains('night')
            ? [
                  '.landing',
                  '.folio',
                  // The floating shell is transparent; measure the actual
                  // opaque navigation rail instead of the empty surrounding area.
                  '.masthead',
                  '.playground',
                  '.demo-frame',
                  '.demo-header',
                  '.demo-collab',
                  '.feature-stage',
                  '.product-guide',
              ].map((selector) => ({ selector, color: rgb(selector, 'backgroundColor') }))
            : [],
        presence: ['.demo-replica i', '.demo-replica.teammate i'].map((s) =>
            contrast(
                lightness(rgb(s, 'backgroundColor')),
                lightness(rgb('.demo-collab', 'backgroundColor')),
            ),
        ),
    };
}
module.exports = { inspectStudioPalette };
