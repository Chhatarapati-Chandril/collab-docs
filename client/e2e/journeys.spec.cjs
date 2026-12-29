const { test, expect } = require('@playwright/test');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const requireServer = createRequire(resolve(__dirname, '../../server/package.json'));
const { Pool } = requireServer('pg');
const Y = requireServer('yjs');
const FRONT = 'http://127.0.0.1:4200';
const API = 'http://127.0.0.1:3000/api/v1';
const allowed = new Set([FRONT, 'http://127.0.0.1:3000']);
let pool;

test.beforeAll(() => {
    const url = new URL(process.env.TEST_DATABASE_URL);
    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(url.hostname);
    expect(url.pathname).toBe('/collabdocs_test');
    expect(url.search).toBe('');
    expect(url.hash).toBe('');
    pool = new Pool({ connectionString: url.toString() });
});
test.afterAll(async () => {
    await pool?.end();
});

async function isolated(browser, options = {}) {
    const context = await browser.newContext({ ...options, serviceWorkers: 'block' });
    await context.route('**/*', (route) => {
        // No Google/Gemini/Cloudinary/CDN calls can leave the browser fixture.
        if (allowed.has(new URL(route.request().url()).origin)) return route.continue();
        return route.abort();
    });
    // Ensure an accidental production WebSocket URL cannot escape HTTP routing.
    await context.routeWebSocket('**/*', (ws) => {
        if (new URL(ws.url()).host === '127.0.0.1:3000') ws.connectToServer();
        else ws.close({ code: 1008, reason: 'External fixture network forbidden' });
    });
    return context;
}
async function signIn(context, identity) {
    // External Google ID verification alone is mocked in the harness. The real
    // auth route sets the real HTTP-only refresh cookie; Angular restores it.
    const login = await context.request.post(API + '/auth/google', { data: { idToken: identity } });
    expect(login.status()).toBe(200);
    const cookies = await context.cookies(API);
    expect(cookies.some((cookie) => cookie.name === 'refreshToken' && cookie.httpOnly)).toBe(true);
    return (await login.json()).data.accessToken;
}
async function dashboard(context) {
    const page = await context.newPage();
    await page.goto(FRONT + '/home');
    await expect(page).toHaveURL(/\/home$/);
    await expect(page.getByRole('button', { name: /New document/ })).toBeVisible();
    return page;
}
async function editorReady(page) {
    const editor = page.locator('.ql-editor');
    await expect(editor).toHaveAttribute('contenteditable', 'true');
    await expect(page.locator('.status-connected')).toContainText('Live');
    return editor;
}
async function createBlank(page, title) {
    await page.getByRole('button', { name: /New document/ }).click();
    await page.getByRole('menuitem', { name: /Blank document/ }).click();
    await expect(page).toHaveURL(/\/editor\/[a-zA-Z0-9-]+$/);
    const editor = await editorReady(page);
    await page.locator('.doc-title').click();
    await page.locator('.doc-title-input').fill(title);
    await page.locator('.doc-title-input').press('Enter');
    await expect(page.locator('.doc-title')).toHaveText(title);
    return { editor, id: new URL(page.url()).pathname.split('/').pop() };
}
async function persistedText(id) {
    const result = await pool.query('SELECT "yjsSnapshot" FROM documents WHERE id=$1', [id]);
    if (!result.rows[0]?.yjsSnapshot) return '';
    const doc = new Y.Doc();
    try {
        Y.applyUpdate(doc, new Uint8Array(result.rows[0].yjsSnapshot));
        return doc.getText('content').toString();
    } finally {
        doc.destroy();
    }
}

test('unauthenticated browser is redirected from protected editor', async ({ browser }) => {
    const context = await isolated(browser);
    try {
        const page = await context.newPage();
        await page.goto(FRONT + '/editor/synthetic-protected');
        await expect(page).toHaveURL(/\/login$/);
        await expect(page.getByRole('heading', { name: 'Write as one.' })).toBeVisible();
        await expect(page.locator('.ql-editor')).toHaveCount(0);
    } finally {
        await context.close();
    }
});

test('owner creates, edits, checkpoints and reopens a document', async ({ browser }) => {
    const context = await isolated(browser);
    try {
        await signIn(context, 'browser-owner-fixture');
        const page = await dashboard(context);
        const title = 'Browser QA checkpoint';
        const { editor, id } = await createBlank(page, title);
        const marker = 'Browser persisted marker';
        await editor.click();
        await page.keyboard.type(marker);
        await expect(editor).toContainText(marker);
        await page.goto(FRONT + '/home');
        await expect.poll(() => persistedText(id), { timeout: 20000 }).toContain(marker);
        await page.close();
        const reopened = await dashboard(context);
        await reopened.getByRole('button', { name: 'Open ' + title, exact: true }).click();
        await expect(reopened).toHaveURL(new RegExp('/editor/' + id + '$'));
        await expect(await editorReady(reopened)).toContainText(marker);
    } finally {
        await context.close();
    }
});

test('two authenticated browser contexts share, sync and downgrade live editor', async ({
    browser,
}) => {
    const owner = await isolated(browser),
        collaborator = await isolated(browser);
    try {
        await signIn(owner, 'browser-owner-fixture');
        await signIn(collaborator, 'browser-editor-fixture');
        const a = await dashboard(owner);
        const b = await dashboard(collaborator);
        const title = 'Browser QA collaboration';
        const { editor: editorA, id } = await createBlank(a, title);
        await a.getByRole('button', { name: /Share/ }).click();
        const panel = a.getByRole('dialog');
        await panel.getByPlaceholder('Email address').fill('browser-editor@example.invalid');
        const shared = a.waitForResponse(
            (r) => r.url().endsWith('/api/v1/share/email') && r.request().method() === 'POST',
        );
        await panel
            .locator('form.share-form')
            .getByRole('button', { name: 'Share', exact: true })
            .click();
        expect((await shared).status()).toBe(200);
        await panel.getByRole('button', { name: 'Done' }).click();
        await b.goto(FRONT + '/home');
        await b.getByRole('button', { name: 'Open ' + title, exact: true }).click();
        await expect(b).toHaveURL(new RegExp('/editor/' + id + '$'));
        const editorB = await editorReady(b);
        await editorA.click();
        await a.keyboard.type('Owner sync ');
        await expect(editorB).toContainText('Owner sync');
        await editorB.click();
        await b.keyboard.press('End');
        await b.keyboard.type('Collaborator sync');
        await expect(editorA).toContainText('Collaborator sync');
        await a.getByRole('button', { name: /Share/ }).click();
        const manage = a
            .getByRole('dialog')
            .locator('.user-row')
            .filter({ hasText: 'browser-editor@example.invalid' });
        await manage.locator('mat-select').click();
        await a.getByRole('option', { name: 'Viewer', exact: true }).click();
        await expect(editorB).toHaveAttribute('contenteditable', 'false');
        await expect(b.locator('mat-chip').filter({ hasText: 'VIEWER' })).toBeVisible();
        await expect(editorA).toContainText('Collaborator sync');
        await expect(editorA).toHaveAttribute('contenteditable', 'true');
    } finally {
        await Promise.all([owner.close(), collaborator.close()]);
    }
});

test('real maintenance boot overlays active editor and blocks fresh bootstrap until automatic recovery', async ({
    browser,
}) => {
    test.setTimeout(100000);
    const owner = await isolated(browser);
    const visitor = await isolated(browser);
    let sdkRequests = 0;
    // Stub the external browser SDK only. No network to Google; clicking the
    // synthetic button still exercises Angular's ordinary login and backend.
    await visitor.route('https://accounts.google.com/gsi/client', async (route) => {
        sdkRequests++;
        await route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `
            window.google = {accounts:{id:{
                initialize(config){window.__fixtureGoogleConfig=config;},
                renderButton(host, options){const b=document.createElement("button");
                    b.style.width = options.width + "px"; b.style.height = "40px";
                    b.textContent="Sign in with Google (fixture)";
                    b.onclick=()=>window.__fixtureGoogleConfig.callback({credential:"browser-editor-fixture"});
                    host.replaceChildren(b);},
                disableAutoSelect(){}
            }}};
        `,
        });
    });
    const switchFence = async (enabled) => {
        const response = await owner.request.post(FRONT + '/__e2e/fence/' + enabled);
        expect(response.status()).toBe(204);
    };
    let fenced = false;
    try {
        await signIn(owner, 'browser-owner-fixture');
        const page = await dashboard(owner);
        const { editor, id } = await createBlank(page, 'Maintenance fixture');
        await editor.pressSequentially('Preserve this draft');
        await expect(editor).toContainText('Preserve this draft');
        await page.evaluate(() => {
            window.__maintenanceFixtureMarker = 'same-page';
        });
        // Verify committed initial state independently before stopping the normal boot.
        await expect
            .poll(() => persistedText(id), { timeout: 20000 })
            .toContain('Preserve this draft');
        fenced = true;
        await switchFence(true);
        const modal = page.getByRole('dialog', { name: 'We’ll be right back.' });
        await expect(modal).toBeVisible({ timeout: 30000 });
        await expect(page).toHaveURL(new RegExp('/editor/' + id + '$'));
        expect(await page.evaluate(() => window.__maintenanceFixtureMarker)).toBe('same-page');
        await expect(page.locator('dialog')).toHaveJSProperty('open', true);
        expect(await page.locator('dialog').evaluate((el) => el.matches(':modal'))).toBe(true);
        await page.keyboard.press('Escape');
        await expect(modal).toBeVisible();
        await expect(page.locator('.app-content')).toHaveAttribute('inert', '');
        // Fresh visitor must only probe liveness while boot is proven fenced.
        const fresh = await visitor.newPage();
        await fresh.setViewportSize({ width: 320, height: 720 });
        await fresh.emulateMedia({ reducedMotion: 'reduce' });
        const authTraffic = [];
        fresh.on('request', (req) => {
            if (req.url().startsWith(API + '/auth/')) authTraffic.push(req.url());
        });
        await fresh.goto(FRONT + '/editor/' + id);
        await expect(fresh.getByRole('dialog', { name: 'We’ll be right back.' })).toBeVisible();
        await expect(fresh).toHaveURL(new RegExp('/editor/' + id + '$'));
        const checked = fresh.waitForResponse((res) => res.url() === API + '/health/live');
        await fresh.getByRole('button', { name: 'Check again' }).click();
        await checked;
        expect(authTraffic).toEqual([]);
        expect(sdkRequests).toBe(0);
        // Restore normal boot. The visitor auto-recovers, then existing editor
        // recovers in the same tab (no reload, no re-created Yjs document).
        await switchFence(false);
        fenced = false;
        await expect(fresh.getByRole('dialog')).toHaveCount(0, { timeout: 20000 });
        await expect(fresh).toHaveURL(/\/login$/);
        await expect(
            fresh.getByRole('button', { name: 'Sign in with Google (fixture)' }),
        ).toBeVisible();
        expect(sdkRequests).toBe(1);
        const signInBounds = await fresh
            .getByRole('button', { name: 'Sign in with Google (fixture)' })
            .boundingBox();
        expect(signInBounds.x).toBeGreaterThanOrEqual(0);
        expect(signInBounds.x + signInBounds.width).toBeLessThanOrEqual(320);
        expect(signInBounds.y + signInBounds.height).toBeLessThanOrEqual(720);
        expect(await fresh.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
        expect(
            await fresh
                .getByRole('main')
                .evaluate(
                    (el) =>
                        el
                            .getAnimations({ subtree: true })
                            .filter(
                                (animation) =>
                                    animation.effect?.getTiming().iterations === Infinity,
                            ).length,
                ),
        ).toBe(0);
        await fresh.getByRole('button', { name: 'Sign in with Google (fixture)' }).click();
        await expect(fresh).toHaveURL(/\/home$/);
        await page.bringToFront();
        await expect(modal).toHaveCount(0, { timeout: 20000 });
        expect(await page.evaluate(() => window.__maintenanceFixtureMarker)).toBe('same-page');
        await expect(page).toHaveURL(new RegExp('/editor/' + id + '$'));
        await editorReady(page);
        await expect(editor).toContainText('Preserve this draft');
    } finally {
        if (fenced) await switchFence(false);
        await visitor.close();
        await owner.close();
    }
});

test('workspace AI append converges once with zero and two open editor tabs and persists', async ({
    browser,
}) => {
    test.setTimeout(100000);
    const owner = await isolated(browser);
    try {
        await signIn(owner, 'browser-owner-fixture');
        const workspace = await dashboard(owner);
        const { editor, id } = await createBlank(workspace, 'Workspace append fixture');
        await editor.pressSequentially('Original text');
        await expect.poll(() => persistedText(id), { timeout: 20000 }).toContain('Original text');
        await workspace.goto(FRONT + '/editor/' + id + '/ai');
        await expect(workspace.locator('.status-connected')).toContainText('Live');
        const append = async (prompt, marker) => {
            await workspace.locator('.prompt-textarea').fill(prompt);
            await workspace.getByRole('button', { name: 'Send message' }).click();
            const reply = workspace.locator('article.model').filter({ hasText: marker });
            await expect(reply).toContainText(marker);
            const button = reply.getByRole('button', { name: 'Append to Document' });
            await expect(button).toBeEnabled();
            await button.click();
            await expect(button).toBeDisabled();
            await expect(reply.getByRole('status')).toContainText('Saving is not confirmed');
        };
        // First, no editor open. Prove the workspace itself applies and persists.
        await append('workspace fixture first', 'Workspace first draft');
        await expect
            .poll(async () => (await persistedText(id)).replace(/\n$/, ''), { timeout: 20000 })
            .toBe('Original text\nWorkspace first draft');
        const first = await owner.newPage();
        const second = await owner.newPage();
        await first.goto(FRONT + '/editor/' + id);
        const a = await editorReady(first);
        await second.goto(FRONT + '/editor/' + id);
        const b = await editorReady(second);
        await expect(a).toContainText('Workspace first draft');
        await expect(b).toContainText('Workspace first draft');
        // One workspace response, two actual editors. No duplicated insert.
        await append('workspace fixture second', 'Workspace second draft');
        for (const replica of [a, b]) {
            await expect(replica).toContainText('Workspace second draft');
            expect((await replica.innerText()).match(/Workspace second draft/g)).toHaveLength(1);
            expect((await replica.innerText()).match(/Workspace first draft/g)).toHaveLength(1);
        }
        await expect
            .poll(async () => (await persistedText(id)).replace(/\n$/, ''), { timeout: 20000 })
            .toBe('Original text\nWorkspace first draft\nWorkspace second draft');
    } finally {
        await owner.close();
    }
});

test('workspace discovery, action menus and inbox reflow with keyboard and mobile themes', async ({
    browser,
}) => {
    const owner = await isolated(browser);
    const guest = await isolated(browser);
    try {
        const ownerToken = await signIn(owner, 'browser-owner-fixture');
        const guestToken = await signIn(guest, 'browser-editor-fixture');
        const headers = (token) => ({ Authorization: 'Bearer ' + token });
        const create = async (title) => {
            const response = await owner.request.post(API + '/docs', {
                headers: headers(ownerToken),
                data: { title },
            });
            expect(response.status()).toBe(201);
            return (await response.json()).data.id;
        };
        const id = await create('Workspace QA Zebra');
        await create('Workspace QA Alpha');
        const request = await guest.request.post(API + '/share/request-access', {
            headers: headers(guestToken),
            data: { docId: id, permission: 'EDITOR' },
        });
        expect(request.ok()).toBe(true);
        const page = await dashboard(owner);
        const search = page.getByRole('searchbox', { name: 'Search documents by title or owner' });
        await search.fill('Workspace QA');
        await expect(page.locator('app-doc-card')).toHaveCount(2);
        await page.getByRole('combobox', { name: 'Sort documents' }).selectOption('title');
        await expect(page.locator('.doc-title')).toHaveText([
            'Workspace QA Alpha',
            'Workspace QA Zebra',
        ]);
        const menu = page.getByRole('button', {
            name: 'Actions for Workspace QA Zebra',
            exact: true,
        });
        await menu.focus();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
        await expect(page).toHaveURL(/\/home$/);
        await page.keyboard.press('Escape');
        await expect(menu).toBeFocused();
        await search.fill('no matching fixture');
        await expect(page.getByRole('heading', { name: 'No matching documents' })).toBeVisible();
        await page.getByRole('button', { name: 'Clear search', exact: true }).first().click();
        await search.fill('Workspace QA Zebra');
        const noOverflow = async () => {
            await expect
                .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
                .toBe(true);
        };
        for (const [width, theme] of [
            [390, 'Light'],
            [320, 'Dark'],
        ]) {
            await page.setViewportSize({ width, height: 844 });
            await page.getByRole('button', { name: /Theme:.*Choose theme/ }).click();
            await page.getByRole('menuitemradio', { name: theme, exact: true }).click();
            await noOverflow();
            await page.getByRole('radio', { name: 'List view' }).click();
            await noOverflow();
            await expect(
                page.getByRole('button', { name: 'Actions for Workspace QA Zebra' }),
            ).toBeVisible();
            await page.getByRole('radio', { name: 'Grid view' }).click();
        }
        const open = page.getByRole('button', { name: 'Open Workspace QA Zebra' });
        await open.focus();
        await page.keyboard.press('Space');
        await expect(page).toHaveURL(new RegExp('/editor/' + id + '$'));
        await page.getByRole('link', { name: /Notifications/ }).click();
        await expect(page).toHaveURL(/\/notifications$/);
        await page.getByRole('radio', { name: /Needs response/ }).click();
        const row = page.locator('.notification-item').filter({ hasText: 'Workspace QA Zebra' });
        await expect(row).toBeVisible();
        await noOverflow();
        await row.getByRole('button', { name: 'Mark as read' }).click();
        await expect(row).toContainText('Read');
        await expect(row.getByRole('button', { name: 'Approve' })).toBeVisible();
        await row.getByRole('button', { name: 'Deny' }).click();
        await expect(row).toHaveCount(0);
        await page.getByRole('radio', { name: /All/ }).click();
        await expect(row.getByText('Denied', { exact: true })).toBeVisible();
        await noOverflow();
    } finally {
        await Promise.all([owner.close(), guest.close()]);
    }
});

test('login adapts to viewport and system theme without clipping or duplicate authentication', async ({
    browser,
}) => {
    const context = await isolated(browser, { hasTouch: true });
    try {
        await context.route('https://accounts.google.com/gsi/client', (route) =>
            route.fulfill({
                contentType: 'application/javascript',
                body: `window.google={accounts:{id:{
                initialize(config){window.__fixtureGoogleConfig=config;window.__fixtureInit=(window.__fixtureInit||0)+1;},
                renderButton(host, options){
                    const b=document.createElement('button');
                    b.textContent='Sign in with Google (fixture)';
                    b.style.cssText='box-sizing:border-box;width:'+options.width+'px;height:40px';
                    b.dataset.theme=options.theme;
                    b.onclick=()=>{window.__fixtureGoogleConfig.callback({credential:'browser-editor-fixture'});window.__fixtureGoogleConfig.callback({credential:'browser-editor-fixture'});};
                    host.replaceChildren(b);
                },
                disableAutoSelect(){}
            }}}`,
            }),
        );
        const page = await context.newPage();
        const loginRequests = [];
        page.on('request', (request) => {
            if (request.url() === API + '/auth/google' && request.method() === 'POST')
                loginRequests.push(request);
        });
        await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
        await page.setViewportSize({ width: 1365, height: 768 });
        await page.goto(FRONT + '/login');
        const button = page.getByRole('button', { name: 'Sign in with Google (fixture)' });
        const host = page.locator('#googleButtonContainer');
        await expect(button).toHaveAttribute('data-theme', 'outline');
        await page.setViewportSize({ width: 320, height: 720 });
        await expect
            .poll(
                async () =>
                    await host.evaluate((container) => {
                        const child = container.querySelector('button');
                        return (
                            !!child && child.getBoundingClientRect().width === container.clientWidth
                        );
                    }),
            )
            .toBe(true);
        await page.emulateMedia({ colorScheme: 'dark' });
        await expect(button).toHaveAttribute('data-theme', 'filled_blue');
        await page.setViewportSize({ width: 667, height: 375 });
        await expect
            .poll(
                async () =>
                    await host.evaluate((container) => {
                        const element = container.querySelector('button');
                        if (!element) return false;
                        const r = element.getBoundingClientRect();
                        return (
                            r.width === container.clientWidth &&
                            r.left >= 0 &&
                            r.right <= innerWidth &&
                            r.top >= 0 &&
                            r.bottom <= innerHeight &&
                            document.documentElement.scrollWidth <= innerWidth
                        );
                    }),
            )
            .toBe(true);
        // The SVG is sized by its grid track, not by empty intrinsic <figure> width.
        // A working sign-in button alone would not catch a vanished landscape demo.
        expect(
            await page.locator('.sculpture').evaluate((el) => el.getBoundingClientRect().width),
        ).toBeGreaterThan(120);
        expect(await page.evaluate(() => window.__fixtureInit)).toBe(1);
        await button.focus();
        await expect(button).toBeFocused();
        await button.tap();
        await expect(page).toHaveURL(/\/home$/);
        expect(loginRequests).toHaveLength(1);
    } finally {
        await context.close();
    }
});

test('desktop chapters follow native wheel and anchor navigation without trapping short windows', async ({
    browser,
}) => {
    const context = await isolated(browser, { reducedMotion: 'no-preference' });
    try {
        const page = await context.newPage();
        for (const size of [
            { width: 1440, height: 900 },
            { width: 1280, height: 720 },
        ]) {
            await page.setViewportSize(size);
            await page.goto(FRONT + '/login');
            await expect(page.getByRole('link', { name: 'Explore the notebook' })).toBeVisible();
            // The fixture blocks external GIS: verify the taller retry state too.
            await expect(page.getByRole('button', { name: 'Retry Google sign-in' })).toBeVisible();
            await page.locator('app-splash-screen').waitFor({ state: 'detached' });
            const rects = await page.locator('.folio, .playground, .workspace').evaluateAll((els) =>
                els.map((e) => ({
                    top: e.getBoundingClientRect().top,
                    height: e.getBoundingClientRect().height,
                })),
            );
            expect(rects).toHaveLength(3);
            for (const [i, rect] of rects.entries()) {
                expect(Math.abs(rect.height - size.height)).toBeLessThanOrEqual(2);
                expect(Math.abs(rect.top - i * size.height)).toBeLessThanOrEqual(2);
            }
            const heading = page.locator('.masthead-shell');
            await expect(heading).toBeInViewport();
            const policy = await page.evaluate(() => ({
                snap: getComputedStyle(document.documentElement).scrollSnapType,
                behavior: getComputedStyle(document.documentElement).scrollBehavior,
            }));
            expect(policy.snap).toBe('none');
            expect(policy.behavior).toBe('smooth');
            // Real small trackpad-like wheel pulses can stop anywhere. The former
            // proximity snap reached the next chapter, then repeatedly pulled both
            // positive and negative deltas back to the same boundary.
            await page.mouse.move(35, size.height / 2);
            for (const delta of [
                Math.round(size.height * 0.75),
                80,
                60,
                -50,
                Math.round(size.height * 0.25),
            ]) {
                const start = await page.evaluate(() => scrollY);
                const samples = page.evaluate(async () => {
                    const initial = performance.now();
                    const values = [];
                    do {
                        await new Promise(requestAnimationFrame);
                        values.push(scrollY);
                    } while (performance.now() - initial < 440);
                    return values;
                });
                await page.mouse.wheel(0, delta);
                const positions = await samples;
                await expect
                    .poll(async () =>
                        Math.abs((await page.evaluate(() => scrollY)) - start - delta),
                    )
                    .toBeLessThanOrEqual(2);
                expect(Math.abs(positions.at(-1) - start - delta)).toBeLessThanOrEqual(2);
                // A normal wheel gesture may animate, but must not reverse itself
                // toward the chapter just because the browser has stopped receiving input.
                expect(
                    positions.every(
                        (value, i) => i < 1 || Math.sign(delta) * (value - positions[i - 1]) >= -1,
                    ),
                ).toBe(true);
            }
            await expect(heading).toBeInViewport();
            await page.keyboard.press('Home');
            await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
            await page.getByRole('link', { name: 'Explore the notebook' }).press('Enter');
            await expect(page).toHaveURL(/#playground$/);
            await expect
                .poll(() =>
                    page
                        .locator('#playground')
                        .evaluate((e) => Math.abs(e.getBoundingClientRect().top)),
                )
                .toBeLessThan(3);
            await page.goBack();
            await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
            await page.getByRole('link', { name: 'Workspace', exact: true }).click();
            await expect(page).toHaveURL(/#workspace$/);
            await expect
                .poll(() =>
                    page
                        .locator('#workspace')
                        .evaluate((e) => Math.abs(e.getBoundingClientRect().top)),
                )
                .toBeLessThan(3);
            await page.getByRole('link', { name: 'Back to top' }).press('Enter');
            await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
        }
        await page.emulateMedia({ reducedMotion: 'reduce' });
        expect(
            await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior),
        ).toBe('auto');
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        for (const size of [
            { width: 667, height: 375 },
            { width: 390, height: 844 },
        ]) {
            await page.setViewportSize(size);
            expect(
                await page.evaluate(
                    () => getComputedStyle(document.documentElement).scrollSnapType,
                ),
            ).toBe('none');
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
                size.width,
            );
            await expect(page.getByRole('link', { name: 'Explore the notebook' })).toBeHidden();
        }
        await page.setViewportSize({ width: 320, height: 720 });
        await page.addStyleTag({ content: 'html { font-size: 125% !important; }' });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    } finally {
        await context.close();
    }
});

test('paper fold moves on request, stops at rest and respects reduced motion', async ({
    browser,
}) => {
    const context = await isolated(browser, { reducedMotion: 'no-preference' });
    try {
        const page = await context.newPage();
        await page.goto(FRONT + '/login');
        const fan = page.getByRole('slider', { name: 'Fan the pages' });
        await expect(fan).toHaveAttribute('aria-valuetext', '92% open');
        await page.locator('app-splash-screen').waitFor({ state: 'detached' });
        // Observe the actual rendered page paths, not just a class or our timing function.
        const observed = () =>
            fan.evaluate((el) => {
                const leaf = el.closest('figure').querySelector('.sculpture [data-sheet="0"]');
                const samples = new Set([leaf.getAttribute('transform')]);
                const watch = new MutationObserver(() =>
                    samples.add(leaf.getAttribute('transform')),
                );
                watch.observe(leaf, { attributes: true, attributeFilter: ['transform'] });
                window.__readFoldFrames = () => {
                    watch.disconnect();
                    return samples.size;
                };
            });
        await observed();
        await page.getByRole('button', { name: 'Close the paper fold' }).press('Enter');
        await expect(fan).toHaveAttribute('aria-valuetext', '20% open');
        expect(await page.evaluate(() => window.__readFoldFrames())).toBeGreaterThan(2);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await observed();
        await page.getByRole('button', { name: 'Open the paper fold' }).press('Space');
        await expect(fan).toHaveAttribute('aria-valuetext', '92% open');
        expect(await page.evaluate(() => window.__readFoldFrames())).toBe(2);
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.getByRole('button', { name: 'Close the paper fold' }).click();
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await expect(fan).toHaveAttribute('aria-valuetext', '20% open');
        await fan.press('End');
        await expect(fan).toHaveAttribute('aria-valuetext', '100% open');
    } finally {
        await context.close();
    }
});

test('login demo edits rich text and merges a separate local teammate replica without persistence', async ({
    browser,
}) => {
    const context = await isolated(browser);
    try {
        const page = await context.newPage();
        await page.setViewportSize({ width: 1365, height: 768 });
        await page.goto(FRONT + '/login');
        const fan = page.getByRole('slider', { name: 'Fan the pages' });
        await fan.focus();
        await fan.press('Home');
        await expect(fan).toHaveAttribute('aria-valuetext', '0% open');
        await fan.press('ArrowRight');
        await expect(fan).toHaveAttribute('aria-valuetext', '1% open');
        await fan.press('End');
        await expect(fan).toHaveAttribute('aria-valuetext', '100% open');
        const preview = page.getByRole('complementary', { name: 'Interactive editor preview' });
        await expect(preview.getByRole('button', { name: 'Try editing' })).toBeVisible();
        await expect(preview.getByRole('textbox', { name: 'Sample document' })).toHaveCount(0);
        const traffic = [];
        page.on('request', (request) => {
            if (request.url().startsWith(API) || !allowed.has(new URL(request.url()).origin))
                traffic.push(request.url());
        });
        page.on('websocket', (socket) => traffic.push(socket.url()));
        const titleInput = page.getByRole('textbox', { name: 'Name your draft' });
        await titleInput.fill('Planning the next release');
        await expect(page.locator('.sculpture .working-name')).toContainText('Planning');
        await expect(
            preview.getByRole('heading', { name: 'Planning the next release' }),
        ).toBeVisible();
        await expect(preview.getByRole('textbox', { name: 'Sample document' })).toHaveCount(0);
        await preview.getByRole('button', { name: 'Try editing' }).click();
        const editor = preview.getByRole('textbox', { name: 'Sample document' });
        await expect(editor).toBeVisible();
        await expect(editor).toContainText('A walk without a map');
        await editor.click();
        await editor.press('Control+a');
        await page.keyboard.insertText('Fixture draft');
        await expect(editor).toContainText('Fixture draft');
        await editor.press('Home');
        await editor.press('Shift+End');
        await preview.getByRole('button', { name: 'Bold', exact: true }).click();
        await expect(editor.locator('strong')).toContainText('Fixture draft');
        await preview.getByRole('button', { name: 'Italic', exact: true }).click();
        await expect(editor.locator('em')).toContainText('Fixture draft');
        await preview.getByRole('button', { name: 'Try teammate edit' }).click();
        await expect(editor).toContainText('Meet at the old bookshop at nine');
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const mark = CSS.highlights.get('collabdocs-local-peer-edit');
                    return mark ? Array.from(mark)[0]?.toString() : '';
                }),
            )
            .toBe('Meet at the old bookshop at nine.');
        await expect(editor).toContainText('Fixture draft');
        await expect(preview.getByRole('button', { name: 'Edit merged' })).toBeDisabled();
        await editor.focus();
        await editor.press('End');
        await editor.evaluate((el) => {
            const clipboard = new DataTransfer();
            clipboard.setData('text/plain', ' Local paste');
            clipboard.setData('text/html', '<img src="https://external.invalid/image.png">');
            el.dispatchEvent(
                new ClipboardEvent('paste', {
                    clipboardData: clipboard,
                    bubbles: true,
                    cancelable: true,
                }),
            );
        });
        await expect(editor).toContainText('Local paste');
        await expect(editor.locator('img')).toHaveCount(0);
        await editor.press('Tab');
        await expect(editor).not.toBeFocused();
        await preview.getByRole('button', { name: 'Reset' }).click();
        await expect(editor).toContainText('A walk without a map');
        await expect(editor).not.toContainText('Fixture draft');
        await expect(editor).not.toContainText('Meet at the old bookshop at nine');
        await expect(preview.getByRole('button', { name: 'Try teammate edit' })).toBeEnabled();
        expect(traffic).toEqual([]);
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(preview).toBeVisible();
        const mobileTextbox = preview.getByRole('textbox', { name: 'Sample document' });
        await mobileTextbox.scrollIntoViewIfNeeded();
        await expect(mobileTextbox).toBeInViewport();
        await mobileTextbox.fill('A mobile draft');
        await expect(mobileTextbox).toContainText('A mobile draft');
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
        await page.reload();
        await expect(titleInput).toHaveValue('Working draft');
        await page.getByRole('link', { name: 'Try the editor' }).click();
        await expect(page).toHaveURL(/\/login#playground$/);
        await expect(preview.getByRole('textbox', { name: 'Sample document' })).not.toContainText(
            'A mobile draft',
        );
        await page.reload();
        await page.setViewportSize({ width: 1365, height: 768 });
        await expect(preview.getByRole('button', { name: 'Try editing' })).toBeVisible();
        await expect(preview.getByRole('textbox', { name: 'Sample document' })).toHaveCount(0);
    } finally {
        await context.close();
    }
});

test('guest studio preserves neutral surfaces and readable controls in both themes', async ({
    browser,
}) => {
    const context = await isolated(browser);
    try {
        const page = await context.newPage();
        const { inspectStudioPalette } = require('./studio-palette.cjs');
        await page.goto(FRONT + '/login');
        for (const mode of ['light', 'dark']) {
            await page.emulateMedia({ colorScheme: mode, reducedMotion: 'reduce' });
            await expect(page.locator('.landing')).toHaveClass(
                mode === 'dark' ? /night/ : /^landing$/,
            );
            const { textPairs, surfaces, presence } = await page.evaluate(inspectStudioPalette);
            for (const { ink, ratio } of textPairs)
                expect(ratio, mode + ' ' + ink).toBeGreaterThanOrEqual(4.5);
            for (const color of surfaces)
                expect(
                    Math.max(...color) - Math.min(...color),
                    mode + ' graphite surface must remain achromatic',
                ).toBeLessThanOrEqual(2);
            for (const ratio of presence)
                expect(ratio, mode + ' presence marker').toBeGreaterThanOrEqual(3);
        }
        const access = page
            .locator('details')
            .filter({ has: page.locator('summary', { hasText: 'Choose who edits' }) });
        await access.locator('summary').focus();
        await access.locator('summary').press('Enter');
        await expect(access.locator('p')).toBeVisible();
        await access.locator('summary').press('Space');
        await expect(access.locator('p')).toBeHidden();
    } finally {
        await context.close();
    }
});

test('the cinematic manuscript lazily merges two real local edits into the notebook without replacing personal text', async ({
    browser,
}) => {
    const context = await isolated(browser);
    try {
        const page = await context.newPage();
        await page.goto(FRONT + '/login');
        await page.locator('app-splash-screen').waitFor({ state: 'detached' });
        await expect(page.getByRole('textbox', { name: 'Sample document' })).toHaveCount(0);
        const proposed = page.getByRole('textbox', { name: 'Your proposed word' });
        await proposed.fill('quiet');
        const before = new Set(
            await page.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name)),
        );
        const leaked = [];
        page.on('request', (req) => {
            if (!allowed.has(new URL(req.url()).origin) || req.url().startsWith(API))
                leaked.push(req.url());
        });
        page.on('websocket', (ws) => leaked.push(ws.url()));
        await page.getByRole('button', { name: 'Merge two edits' }).click();
        await expect(page.getByRole('button', { name: 'Two edits merged' })).toBeDisabled();
        const editor = page.getByRole('textbox', { name: 'Sample document' });
        await expect(editor).toContainText('Meet at the quiet station at dawn.');
        await expect(page.locator('.proof-line')).toContainText('quiet');
        const scripts = await page.evaluate(() =>
            performance
                .getEntriesByType('resource')
                .map((r) => r.name)
                .filter((s) => new URL(s).pathname.endsWith('.js')),
        );
        expect(scripts.some((s) => !before.has(s))).toBe(true);
        expect(leaked).toEqual([]);
        await page.getByRole('button', { name: 'Reset', exact: true }).click();
        await expect(editor).not.toContainText('Meet at the quiet station at dawn.');
        await editor.fill('Keep this personal line.');
        await page.getByRole('button', { name: 'Merge two edits' }).click();
        await expect(page.getByText('Reset the notebook to restore this sample.')).toBeVisible();
        await expect(editor).toHaveText('Keep this personal line.');
    } finally {
        await context.close();
    }
});

test('guest appearance menu supports keyboard dismissal, exclusive choice and system preference', async ({
    browser,
}) => {
    const context = await isolated(browser, {
        colorScheme: 'light',
        reducedMotion: 'reduce',
        hasTouch: true,
    });
    try {
        const page = await context.newPage();
        await page.goto(FRONT + '/login');
        await page.locator('app-splash-screen').waitFor({ state: 'detached' });
        const trigger = page.getByRole('button', { name: /Appearance: / });
        const menu = page.getByRole('menu', { name: 'Appearance' });
        const landing = page.locator('.landing');
        await expect(trigger).toHaveAttribute('aria-label', 'Appearance: system');
        await trigger.click();
        await expect(menu.getByRole('menuitemradio', { name: 'System' })).toHaveAttribute(
            'aria-checked',
            'true',
        );
        await expect(menu.getByRole('menuitemradio')).toHaveCount(3);
        await expect(menu.getByRole('menuitemradio', { name: 'System' })).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();
        await expect(trigger).toBeFocused();
        await trigger.press('Enter');
        await expect(menu.getByRole('menuitemradio', { name: 'System' })).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(menu.getByRole('menuitemradio', { name: 'Light' })).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(menu.getByRole('menuitemradio', { name: 'Dark' })).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(landing).toHaveClass(/night/);
        await expect(trigger).toHaveAttribute('aria-label', 'Appearance: dark');
        await expect(trigger).toBeFocused();
        await page.emulateMedia({ colorScheme: 'light' });
        await expect(landing).toHaveClass(/night/);
        await trigger.click();
        await expect(menu.getByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute(
            'aria-checked',
            'true',
        );
        await page.mouse.click(5, 150);
        await expect(menu).toBeHidden();
        // Persisted preference is retained, and system follows a live media change.
        await page.reload();
        await expect(trigger).toHaveAttribute('aria-label', 'Appearance: dark');
        await trigger.click();
        await menu.getByRole('menuitemradio', { name: 'System' }).click();
        await expect(landing).not.toHaveClass(/night/);
        await page.emulateMedia({ colorScheme: 'dark' });
        await expect(landing).toHaveClass(/night/);
        await page.setViewportSize({ width: 320, height: 720 });
        await trigger.tap();
        await expect(menu).toBeInViewport();
        await expect(menu.getByRole('menuitemradio', { name: 'System' })).toBeFocused();
        await expect(menu.getByRole('menuitemradio', { name: 'System' })).toHaveAttribute(
            'aria-checked',
            'true',
        );
        await page.keyboard.press('Escape');
        await expect(trigger).toBeFocused();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    } finally {
        await context.close();
    }
});

test('guest writing retains selection and visible keyboard focus without rectangular pointer outlines', async ({
    browser,
}) => {
    const context = await isolated(browser, { reducedMotion: 'reduce' });
    try {
        const page = await context.newPage();
        await page.goto(FRONT + '/login');
        const fold = page.getByRole('button', { name: 'Close the paper fold' });
        await fold.click();
        await expect(page.getByRole('button', { name: 'Open the paper fold' })).toBeVisible();
        expect(
            await page
                .locator('.sculpture')
                .evaluate((svg) => svg.contains(document.activeElement)),
        ).toBe(false);
        const fan = page.getByRole('slider', { name: 'Fan the pages' });
        await fan.focus();
        await page.keyboard.press('Shift+Tab');
        const openFold = page.getByRole('button', { name: 'Open the paper fold' });
        await expect(openFold).toBeFocused();
        expect(
            await openFold.evaluate(
                (e) => e.matches(':focus-visible') && getComputedStyle(e).outlineStyle !== 'none',
            ),
        ).toBe(true);
        await page.keyboard.press('Enter');
        await expect(fan).toHaveAttribute('aria-valuetext', '92% open');
        const word = page.getByRole('textbox', { name: 'Your proposed word' });
        await word.fill('quiet');
        await page.getByRole('button', { name: 'Merge two edits' }).click();
        await expect(page.getByRole('button', { name: 'Two edits merged' })).toBeDisabled();
        const paper = page.locator('.front-copy h3');
        await paper.click();
        expect(
            await page
                .locator('.sculpture')
                .evaluate((svg) => svg.contains(document.activeElement)),
        ).toBe(false);
        await page.getByRole('link', { name: 'Playground', exact: true }).click();
        const writing = page.getByRole('textbox', { name: 'Sample document' });
        await expect(writing).toContainText('Meet at the quiet station at dawn.');
        await writing.click();
        await expect(writing).toBeFocused();
        const style = await writing.evaluate((e) => ({
            box: getComputedStyle(e).outlineStyle,
            ancestor: getComputedStyle(e.closest('.demo-editor')).outlineStyle,
            gutter: getComputedStyle(e.closest('.demo-paper'), '::before').backgroundColor,
            canSelect: getComputedStyle(e).userSelect !== 'none',
        }));
        expect(style).toMatchObject({ box: 'none', ancestor: 'none', canSelect: true });
        expect(style.gutter).not.toBe('rgba(0, 0, 0, 0)');
        await writing.press('Control+Home');
        await writing.press('Shift+ArrowRight');
        await writing.press('Shift+ArrowRight');
        expect(await page.evaluate(() => getSelection().toString())).toHaveLength(2);
        await writing.press('Control+c');
        // Real text selection remains active after copy; nested wheel is not trapped.
        expect(await page.evaluate(() => getSelection().toString())).toHaveLength(2);
        await writing.press('ArrowRight');
        expect(
            await page
                .locator('.demo-editor')
                .evaluate((e) => getComputedStyle(e).overscrollBehaviorY),
        ).toBe('auto');
        const guide = page.getByRole('link', { name: 'Workspace', exact: true });
        await expect(guide).toBeInViewport();
        await guide.click();
        const first = page.locator('.contents details').nth(0);
        const second = page.locator('.contents details').nth(1);
        const summary = second.locator('summary');
        await summary.press('Enter');
        await expect(second).toHaveAttribute('open', '');
        await expect(first).not.toHaveAttribute('open', '');
        await expect(summary).toBeFocused();
        const reduced = await second.evaluate(
            (e) => getComputedStyle(e, '::details-content').transitionDuration,
        );
        expect(reduced).toBe('0s');
        await summary.press('Space');
        await expect(second.locator('p')).toBeHidden();
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await summary.click();
        const motion = await second.evaluate(
            (e) => getComputedStyle(e, '::details-content').transitionDuration,
        );
        expect(motion.split(', ').some((x) => parseFloat(x) > 0)).toBe(true);
        await expect(second.locator('p')).toBeVisible();
    } finally {
        await context.close();
    }
});

test('guest anchor and lazy notebook keep stable layout with native scroll momentum', async ({
    browser,
}) => {
    const context = await isolated(browser, { reducedMotion: 'no-preference' });
    try {
        const page = await context.newPage();
        for (const size of [
            { width: 1440, height: 900 },
            { width: 1280, height: 720 },
            { width: 390, height: 844 },
            { width: 667, height: 375 },
        ]) {
            await page.setViewportSize(size);
            await page.goto(FRONT + '/login');
            await page.locator('app-splash-screen').waitFor({ state: 'detached' });
            await expect(page.getByRole('button', { name: 'Retry Google sign-in' })).toBeVisible();
            const sample = page.getByRole('region', { name: 'Sample document preview' });
            await expect(sample).toBeVisible();
            const trace = page.evaluate(async () => {
                const initial = performance.now();
                const positions = [];
                do {
                    await new Promise(requestAnimationFrame);
                    const frame = document.querySelector('.demo-frame').getBoundingClientRect();
                    positions.push({
                        scrollY,
                        frameTop: frame.top + scrollY,
                        frameHeight: frame.height,
                        workspaceTop:
                            document.querySelector('#workspace').getBoundingClientRect().top +
                            scrollY,
                    });
                } while (performance.now() - initial < 950);
                return positions;
            });
            await page.getByRole('link', { name: 'Try the editor' }).click();
            const editor = page.getByRole('textbox', { name: 'Sample document' });
            await expect(editor).toBeVisible();
            const positions = await trace;
            const axis = ['frameTop', 'frameHeight', 'workspaceTop'];
            for (const key of axis) {
                const values = positions.map((p) => p[key]);
                expect(
                    Math.max(...values) - Math.min(...values),
                    key + ' ' + JSON.stringify(size),
                ).toBeLessThanOrEqual(2);
            }
            // Anchor uses native smooth scrolling: positions between the origin and
            // destination actually render, with no synthetic wheel handler.
            expect(new Set(positions.map((p) => Math.round(p.scrollY))).size).toBeGreaterThan(3);
            const desiredTop =
                size.width >= 960 && size.height >= 620
                    ? 0
                    : await page
                          .locator('.masthead-shell')
                          .evaluate((e) => e.getBoundingClientRect().height);
            await expect
                .poll(() =>
                    page.locator('#playground').evaluate((e) => e.getBoundingClientRect().top),
                )
                .toBeCloseTo(desiredTop, 0);
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
                size.width,
            );
            if (size.width === 1440) {
                const scrollport = page.locator('.demo-editor');
                await editor.fill(
                    Array.from({ length: 80 }, (_, i) => 'Local sample text ' + i).join('\n'),
                );
                await expect
                    .poll(() => scrollport.evaluate((e) => e.scrollHeight > e.clientHeight))
                    .toBe(true);
                const height = await page
                    .locator('.demo-frame')
                    .evaluate((e) => e.getBoundingClientRect().height);
                expect(Math.abs(height - positions.at(-1).frameHeight)).toBeLessThanOrEqual(2);
                await scrollport.evaluate((e) => (e.scrollTop = e.scrollHeight));
                const r = await scrollport.boundingBox();
                await page.mouse.move(r.x + 20, r.y + 20);
                const before = await page.evaluate(() => scrollY);
                await page.mouse.wheel(0, 200);
                // Scroll chains to the surrounding page at the writing area's edge.
                await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(before + 100);
            }
        }
    } finally {
        await context.close();
    }
});
