// Used only in the Docker smoke workflow against a disposable local stack.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.DOCKER_SMOKE_PLAYWRIGHT);

(async () => {
    const browser = await chromium.launch({
        executablePath: process.env.DOCKER_SMOKE_CHROME,
        headless: true,
    });
    try {
        const context = await browser.newContext({ serviceWorkers: 'block' });
        const outside = [];
        await context.route('**/*', (route) => {
            const url = new URL(route.request().url());
            if (['http://localhost:4200', 'http://localhost:3000'].includes(url.origin)) {
                return route.continue();
            }
            outside.push(url.origin);
            return route.abort(); // No external provider, CDN or production access.
        });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        const live = page.waitForResponse(
            (r) => r.url() === 'http://localhost:4200/api/v1/health/live',
            { timeout: 30000 },
        );
        await page.goto('http://localhost:4200/', {
            waitUntil: 'domcontentloaded',
            timeout: 30000,
        });
        await page.waitForURL('**/login', { timeout: 30000 });
        const response = await live;
        assert.equal(response.status(), 200);
        assert.equal(response.headers()['x-collabdocs-migration-fence'], 'false');
        await page
            .getByRole('heading', { name: process.env.DOCKER_SMOKE_HEADING || 'Write together, in real time.', exact: true })
            .waitFor({ timeout: 30000 });
        await page
            .getByText('Google sign-in is not configured for this development environment.')
            .waitFor({ timeout: 10000 });
        assert.equal(await page.locator('#googleButtonContainer iframe').count(), 0);
        assert.ok(!outside.some((origin) => origin.includes('accounts.google.com')),
            'Google SDK should not load when OAuth is unconfigured');
        assert.ok(!outside.some((origin) => /onrender\.com|neon\.tech|supabase\.co|cloudinary\.com|generativelanguage\.googleapis\.com/.test(origin)),
            'A local build attempted an external application/provider URL');
        assert.deepEqual(errors, []);
        console.log('Actual Chromium login UI loaded through Compose proxy, no external provider requested.');
    } finally {
        await browser.close();
    }
})().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
