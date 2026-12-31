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
        // The local writing surface is not a transport acknowledgement. An
        // intentional hard navigation follows actual acceptance, and the real
        // database checkpoint still has to retain the entire marker.
        await expect(page.locator('.status-connected')).toContainText('Live');
        await expect(page.locator('.pending-notice')).toHaveCount(0);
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

test('editor Back waits for pending local changes before reopening the complete draft', async ({
    browser,
}) => {
    const context = await isolated(browser);
    let holdResponses = false;
    let connectedWebSocketObserved = false;
    const heldResponses = [];
    try {
        await signIn(context, 'browser-owner-fixture');
        const page = await context.newPage();
        // The isolated local service and its real update handlers are unchanged.
        // Temporarily retain ordinary inbound messages, then forward them unchanged
        // in original order. This makes the pending state deterministic.
        await page.routeWebSocket(
            (url) => url.host === '127.0.0.1:3000' && url.pathname === '/socket.io/',
            (ws) => {
                const server = ws.connectToServer();
                const isDirectWebSocket = !new URL(ws.url()).searchParams.has('sid');
                if (isDirectWebSocket) connectedWebSocketObserved = true;
                ws.onMessage((message) => {
                    server.send(message);
                    if (message === '5') connectedWebSocketObserved = true;
                });
                server.onMessage((message) => {
                    if (holdResponses) heldResponses.push({ ws, message });
                    else ws.send(message);
                });
            },
        );

        // Install the route before dashboard startup so an existing shared
        // transport cannot escape the local synthetic delay.
        await page.goto(FRONT + '/home');
        await expect(page).toHaveURL(/\/home$/);
        await expect(page.getByRole('button', { name: /New document/ })).toBeVisible();
        const title = 'Browser pending navigation fixture';
        const { editor, id } = await createBlank(page, title);
        await expect.poll(() => connectedWebSocketObserved).toBe(true);
        holdResponses = true;
        const marker = 'Complete pending navigation marker';
        await editor.click();
        await page.keyboard.type(marker);
        await expect(editor).toContainText(marker);
        await expect(page.locator('.pending-notice')).toBeVisible();
        await expect.poll(() => heldResponses.length).toBeGreaterThan(0);

        const editorUrl = page.url();
        const back = page.getByRole('button', { name: 'Back to documents', exact: true });
        await back.click();
        await expect(page).toHaveURL(editorUrl);
        await expect(back).toBeDisabled();
        await expect(editor).toContainText(marker);

        holdResponses = false;
        for (const { ws, message } of heldResponses.splice(0)) ws.send(message);
        await expect(page).toHaveURL(/\/home$/);
        await expect.poll(() => persistedText(id), { timeout: 20000 }).toContain(marker);
        await page.getByRole('button', { name: 'Open ' + title, exact: true }).click();
        await expect(page).toHaveURL(new RegExp('/editor/' + id + '$'));
        await expect(await editorReady(page)).toContainText(marker);
    } finally {
        holdResponses = false;
        for (const { ws, message } of heldResponses.splice(0)) {
            try {
                ws.send(message);
            } catch {
                // The synthetic socket may have closed during a failed assertion.
            }
        }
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
        await page.getByRole('button', { name: 'Document actions', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Print preview', exact: true }).click();
        const printPreview = page.getByRole('dialog', { name: 'Print preview' });
        await expect(printPreview.locator('.ql-editor')).toContainText('Preserve this draft');
        fenced = true;
        await switchFence(true);
        await expect(printPreview).toHaveCount(0);
        await expect(page.locator('.collabdocs-preview-paper')).toHaveCount(0);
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

test('workspace foundation keeps readable controls, approved cards and editor isolation', async ({
    browser,
}) => {
    const context = await isolated(browser, {
        colorScheme: 'light',
        reducedMotion: 'reduce',
        viewport: { width: 1365, height: 768 },
    });
    try {
        const token = await signIn(context, 'browser-owner-fixture');
        const response = await context.request.post(API + '/docs', {
            headers: { Authorization: 'Bearer ' + token },
            data: { title: 'Workspace visual foundation fixture' },
        });
        expect(response.ok()).toBe(true);
        const id = (await response.json()).data.id;
        const page = await dashboard(context);
        await page.getByRole('searchbox').fill('Workspace visual foundation fixture');
        const card = page.locator('app-doc-card');
        await expect(card).toHaveCount(1);
        const open = page.getByRole('button', { name: 'Open Workspace visual foundation fixture' });
        const action = page.getByRole('button', {
            name: 'Actions for Workspace visual foundation fixture',
        });
        await expect(card.locator('.card-strip')).toHaveText(
            /Workspace visual foundation fixture\s*Edited/,
        );
        await expect(card.locator('.card-strip')).not.toContainText(
            /Owner|Viewer|Shared by|Owned by/,
        );
        expect((await card.boundingBox()).width).toBe(256);
        expect((await page.locator('app-navbar').boundingBox()).height).toBe(52);
        const brand = page.getByRole('link', { name: 'CollabDocs home', exact: true });
        await expect(brand.locator('app-brand-mark svg path')).toBeVisible();
        const brandType = () =>
            brand.evaluate((el) => {
                const css = getComputedStyle(el);
                return [css.fontFamily, css.fontSize, css.fontStyle, css.fontWeight];
            });
        const dashboardBrandType = await brandType();
        const headerControls = await page.evaluate(() =>
            [...document.querySelectorAll('app-navbar .toolbar-actions > :is(button,a)')].map(
                (el) => {
                    const r = el.getBoundingClientRect();
                    const content = [
                        ...el.querySelectorAll(
                            ':scope > :is(svg,.trigger-avatar,.notification-label)',
                        ),
                    ]
                        .filter((child) => getComputedStyle(child).display !== 'none')
                        .map((child) => {
                            const c = child.getBoundingClientRect();
                            return (
                                c.width > 0 &&
                                c.height > 0 &&
                                c.left >= r.left - 1 &&
                                c.right <= r.right + 1 &&
                                c.top >= r.top - 1 &&
                                c.bottom <= r.bottom + 1
                            );
                        });
                    return { width: r.width, height: r.height, content };
                },
            ),
        );
        for (const control of headerControls) {
            expect(control.width).toBeGreaterThanOrEqual(44);
            expect(control.height).toBeGreaterThanOrEqual(44);
            expect(control.content.every(Boolean)).toBe(true);
        }

        // Local SVG controls render with the external font/CDN blocked by isolated().
        await expect(action.locator('svg circle').first()).toBeVisible();
        const paintedFace = await action.locator('.action-face').boundingBox();
        const interactionTarget = await action.boundingBox();
        expect(interactionTarget.width).toBeGreaterThanOrEqual(44);
        expect(interactionTarget.height).toBeGreaterThanOrEqual(44);
        expect(paintedFace.width).toBeLessThan(interactionTarget.width);
        expect(paintedFace.height).toBeLessThan(interactionTarget.height);
        const palette = async () =>
            page.evaluate(() => {
                const pixel = document.createElement('canvas');
                pixel.width = pixel.height = 1;
                const ctx = pixel.getContext('2d', { willReadFrequently: true });
                const luminance = (selector, property) => {
                    ctx.clearRect(0, 0, 1, 1);
                    ctx.fillStyle = getComputedStyle(document.querySelector(selector))[property];
                    ctx.fillRect(0, 0, 1, 1);
                    const [r, g, b, alpha] = ctx.getImageData(0, 0, 1, 1).data;
                    if (alpha !== 255) throw new Error('Non-opaque comparison at ' + selector);
                    return [r, g, b]
                        .map((v) => v / 255)
                        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
                        .reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
                };
                const pairs = [
                    ['.brand', '.app-toolbar'],
                    ['.page-title', 'app-shell'],
                    ['.new-doc-btn', '.new-doc-btn'],
                    ['.doc-title', '.doc-card-grid'],
                    ['.doc-meta', '.doc-card-grid'],
                    ['.search-field input', '.search-field'],
                    ['.doc-watermark', '.doc-watermark'],
                ];
                return pairs.map(([ink, paper]) => {
                    const a = luminance(ink, 'color');
                    const b = luminance(paper, 'backgroundColor');
                    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
                });
            });
        const appearance = page.getByRole('button', { name: 'Account menu' });
        await expect(page.getByRole('button', { name: /Theme:.*Choose theme/ })).toHaveCount(0);
        await appearance.hover();
        expect(
            await appearance.evaluate((el) => {
                const ripple = el.querySelector('.mat-mdc-button-persistent-ripple');
                return ripple ? Number(getComputedStyle(ripple, '::before').opacity) : 0;
            }),
        ).toBe(0);
        await appearance.focus();
        await page.keyboard.press('Tab');
        await page.keyboard.press('Shift+Tab');
        await expect(appearance).toBeFocused();
        expect(await appearance.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid');
        await appearance.press('Enter');
        await expect(page.getByRole('menuitem', { name: 'Manage profile' })).toBeVisible();
        await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeVisible();
        const appearanceRow = page.getByRole('menuitem', { name: 'Appearance', exact: true });
        await expect(appearanceRow).toBeVisible();
        await expect(page.getByRole('menuitemradio')).toHaveCount(0);
        await expect(page.getByRole('menuitem', { name: 'Manage profile' })).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(appearanceRow).toBeFocused();
        await page.keyboard.press('ArrowRight');
        const flyout = page.getByRole('menu', { name: 'Appearance', exact: true });
        await expect(flyout).toBeVisible();
        await expect(flyout.getByRole('menuitemradio')).toHaveCount(3);
        await expect(
            flyout.getByRole('menuitemradio', { name: 'Light', exact: true }),
        ).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(flyout).toBeHidden();
        await expect(appearanceRow).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(appearance).toBeFocused();
        await appearance.click();
        await appearanceRow.hover();
        await expect(flyout).toBeVisible();
        const rowBounds = await appearanceRow.boundingBox();
        const flyoutBounds = await flyout.boundingBox();
        expect(flyoutBounds.x + flyoutBounds.width).toBeLessThanOrEqual(rowBounds.x + 10);
        await flyout.getByRole('menuitemradio', { name: 'Light', exact: true }).hover();
        await expect(flyout).toBeVisible();
        await page.keyboard.press('Escape');
        // Pointer-opened submenus can return focus to the parent row.
        await expect(flyout).toBeHidden();
        if (await appearanceRow.isVisible()) await page.keyboard.press('Escape');
        await expect(appearance).toBeFocused();
        const primaryAction = page.getByRole('button', { name: 'New document', exact: true });
        const background = () =>
            primaryAction.evaluate((el) => getComputedStyle(el).backgroundColor);
        expect(
            await primaryAction.evaluate((el) => {
                const box = el.getBoundingClientRect();
                const label = el.querySelector('.new-doc-content').getBoundingClientRect();
                return Math.abs(box.top + box.height / 2 - label.top - label.height / 2);
            }),
        ).toBeLessThan(2);
        expect(
            await page.locator('.sort-control').evaluate((el) => {
                const select = el.querySelector('select');
                const arrow = el.querySelector('svg');
                const a = arrow.getBoundingClientRect(),
                    b = select.getBoundingClientRect();
                return (
                    getComputedStyle(select).appearance === 'none' &&
                    Math.abs(a.top + a.height / 2 - b.top - b.height / 2) < 2 &&
                    b.right - a.right >= 8 &&
                    b.right - a.right <= 12
                );
            }),
        ).toBe(true);
        for (const theme of ['Light', 'Dark']) {
            await appearance.click();
            await appearanceRow.hover();
            await page.getByRole('menuitemradio', { name: theme, exact: true }).click();
            await expect(page.locator('html')).toHaveAttribute('data-theme', theme.toLowerCase());
            for (const ratio of await palette()) expect(ratio).toBeGreaterThanOrEqual(4.5);
            // Real pointer states: one primary action, unchanged layout and
            // readable colors on hover and press in each actual appearance.
            await page.mouse.move(0, 0);
            const normal = await background();
            const bounds = await primaryAction.boundingBox();
            await primaryAction.hover();
            await expect.poll(background).not.toBe(normal);
            const hover = await background();
            expect(await primaryAction.boundingBox()).toEqual(bounds);
            for (const ratio of await palette()) expect(ratio).toBeGreaterThanOrEqual(4.5);
            await page.mouse.down();
            await expect.poll(background).not.toBe(hover);
            expect(await primaryAction.boundingBox()).toEqual(bounds);
            for (const ratio of await palette()) expect(ratio).toBeGreaterThanOrEqual(4.5);
            await page.mouse.move(0, 0);
            await page.mouse.up();
        }
        await appearance.click();
        await appearanceRow.hover();
        await page.getByRole('menuitemradio', { name: 'System / Automatic', exact: true }).click();
        await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.+/);
        const light = await palette();
        await page.emulateMedia({ colorScheme: 'dark' });
        await expect.poll(palette).not.toEqual(light);
        for (const ratio of await palette()) expect(ratio).toBeGreaterThanOrEqual(4.5);
        const inkSurfaces = await page.evaluate(() => {
            const pixel = document.createElement('canvas');
            pixel.width = pixel.height = 1;
            const ctx = pixel.getContext('2d', { willReadFrequently: true });
            return [
                'app-shell',
                '.app-toolbar',
                '.doc-card-grid',
                '.card-preview',
                '.doc-watermark',
            ].map((selector) => {
                ctx.clearRect(0, 0, 1, 1);
                ctx.fillStyle = getComputedStyle(document.querySelector(selector)).backgroundColor;
                ctx.fillRect(0, 0, 1, 1);
                const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
                return { selector, color: [r, g, b], alpha: a };
            });
        });
        for (const { selector, color, alpha } of inkSurfaces) {
            expect(alpha, selector + ' opaque ink').toBe(255);
            expect(
                Math.max(...color) - Math.min(...color),
                selector + ' neutral ink',
            ).toBeLessThanOrEqual(2);
            expect(Math.max(...color), selector + ' low luminance').toBeLessThanOrEqual(64);
        }
        await appearance.focus();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('menuitem', { name: 'Manage profile' })).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(appearanceRow).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(
            page.getByRole('menuitemradio', { name: 'System / Automatic', exact: true }),
        ).toHaveAttribute('aria-checked', 'true');
        await expect(
            flyout.getByRole('menuitemradio', { name: 'Light', exact: true }),
        ).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(flyout).toBeHidden();
        await expect(appearanceRow).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(appearance).toBeFocused();
        // A fast Escape can arrive before Material's deferred initial menu
        // focus. Exercise that real keyboard race on each dashboard trigger,
        // without retries or relaxed assertions.
        const expectRapidDismissals = async (trigger, cycles) => {
            for (let cycle = 0; cycle < cycles; cycle++) {
                await trigger.focus();
                await page.keyboard.press('Enter');
                await page.keyboard.press('Escape');
                await expect(trigger).toHaveAttribute('aria-expanded', 'false');
                await expect(trigger).toBeFocused();
            }
        };
        await expectRapidDismissals(appearance, 8);
        const account = page.getByRole('button', { name: 'Account menu' });
        await expectRapidDismissals(account, 4);
        const create = page.getByRole('button', { name: 'New document', exact: true });
        await create.focus();
        await page.keyboard.press('Enter');
        await expect(
            page.getByRole('menuitem', { name: 'Blank document', exact: true }),
        ).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(create).toBeFocused();
        await expectRapidDismissals(create, 4);
        const grid = page.getByRole('radio', { name: 'Grid view' });
        const list = page.getByRole('radio', { name: 'List view' });
        await grid.focus();
        await page.keyboard.press('ArrowRight');
        await expect(list).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator('.doc-list')).toBeVisible();
        await expectRapidDismissals(action, 4);
        await list.focus();
        await page.keyboard.press('ArrowLeft');
        await expect(grid).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator('.doc-grid')).toBeVisible();
        // Force the pre-render dismissal boundary once, then use the actual
        // ArrowLeft gesture. A dismissed Material panel must not reclaim focus
        // from the radio, even when all three intent changes occur in one tick.
        await grid.focus();
        await page.keyboard.press('ArrowRight');
        await expect(list).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator('.doc-list')).toBeVisible();
        await action.evaluate((button) => {
            const next = document.querySelector('button[aria-label="List view"]');
            button.focus();
            button.click();
            button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            next.focus();
        });
        await page.evaluate(
            () =>
                new Promise((resolve) => {
                    requestAnimationFrame(() => requestAnimationFrame(resolve));
                }),
        );
        await expect(action).toHaveAttribute('aria-expanded', 'false');
        await expect(list).toBeFocused();
        await page.keyboard.press('ArrowLeft');
        await expect(grid).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator('.doc-grid')).toBeVisible();
        await page.keyboard.press('Tab');
        await open.focus();
        await expect(open).toBeFocused();
        const ring = await open.evaluate((el) => {
            const css = getComputedStyle(el);
            return [css.outlineStyle, css.outlineWidth];
        });
        expect(ring).toEqual(['solid', '2px']);
        await page.keyboard.press('Tab');
        await expect(action).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('menuitem', { name: 'Share', exact: true })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(action).toBeFocused();
        await expectRapidDismissals(action, 4);
        for (const width of [1024, 390, 320]) {
            await page.setViewportSize({ width, height: 768 });
            await expect
                .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
                .toBe(width);
            await expect(appearance).toBeVisible();
            expect((await action.boundingBox()).width).toBeGreaterThanOrEqual(44);
            for (const name of ['Grid view', 'List view']) {
                const bounds = await page.getByRole('radio', { name }).boundingBox();
                expect(bounds.width).toBeGreaterThanOrEqual(44);
                expect(bounds.height).toBeGreaterThanOrEqual(44);
            }
        }
        await page.setViewportSize({ width: 1365, height: 768 });
        await open.click();
        await expect(page).toHaveURL(new RegExp('/editor/' + id + '$'));
        await editorReady(page);
        await expect(brand.locator('app-brand-mark svg path')).toBeVisible();
        await expect(brand).toHaveAttribute('href', '/home');
        expect(await brandType()).toEqual(dashboardBrandType);
        expect((await brand.boundingBox()).height).toBeGreaterThanOrEqual(44);
        expect((await page.locator('app-navbar').boundingBox()).height).toBe(52);
        // The shared design tokens must not recolor the protected editor canvas.
        const editorSurface = await page.locator('.shell-content').evaluate((el) => {
            const styles = getComputedStyle(el);
            const root = getComputedStyle(document.documentElement);
            const probe = document.createElement('div');
            probe.style.backgroundColor = root.getPropertyValue('--mat-sys-surface').trim();
            document.body.appendChild(probe);
            const material = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return { applied: styles.backgroundColor, material, overflow: styles.overflow };
        });
        expect(editorSurface.applied).toBe(editorSurface.material);
        expect(editorSurface.overflow).toBe('hidden');
    } finally {
        await context.close();
    }
});

test('deleting a linked document closes an active drafting desk and removes its conversation', async ({
    browser,
}) => {
    test.setTimeout(100000);
    const owner = await isolated(browser);
    try {
        await signIn(owner, 'browser-owner-fixture');
        const desk = await dashboard(owner);
        const title = 'Disposable source draft';
        const { id } = await createBlank(desk, title);
        await desk.goto(FRONT + '/editor/' + id + '/ai');
        await expect(desk.locator('.status-connected')).toContainText('Live');
        const prompt = desk.getByRole('textbox', { name: 'Message Collab AI' });
        await prompt.fill('desk stop fixture');
        await prompt.press('Control+Enter');
        await expect(desk.locator('article.model')).toContainText('Opening paragraph');
        const home = await dashboard(owner);
        await home.getByRole('button', { name: 'Actions for ' + title }).click();
        await home.getByRole('menuitem', { name: 'Delete', exact: true }).click();
        const deletion = home.waitForResponse(
            (response) =>
                response.request().method() === 'DELETE' && response.url().endsWith('/' + id),
        );
        await home.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
        expect((await deletion).status()).toBe(200);
        await expect(desk.getByRole('alert', { name: 'Document deleted' })).toBeVisible();
        await expect(desk.getByRole('heading', { name: 'Document deleted' })).toBeVisible();
        await expect(desk.getByRole('link', { name: 'Back to documents' })).toBeVisible();
        await expect(desk.getByRole('region', { name: 'Conversation' })).toHaveCount(0);
        await expect(desk.getByText(title, { exact: true })).toHaveCount(0);
        await expect(prompt).toHaveCount(0);
    } finally {
        await owner.close();
    }
});

test('drafting desk exposes source context, recovers a failed reply and stops a stream without editing', async ({
    browser,
}) => {
    test.setTimeout(100000);
    const owner = await isolated(browser, {
        viewport: { width: 390, height: 844 },
        colorScheme: 'dark',
        reducedMotion: 'reduce',
    });
    try {
        await signIn(owner, 'browser-owner-fixture');
        const page = await dashboard(owner);
        const { editor, id } = await createBlank(page, 'Field guide');
        await editor.pressSequentially('Read this draft');
        await expect.poll(() => persistedText(id), { timeout: 20000 }).toContain('Read this draft');
        await page.goto(FRONT + '/documents/' + id + '/ai');
        await expect(page.getByRole('heading', { name: 'Work with your draft.' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Append to Document' })).toHaveCount(0);
        const starter = page.getByRole('button', { name: /Summarize the draft/ });
        const show = page.getByRole('button', { name: 'Show document context' });
        const controls = [
            starter,
            show,
            page.getByRole('button', { name: 'Open AI tools and actions menu' }),
            page.getByRole('button', { name: 'Send message' }),
        ];
        for (const control of controls) {
            const bounds = await control.boundingBox();
            expect(bounds?.width).toBeGreaterThanOrEqual(44);
            expect(bounds?.height).toBeGreaterThanOrEqual(44);
        }
        const durations = await starter.evaluate((el) => getComputedStyle(el).transitionDuration);
        expect(durations.split(',').every((duration) => Number.parseFloat(duration) === 0)).toBe(
            true,
        );
        await show.focus();
        await show.press('Enter');
        await expect(page.getByRole('complementary', { name: 'Document context' })).toContainText(
            'Read this draft',
        );
        await expect(page.locator('.status-connected')).toBeVisible();
        await page.getByRole('button', { name: 'Hide document context' }).click();
        const tools = page.getByRole('button', { name: 'Open AI tools and actions menu' });
        await tools.focus();
        await tools.press('Enter');
        const tone = page.getByRole('menuitem', { name: 'Change tone' });
        await tone.focus();
        await tone.press('ArrowRight');
        await expect(page.getByRole('menuitem', { name: 'Academic' })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('menuitem', { name: 'Academic' })).toHaveCount(0);
        if ((await tools.getAttribute('aria-expanded')) === 'true') {
            await tone.focus();
            await tone.press('Escape');
        }
        await expect(tools).not.toHaveAttribute('aria-expanded', 'true');
        const prompt = page.getByRole('textbox', { name: 'Message Collab AI' });
        await prompt.fill('desk retry fixture');
        await prompt.press('Control+Enter');
        const first = page.locator('article.model').first();
        const retry = first.getByRole('button', { name: 'Retry' });
        await expect(retry).toBeVisible();
        await retry.click();
        await expect(first).toContainText('Recovered draft');
        await expect(retry).toHaveCount(0);
        await prompt.fill('desk stop fixture');
        await page.getByRole('button', { name: 'Send message' }).click();
        const second = page.locator('article.model').nth(1);
        await expect(second).toContainText('Opening paragraph');
        await page.getByRole('button', { name: 'Stop generating' }).click();
        await expect(second).toContainText('Response stopped.');
        await expect(second).not.toContainText('late tail');
        await expect(first.getByRole('button', { name: 'Regenerate' })).toHaveCount(0);
        await expect(prompt).toBeFocused();
        await prompt.fill('desk resume fixture');
        await prompt.press('Control+Enter');
        const next = page.locator('article.model').nth(2);
        await expect(next).toContainText('A fresh reply');
        await expect(second).toContainText('Response stopped.');
        await expect(second).not.toContainText('late tail');
        for (const width of [390, 320]) {
            await page.setViewportSize({ width, height: 844 });
            const append = next.getByRole('button', { name: 'Append to Document' });
            const copy = next.getByRole('button', { name: 'Copy', exact: true });
            const regenerate = next.getByRole('button', { name: 'Regenerate' });
            await regenerate.scrollIntoViewIfNeeded();
            const primary = await append.boundingBox();
            const secondaryA = await copy.boundingBox();
            const secondaryB = await regenerate.boundingBox();
            expect(primary.y + primary.height).toBeLessThan(secondaryA.y);
            expect(Math.abs(secondaryA.y - secondaryB.y)).toBeLessThan(2);
            for (const area of [primary, secondaryA, secondaryB]) {
                expect(area.width).toBeGreaterThanOrEqual(44);
                expect(area.height).toBeGreaterThanOrEqual(44);
            }
            const composer = await page.locator('.dock').boundingBox();
            expect(secondaryB.y + secondaryB.height).toBeLessThanOrEqual(composer.y + 1);
        }
        for (const viewport of [
            { width: 320, height: 568 },
            { width: 568, height: 320 },
        ]) {
            await page.setViewportSize(viewport);
            const geometry = await page.evaluate(() => ({
                w: document.documentElement.clientWidth,
                scrollW: document.documentElement.scrollWidth,
                composer: document.querySelector('.send').getBoundingClientRect().bottom,
                reading: document.querySelector('.conversation').clientHeight,
                height: window.innerHeight,
            }));
            expect(geometry.scrollW).toBeLessThanOrEqual(geometry.w);
            expect(geometry.composer).toBeLessThanOrEqual(geometry.height);
            expect(geometry.reading).toBeGreaterThanOrEqual(80);
        }
        expect((await persistedText(id)).trim()).toBe('Read this draft');
    } finally {
        await owner.close();
    }
});

test('workspace discovery, action menus and inbox reflow with keyboard and mobile themes', async ({
    browser,
}) => {
    const owner = await isolated(browser);
    const mobileOwner = await isolated(browser, { hasTouch: true });
    const guest = await isolated(browser, { hasTouch: true });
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
        const longTitle = 'Workspace QA Alpha: project architecture and implementation decisions';
        const viewerDocId = await create(longTitle);
        const viewerShare = await owner.request.post(API + '/share/email', {
            headers: headers(ownerToken),
            data: {
                docId: viewerDocId,
                email: 'browser-editor@example.invalid',
                permission: 'VIEWER',
            },
        });
        expect(viewerShare.status()).toBe(200);
        const request = await guest.request.post(API + '/share/request-access', {
            headers: headers(guestToken),
            data: { docId: id, permission: 'EDITOR' },
        });
        expect(request.ok()).toBe(true);
        let page = await dashboard(owner);
        await page.setViewportSize({ width: 1365, height: 768 });
        let search = page.getByRole('searchbox', { name: 'Search documents by title or owner' });
        await search.fill('Workspace QA');
        await expect(page.locator('app-doc-card')).toHaveCount(2);
        await page.getByRole('combobox', { name: 'Sort documents' }).selectOption('title');
        await expect(page.locator('.doc-title')).toHaveText([longTitle, 'Workspace QA Zebra']);
        const desktopCard = await page.locator('app-doc-card').first().boundingBox();
        expect(desktopCard.width).toBe(256);
        const ownership = page.getByRole('radiogroup', { name: 'Document ownership' });
        const ownedRadio = page.getByRole('radio', { name: 'Owned by me' });
        const allRadio = page.getByRole('radio', { name: 'All', exact: true });
        const ownedInitial = await ownedRadio.boundingBox();
        const allInitial = await allRadio.boundingBox();
        await ownedRadio.click();
        await expect(ownedRadio).toHaveAttribute('aria-checked', 'true');
        expect(await ownedRadio.boundingBox()).toEqual(ownedInitial);
        expect(await allRadio.boundingBox()).toEqual(allInitial);
        await allRadio.click();
        await expect(allRadio).toHaveAttribute('aria-checked', 'true');
        await expect(ownership).toBeVisible();

        // A laptop-width toolbar must not waste a whole extra row.
        await page.setViewportSize({ width: 1024, height: 768 });
        const headingBounds = await page.getByRole('heading', { name: 'Documents' }).boundingBox();
        const desktopCreateBounds = await page
            .getByRole('button', { name: 'New document', exact: true })
            .boundingBox();
        expect(
            Math.abs(
                headingBounds.y +
                    headingBounds.height / 2 -
                    desktopCreateBounds.y -
                    desktopCreateBounds.height / 2,
            ),
        ).toBeLessThan(3);
        expect(headingBounds.height).toBeGreaterThanOrEqual(36);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1024);
        await page.getByRole('radio', { name: 'List view' }).click();
        await expect(page.locator('.doc-list')).toBeVisible();
        await expect(page.locator('.list-title').first()).toHaveText(longTitle);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1024);
        await page.getByRole('radio', { name: 'Grid view' }).click();
        // Explicit and system dark theme must use the same card preview tokens.
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.getByRole('button', { name: 'Account menu' }).click();
        await page.getByRole('menuitem', { name: 'Appearance', exact: true }).hover();
        await page.getByRole('menuitemradio', { name: 'Dark', exact: true }).click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
        const preview = page.locator('.card-preview').first();
        const darkBackground = await preview.evaluate((el) => getComputedStyle(el).backgroundImage);
        await page.getByRole('button', { name: 'Account menu' }).click();
        await page.getByRole('menuitem', { name: 'Appearance', exact: true }).hover();
        await page.getByRole('menuitemradio', { name: 'System / Automatic', exact: true }).click();
        await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.+/);
        await expect
            .poll(() => preview.evaluate((el) => getComputedStyle(el).backgroundImage))
            .toBe(darkBackground);
        await page.emulateMedia({ colorScheme: 'light' });
        await page.setViewportSize({ width: 1365, height: 768 });
        let menu = page.getByRole('button', {
            name: 'Actions for Workspace QA Zebra',
            exact: true,
        });
        await page.bringToFront();
        await menu.focus();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
        const destructive = page.getByRole('menuitem', { name: 'Delete', exact: true });
        await expect(destructive).toHaveClass(/danger-action/);
        await expect(destructive).toHaveClass(/menu-separated/);
        expect(await destructive.evaluate((el) => getComputedStyle(el).color)).not.toBe(
            await page
                .getByRole('menuitem', { name: 'Make a copy' })
                .evaluate((el) => getComputedStyle(el).color),
        );
        await expect(page).toHaveURL(/\/home$/);
        await page.keyboard.press('Escape');
        await expect(menu).toBeFocused();
        await search.fill('no matching fixture');
        await expect(page.getByRole('heading', { name: 'No matching documents' })).toBeVisible();
        await page.getByRole('button', { name: 'Clear search', exact: true }).first().click();
        // Desktop keyboard focus behavior and real touch differ by input modality.
        // Keep the original keyboard focus assertion in desktop, then use a
        // separately authenticated touch-capable browser context for taps.
        await signIn(mobileOwner, 'browser-owner-fixture');
        page = await dashboard(mobileOwner);
        const mobilePageErrors = [];
        page.on('pageerror', (error) => mobilePageErrors.push(error.message));
        search = page.getByRole('searchbox', { name: 'Search documents by title or owner' });
        menu = page.getByRole('button', { name: 'Actions for Workspace QA Zebra', exact: true });
        await search.fill('Workspace QA');
        await page.getByRole('combobox', { name: 'Sort documents' }).selectOption('title');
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
            await page.getByRole('button', { name: 'Account menu' }).tap();
            const themeRow = page.getByRole('menuitem', { name: 'Appearance', exact: true });
            await themeRow.tap();
            const back = page.getByRole('menuitem', { name: 'Back to account' });
            await expect(back).toBeVisible();
            await expect(back).toBeFocused();
            await back.tap();
            await expect(themeRow).toBeFocused();
            await themeRow.tap();
            await expect(back).toBeFocused();
            expect(mobilePageErrors).toEqual([]);
            const themeFlyout = page.getByRole('menu', { name: 'Appearance', exact: true });
            await expect(themeFlyout).toBeVisible();
            const flyoutRect = await themeFlyout.boundingBox();
            expect(flyoutRect.x).toBeGreaterThanOrEqual(0);
            expect(flyoutRect.x + flyoutRect.width).toBeLessThanOrEqual(width);
            await themeFlyout.getByRole('menuitemradio', { name: theme, exact: true }).tap();
            await noOverflow();
            const badge = page
                .getByRole('link', { name: /Notifications, .* unread/ })
                .locator('.mat-badge-content');
            await expect(badge).toBeVisible();
            const badgeBounds = await badge.boundingBox();
            const navbarBounds = await page.locator('app-navbar').boundingBox();
            expect(badgeBounds.y).toBeGreaterThanOrEqual(navbarBounds.y);
            expect(badgeBounds.y + badgeBounds.height).toBeLessThanOrEqual(
                navbarBounds.y + navbarBounds.height,
            );
            const cards = page.locator('app-doc-card');
            await expect(cards).toHaveCount(2);
            const first = await cards.nth(0).boundingBox();
            const second = await cards.nth(1).boundingBox();
            if (width === 390) {
                expect(first.y).toBe(second.y);
                expect(second.x).toBeGreaterThan(first.x);
                expect(first.width).toBeGreaterThanOrEqual(160);
                const firstEdited = await cards.nth(0).locator('.doc-meta').boundingBox();
                const secondEdited = await cards.nth(1).locator('.doc-meta').boundingBox();
                expect(Math.abs(firstEdited.y - secondEdited.y)).toBeLessThan(1);
            } else {
                expect(first.x).toBe(second.x);
                expect(second.y).toBeGreaterThan(first.y);
            }
            const create = page.getByRole('button', { name: 'New document', exact: true });
            const createBounds = await create.boundingBox();
            const modeBounds = await page.getByRole('radio', { name: 'Grid view' }).boundingBox();
            const titleBounds = await page
                .getByRole('heading', { name: 'Documents' })
                .boundingBox();
            const sortBounds = await page
                .getByRole('combobox', { name: 'Sort documents' })
                .boundingBox();
            expect(
                Math.abs(
                    createBounds.y +
                        createBounds.height / 2 -
                        titleBounds.y -
                        titleBounds.height / 2,
                ),
            ).toBeLessThan(3);
            expect(
                Math.abs(
                    sortBounds.y + sortBounds.height / 2 - modeBounds.y - modeBounds.height / 2,
                ),
            ).toBeLessThan(3);
            expect(first.y).toBeLessThan(370);
            expect(modeBounds.width).toBeGreaterThanOrEqual(44);
            expect(modeBounds.height).toBeGreaterThanOrEqual(44);
            expect(createBounds.height).toBeGreaterThanOrEqual(44);
            expect(
                await menu.evaluate((el) => {
                    const r = el.getBoundingClientRect();
                    return r.width >= 44 && r.height >= 44;
                }),
            ).toBe(true);
            const title = page.locator('.doc-title').first();
            await expect(title).toHaveText(longTitle);
            expect(
                await title.evaluate(
                    (el) =>
                        el.scrollHeight <= el.clientHeight + 1 &&
                        getComputedStyle(el).fontSize === '16px',
                ),
            ).toBe(true);
            await create.tap();
            await expect(page.getByRole('menuitem', { name: 'Blank document' })).toBeVisible();
            await page.keyboard.press('Escape');
            await menu.tap();
            await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
            await expect(page).toHaveURL(/\/home$/);
            await page.keyboard.press('Escape');
            await page.getByRole('radio', { name: 'List view' }).click();
            await noOverflow();
            await expect(
                page.getByRole('button', { name: 'Actions for Workspace QA Zebra' }),
            ).toBeVisible();
            await page.getByRole('radio', { name: 'Grid view' }).click();
        }
        const viewerPage = await dashboard(guest);
        await viewerPage.setViewportSize({ width: 390, height: 844 });
        await viewerPage
            .getByRole('searchbox', { name: 'Search documents by title or owner' })
            .fill(longTitle);
        await viewerPage
            .getByRole('button', { name: 'Actions for ' + longTitle, exact: true })
            .tap();
        await expect(viewerPage.getByRole('menuitem')).toHaveCount(1);
        await expect(viewerPage.getByRole('menuitem', { name: 'Make a copy' })).toBeVisible();
        await viewerPage.keyboard.press('Escape');
        await page.bringToFront();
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
        const decisionPair = async () => {
            const deny = await row.getByRole('button', { name: 'Deny' }).boundingBox();
            const approve = await row.getByRole('button', { name: 'Approve' }).boundingBox();
            expect(deny).not.toBeNull();
            expect(approve).not.toBeNull();
            expect(Math.abs(deny.y - approve.y)).toBeLessThan(2);
            expect(deny.x + deny.width).toBeLessThanOrEqual(approve.x);
            for (const box of [deny, approve]) {
                expect(box.width).toBeGreaterThanOrEqual(44);
                expect(box.height).toBeGreaterThanOrEqual(44);
            }
        };
        for (const width of [390, 320]) {
            await page.setViewportSize({ width, height: 844 });
            await noOverflow();
            await decisionPair();
        }
        await row.getByRole('button', { name: 'Mark as read' }).click();
        await expect(row).toContainText('Read');
        await expect(row.getByRole('button', { name: 'Approve' })).toBeVisible();
        await decisionPair();
        await row.getByRole('button', { name: 'Deny' }).click();
        await expect(row).toHaveCount(0);
        await page.getByRole('radio', { name: /All/ }).click();
        await expect(row.getByText('Denied', { exact: true })).toBeVisible();
        await noOverflow();
    } finally {
        await Promise.all([owner.close(), mobileOwner.close(), guest.close()]);
    }
});

test('a real transport interruption retains local edits and resumes authorized convergence', async ({
    browser,
}) => {
    test.setTimeout(100000);
    const owner = await isolated(browser);
    const collaborator = await isolated(browser);
    let online = true;
    let upgradedConnection;
    try {
        await signIn(owner, 'browser-owner-fixture');
        await signIn(collaborator, 'browser-editor-fixture');
        const a = await dashboard(owner);
        const { editor: editorA, id } = await createBlank(a, 'Browser reconnect fixture');
        await a.getByRole('button', { name: /Share/ }).click();
        const panel = a.getByRole('dialog');
        await panel.getByPlaceholder('Email address').fill('browser-editor@example.invalid');
        const shared = a.waitForResponse(
            (response) =>
                response.url().endsWith('/api/v1/share/email') &&
                response.request().method() === 'POST',
        );
        await panel
            .locator('form.share-form')
            .getByRole('button', { name: 'Share', exact: true })
            .click();
        expect((await shared).status()).toBe(200);
        await panel.getByRole('button', { name: 'Done' }).click();

        const b = await collaborator.newPage();
        const socketEndpoint = (url) =>
            url.host === new URL(API).host && url.pathname === '/socket.io/';
        // Observe the real Engine.IO upgrade, then sever that connection and
        // block both polling and WebSocket reconnects until an offline edit is made.
        // All accepted packets still go to the real Nest / Socket.IO server.
        await b.route(socketEndpoint, (route) => (online ? route.continue() : route.abort()));
        await b.routeWebSocket(socketEndpoint, async (ws) => {
            if (!online) {
                await ws.close({ code: 1001, reason: 'Synthetic network interruption' });
                return;
            }
            const server = ws.connectToServer();
            ws.onMessage((message) => {
                server.send(message);
                if (message === '5') upgradedConnection = ws; // Engine.IO upgrade
            });
        });
        await b.goto(FRONT + '/editor/' + id);
        const editorB = await editorReady(b);
        await expect.poll(() => !!upgradedConnection).toBe(true);
        await editorB.click();
        await b.keyboard.type('Online marker ');
        await expect(editorA).toContainText('Online marker');
        await expect(a.locator('app-presence-bar [title="Browser Editor"]')).toBeVisible();

        online = false;
        await upgradedConnection.close({ code: 1001, reason: 'Synthetic network interruption' });
        await expect(b.locator('.status-disconnected')).toContainText('Offline');
        await expect(editorB).toHaveAttribute('contenteditable', 'true');
        await editorB.click();
        await b.keyboard.press('End');
        await b.keyboard.type('Offline retained marker');
        await expect(editorB).toContainText('Offline retained marker');
        await expect(b.locator('app-offline-indicator')).toContainText('Pending local changes');
        await expect(editorA).not.toContainText('Offline retained marker');

        online = true;
        await expect(b.locator('.status-connected')).toContainText('Live', { timeout: 30000 });
        await expect(editorA).toContainText('Offline retained marker');
        await expect(b.locator('app-offline-indicator .offline-indicator')).toHaveCount(0);
        expect((await editorA.innerText()).match(/Offline retained marker/g)).toHaveLength(1);
        expect((await editorB.innerText()).match(/Offline retained marker/g)).toHaveLength(1);
        await expect
            .poll(
                async () =>
                    (await persistedText(id)).match(/Offline retained marker/g)?.length ?? 0,
                {
                    timeout: 20000,
                },
            )
            .toBe(1);
        // Force a fresh cursor announcement from the other live peer. Both
        // document synchronization and ephemeral presence must recover.
        await editorA.click();
        await a.keyboard.press('End');
        await a.keyboard.press('Home');
        await expect(b.locator('app-presence-bar [title="Browser Owner"]')).toBeVisible();
    } finally {
        online = true;
        await Promise.all([owner.close(), collaborator.close()]);
    }
});

test('mobile sharing reflows with named controls and readable collaborator avatars', async ({
    browser,
}) => {
    const owner = await isolated(browser),
        collaborator = await isolated(browser);
    // CSS color contrast based on actual browser-computed sRGB, not internal helper output.
    const avatarContrasts = async (loc) =>
        loc.evaluateAll((nodes) =>
            nodes.map((node) => {
                const lum = (color) => {
                    const rgb = color
                        .match(/\d+/g)
                        .slice(0, 3)
                        .map((n) => Number(n) / 255)
                        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
                    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
                };
                const css = getComputedStyle(node),
                    a = lum(css.color),
                    b = lum(css.backgroundColor);
                return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
            }),
        );
    try {
        await signIn(owner, 'browser-owner-fixture');
        await signIn(collaborator, 'browser-editor-fixture');
        const a = await dashboard(owner),
            b = await dashboard(collaborator);
        const title = 'Mobile sharing accessibility fixture';
        await createBlank(a, title);
        await a.setViewportSize({ width: 320, height: 720 });
        const trigger = a.getByRole('button', { name: /Share/ });
        await trigger.click();
        const dialog = a.getByRole('dialog');
        await expect(dialog).toBeVisible();
        const fitsHorizontally = async (locator) => {
            const box = await locator.boundingBox();
            const panel = await dialog.boundingBox();
            expect(box).not.toBeNull();
            expect(panel).not.toBeNull();
            expect(box.x).toBeGreaterThanOrEqual(panel.x - 1);
            expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width + 1);
        };
        const email = dialog.getByPlaceholder('Email address');
        const inviteRole = dialog.getByRole('combobox', { name: 'Invite permission' });
        const submit = dialog
            .locator('form.share-form')
            .getByRole('button', { name: 'Share', exact: true });
        const general = dialog.getByRole('combobox', { name: 'General access' });
        for (const control of [
            email,
            dialog.locator('.role-field mat-select'),
            submit,
            dialog.locator('.public-access-field mat-select'),
            dialog.getByRole('button', { name: 'Done' }),
        ]) {
            await expect(control).toBeVisible();
            await fitsHorizontally(control);
        }
        await expect(inviteRole).toBeVisible();
        await expect(general).toBeVisible();
        await expect(submit).toBeDisabled();
        const disabledBg = await submit.evaluate((el) => getComputedStyle(el).backgroundColor);
        const disabledBounds = await submit.boundingBox();
        await a.mouse.move(
            disabledBounds.x + disabledBounds.width / 2,
            disabledBounds.y + disabledBounds.height / 2,
        );
        expect(await submit.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
            disabledBg,
        );
        await email.fill('browser-editor@example.invalid');
        const roleField = await dialog.locator('.role-field').boundingBox();
        const inviteButton = await submit.boundingBox();
        expect(Math.abs(roleField.y - inviteButton.y)).toBeLessThan(2);
        expect(inviteButton.x).toBeGreaterThanOrEqual(roleField.x + roleField.width);
        await expect(submit).toBeEnabled();
        await expect
            .poll(() => submit.evaluate((el) => getComputedStyle(el).backgroundColor))
            .not.toBe(disabledBg);
        await inviteRole.click();
        await a.getByRole('option', { name: 'Viewer', exact: true }).click();
        const shared = a.waitForResponse(
            (r) => r.url().endsWith('/api/v1/share/email') && r.request().method() === 'POST',
        );
        await submit.click();
        expect((await shared).status()).toBe(200);
        await expect(
            dialog.locator('.user-row').filter({ hasText: 'browser-editor@example.invalid' }),
        ).toBeVisible();
        await dialog.getByRole('button', { name: 'Done' }).click();
        // Open the invited viewer's document and verify real permission.
        await b.goto(FRONT + '/home');
        await b.locator('app-doc-card').filter({ hasText: title }).click();
        await expect(b.locator('.ql-editor')).toHaveAttribute('contenteditable', 'false');
        await expect(a.locator('.presence-bar .avatar[role=img]')).toHaveCount(2);
        for (const ratio of await avatarContrasts(a.locator('.presence-bar .avatar[role=img]')))
            expect(ratio).toBeGreaterThanOrEqual(4.5);
        await trigger.click();
        const row = dialog
            .locator('.user-row')
            .filter({ hasText: 'browser-editor@example.invalid' });
        await expect(row).toBeVisible();
        const role = row.getByRole('combobox', { name: /Permission for/ });
        const remove = row.getByRole('button', { name: /Remove access for/ });
        await fitsHorizontally(role);
        await fitsHorizontally(remove);
        expect((await avatarContrasts(row.locator('.user-avatar')))[0]).toBeGreaterThanOrEqual(4.5);
        // A failed role change must not display unacknowledged Editor access.
        await a.route(
            API + '/share/email',
            async (route) => {
                await route.fulfill({
                    status: 503,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        error: { message: 'Permission temporarily unavailable' },
                    }),
                });
            },
            { times: 1 },
        );
        await role.click();
        const exitingPanel = a.getByRole('listbox');
        await expect(exitingPanel).toBeVisible();
        const exitingPanelId = await exitingPanel.getAttribute('id');
        expect(exitingPanelId).toBeTruthy();
        const rejected = a.waitForResponse(
            (r) => r.url().endsWith('/api/v1/share/email') && r.status() === 503,
        );
        await a.getByRole('option', { name: 'Editor', exact: true }).click();
        await rejected;
        await expect(role).toContainText('Viewer');
        await expect(role).toBeEnabled();
        // Enabled must mean the actual old overlay has detached, not merely that
        // the mutation resolved. Check immediately; don't wait away the race.
        expect(await a.locator(`[id="${exitingPanelId}"]`).count()).toBe(0);
        await expect(b.locator('.ql-editor')).toHaveAttribute('contenteditable', 'false');

        await role.click();
        await a.getByRole('option', { name: 'Editor', exact: true }).click();
        await expect(b.locator('.ql-editor')).toHaveAttribute('contenteditable', 'true');
        await expect(role).toContainText('Editor');
        // Wait for the Material select overlay to close before testing the parent modal's Escape.
        await expect(a.getByRole('listbox')).toBeHidden();
        await a.bringToFront();
        await dialog.getByRole('button', { name: 'Done' }).focus();
        await a.keyboard.press('Tab');
        await expect
            .poll(() => dialog.evaluate((el) => el.contains(document.activeElement)))
            .toBe(true);
        await a.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(trigger).toBeFocused();
    } finally {
        await Promise.all([owner.close(), collaborator.close()]);
    }
});

test('editor canvas fits narrow screens and outline navigation never writes shared content', async ({
    browser,
}) => {
    const owner = await isolated(browser);
    try {
        await signIn(owner, 'browser-owner-fixture');
        const page = await dashboard(owner);
        await page.setViewportSize({ width: 1440, height: 900 });
        let updates = 0;
        page.on('websocket', (ws) =>
            ws.on('framesent', ({ payload }) => {
                if (typeof payload === 'string' && payload.includes('["update"')) updates++;
            }),
        );
        const { editor, id } = await createBlank(page, 'Canvas and navigation fixture');
        await editor.click();
        const headerControl = page.getByRole('button', { name: 'Heading style', exact: true });
        const sizeControl = page.getByRole('button', { name: 'Text size', exact: true });
        await expect(headerControl).toHaveAttribute('data-label', 'Body text');
        await expect(sizeControl).toHaveAttribute('data-label', 'Default size');
        await expect(editor).toHaveClass(/cdk-mouse-focused/);
        await expect(editor).toHaveCSS('outline-style', 'none');
        await page.keyboard.insertText('Planning notes');
        await page.locator('.ql-picker.ql-header .ql-picker-label').click();
        await page.locator('.ql-picker.ql-header .ql-picker-item[data-value="1"]').click();
        await expect(headerControl).toHaveAttribute('data-value', '1');
        await editor.press('End');
        await editor.press('Enter');
        await page.keyboard.insertText('Shared draft content');
        await editor.press('Shift+Home');
        await page.getByRole('button', { name: 'Font family', exact: true }).click();
        await page.locator('.ql-font .ql-picker-item[data-value="serif"]').click();
        await page.getByRole('button', { name: 'Text size', exact: true }).click();
        await page.locator('.ql-size .ql-picker-item[data-value="large"]').click();
        await expect(editor.locator('.ql-font-serif.ql-size-large')).toHaveText(
            'Shared draft content',
        );
        await expect
            .poll(() => persistedText(id), { timeout: 20000 })
            .toContain('Shared draft content');
        await expect(page.locator('.editor-footer')).toContainText('5 words');
        const content = await editor.innerHTML();
        const sent = updates;
        const paper = await editor.boundingBox();
        expect(paper.width).toBeCloseTo(794, 0);
        const outline = page.getByRole('button', { name: 'Document outline', exact: true });
        const canvas = page.getByRole('region', { name: 'Scrollable document canvas' });
        await expect(canvas).toHaveAttribute('tabindex', '0');
        await canvas.focus();
        await expect(canvas).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(editor).toBeFocused();
        await expect(editor).toHaveClass(/cdk-keyboard-focused/);
        await expect(editor).toHaveCSS('outline-style', 'solid');
        await editor.click();
        await expect(editor).toHaveClass(/cdk-mouse-focused/);
        await expect(editor).toHaveCSS('outline-style', 'none');
        expect(await page.getByRole('main').count()).toBe(1);
        await outline.click();
        await page
            .getByRole('navigation', { name: 'Document outline' })
            .getByRole('button', { name: 'Planning notes' })
            .click();
        await expect(
            page
                .getByRole('navigation', { name: 'Document outline' })
                .getByRole('button', { name: 'Planning notes' }),
        ).toBeFocused();
        await page.getByRole('button', { name: 'Wide', exact: true }).click();
        await expect
            .poll(async () => (await editor.boundingBox()).width)
            .toBeGreaterThan(paper.width);
        await page.getByRole('button', { name: 'Paper', exact: true }).click();
        await editor.click();
        await editor.press('Escape');
        await expect(outline).toBeFocused();
        await page.getByRole('button', { name: 'Close outline' }).click();
        expect(await editor.innerHTML()).toBe(content);
        expect(updates).toBe(sent);
        for (const width of [390, 320]) {
            await page.setViewportSize({ width, height: 844 });
            const clipping = await page
                .locator(
                    '.editor-toolbar-row button, .ql-toolbar button, .ql-toolbar .ql-picker-label',
                )
                .evaluateAll(
                    (items) =>
                        items.filter((item) => {
                            const r = item.getBoundingClientRect();
                            return r.width && (r.left < -1 || r.right > innerWidth + 1);
                        }).length,
                );
            expect(clipping).toBe(0);
            const more = page.getByRole('button', { name: 'More formatting options' });
            await expect(more).toHaveAttribute('aria-expanded', 'false');
            await expect(
                page.getByRole('button', { name: 'Font family', exact: true }),
            ).toHaveCount(0);
            await more.click();
            await expect(more).toHaveAttribute('aria-expanded', 'true');
            await page.getByRole('button', { name: 'Font family', exact: true }).click();
            await expect(
                page.locator('.ql-font .ql-picker-item[data-value="serif"]'),
            ).toBeInViewport();
            await page.getByRole('button', { name: 'Font family', exact: true }).press('Escape');
            await more.click();
            await expect(more).toHaveAttribute('aria-expanded', 'false');
            expect(await page.locator('.editor-page').evaluate((el) => el.scrollWidth)).toBe(width);
            await page.getByRole('button', { name: 'Toggle Collab AI Assistant' }).click();
            const assistant = page.getByRole('region', { name: 'Floating Collab AI Assistant' });
            await expect(assistant).toBeVisible();
            for (const name of ['Close', 'Maximize or Restore', 'Send message']) {
                const rect = await assistant
                    .getByRole('button', { name, exact: true })
                    .boundingBox();
                expect(rect.x).toBeGreaterThanOrEqual(0);
                expect(rect.x + rect.width).toBeLessThanOrEqual(width + 1);
            }
            await assistant.getByRole('button', { name: 'Maximize or Restore' }).click();
            await expect(assistant.getByRole('button', { name: 'Send message' })).toBeInViewport();
            await assistant.getByRole('button', { name: 'Close', exact: true }).click();
        }
        expect(await editor.innerHTML()).toBe(content);
        expect(updates).toBe(sent);
    } finally {
        await owner.close();
    }
});

test('collaborative undo and redo preserve peer changes and hydrated history', async ({
    browser,
}) => {
    const owner = await isolated(browser);
    const peer = await isolated(browser);
    try {
        await signIn(owner, 'browser-owner-fixture');
        await signIn(peer, 'browser-editor-fixture');
        const a = await dashboard(owner);
        const { editor: editorA, id } = await createBlank(a, 'Local undo fixture');
        await editorA.click();
        await a.keyboard.insertText('Owner ');
        await expect(a.getByRole('button', { name: 'Undo your last edit' })).toBeEnabled();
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
        const b = await peer.newPage();
        await b.goto(FRONT + '/editor/' + id);
        const editorB = await editorReady(b);
        await expect(editorB).toHaveText('Owner');
        await expect(b.getByRole('button', { name: 'Undo your last edit' })).toBeDisabled();
        await editorB.click();
        await editorB.press('End');
        await b.keyboard.insertText('Peer');
        await expect(editorA).toHaveText('Owner Peer');
        await a.getByRole('button', { name: 'Undo your last edit' }).click();
        await expect(editorA).toHaveText('Peer');
        await expect(editorB).toHaveText('Peer');
        await a.getByRole('button', { name: 'Redo your last undo' }).click();
        await expect(editorA).toHaveText('Owner Peer');
        await expect(editorB).toHaveText('Owner Peer');
        await a.getByRole('button', { name: /Share/ }).click();
        await panel
            .locator('.user-row')
            .filter({ hasText: 'browser-editor@example.invalid' })
            .locator('mat-select')
            .click();
        await a.getByRole('option', { name: 'Viewer', exact: true }).click();
        await expect(editorB).toHaveAttribute('contenteditable', 'false');
        await expect(b.getByRole('button', { name: 'Undo your last edit' })).toBeDisabled();
        await expect(b.getByRole('button', { name: 'Redo your last undo' })).toBeDisabled();
        await expect.poll(() => persistedText(id), { timeout: 20000 }).toContain('Owner Peer');
    } finally {
        await Promise.all([owner.close(), peer.close()]);
    }
});

test('assistant replacement follows concurrent prefix edits and rejects a modified selection', async ({
    browser,
}) => {
    const owner = await isolated(browser);
    try {
        await signIn(owner, 'browser-owner-fixture');
        const a = await dashboard(owner);
        const { editor: editorA, id } = await createBlank(
            a,
            'Assistant relative selection fixture',
        );
        await editorA.click();
        await a.keyboard.insertText('Original text');
        await expect.poll(() => persistedText(id), { timeout: 20000 }).toContain('Original text');
        const b = await owner.newPage();
        await b.goto(FRONT + '/editor/' + id);
        const editorB = await editorReady(b);
        await expect(editorB).toHaveText('Original text');
        await editorA.press('Control+Home');
        for (let i = 0; i < 8; i++) await a.keyboard.press('Shift+ArrowRight');
        await a.getByRole('button', { name: 'Toggle Collab AI Assistant' }).click();
        const assistant = a.getByRole('region', { name: 'Floating Collab AI Assistant' });
        await assistant.locator('.chat-textarea').fill('workspace fixture first');
        await assistant.getByRole('button', { name: 'Send message' }).click();
        const response = assistant
            .locator('.message-wrapper')
            .filter({ hasText: 'Workspace first draft' });
        await expect(response.getByRole('button', { name: 'Replace', exact: true })).toBeVisible();
        await expect(assistant.locator('.welcome-message')).toHaveCount(0);
        await editorB.press('Control+Home');
        await b.keyboard.insertText('Peer ');
        await expect(editorA).toHaveText('Peer Original text');
        await response.getByRole('button', { name: 'Replace', exact: true }).click();
        await expect(editorA).toHaveText('Peer Workspace first draft text');
        await expect(editorB).toHaveText('Peer Workspace first draft text');
        // Re-select a different actual range, change its interior on a peer, and
        // prove stale Replace disappears instead of overwriting the remote edit.
        await editorA.press('Control+Home');
        for (let i = 0; i < 4; i++) await a.keyboard.press('Shift+ArrowRight');
        await expect(response.getByRole('button', { name: 'Replace', exact: true })).toBeVisible();
        await expect(assistant.locator('.welcome-message')).toHaveCount(0);
        await editorB.press('Control+Home');
        await b.keyboard.press('ArrowRight');
        await b.keyboard.insertText('X');
        await expect(editorA).toHaveText('PXeer Workspace first draft text');
        await expect(assistant.getByRole('button', { name: 'Replace', exact: true })).toHaveCount(
            0,
        );
        await response.getByRole('button', { name: 'Insert', exact: true }).click();
        await expect(editorA).toHaveText('PXeer Workspace first draft text');
        await expect(editorB).toHaveText('PXeer Workspace first draft text');
        await expect
            .poll(() => persistedText(id), { timeout: 20000 })
            .toContain('PXeer Workspace first draft text');
    } finally {
        await owner.close();
    }
});

test('native print preview preserves the snapshot and closes on live permission changes', async ({
    browser,
}, testInfo) => {
    test.setTimeout(100000);
    const owner = await isolated(browser),
        collaborator = await isolated(browser);
    try {
        await signIn(owner, 'browser-owner-fixture');
        await signIn(collaborator, 'browser-editor-fixture');
        const a = await dashboard(owner),
            b = await dashboard(collaborator);
        const title = 'Native print snapshot fixture';
        const { editor: editorA, id } = await createBlank(a, title);
        const openPreview = async (page) => {
            await page.getByRole('button', { name: 'Document actions', exact: true }).click();
            await page.getByRole('menuitem', { name: 'Print preview', exact: true }).click();
            const dialog = page.getByRole('dialog', { name: 'Print preview' });
            await expect(dialog).toBeVisible();
            await expect(
                dialog.getByRole('button', { name: /Print \/ Save as PDF/ }),
            ).toBeEnabled();
            await expect(dialog.locator('.ql-editor')).toHaveAttribute('contenteditable', 'false');
            return dialog;
        };

        const paragraphs = Array.from(
            { length: 35 },
            (_, i) =>
                '<p>PRINT_SENTINEL_' +
                i +
                ' A document must retain every word while pagination flows naturally across pages. A clear document body with paragraph breaks, readable type, and normal margins is easier to print and review.</p>',
        ).join('');
        // Real Quill clipboard entry point, with known synthetic remote media.
        // The ordinary editor may attempt to load it; the test network forbids it,
        // and the preview never instantiates that embed or requests it.
        const png =
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAAAgCAIAAAAKUWg7AAAAg0lEQVR4nGO8/eofw0gCTAPtAHqDUQ8Pd8CCzPGqfDtQ7qA12NYuDGGMuBge9fBwB6MeHu6ABY/cqckidHMHAwODWe4bOtgy4mJ41MPDHYx6eLiDUQ8PdzDq4eEORj083MGI8zC+zgN9WvN0BiMuhkc9PNzBqIeHO2AcnUwb5mDEeRgAP+ANWnirziMAAAAASUVORK5CYII=';
        const html =
            '<h1>Print fixture heading</h1>' +
            paragraphs +
            '<p><img src="' +
            png +
            '"></p>' +
            '<p><img src="https://media.example.invalid/print-fixture.png"></p><p>PRINT_FINAL_MARKER</p>';
        await editorA.click();
        await editorA.evaluate((el, content) => {
            const clipboardData = new DataTransfer();
            clipboardData.setData('text/html', content);
            el.dispatchEvent(
                new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
            );
        }, html);
        await expect(editorA).toContainText('PRINT_FINAL_MARKER');
        await expect
            .poll(() => persistedText(id), { timeout: 20000 })
            .toContain('PRINT_FINAL_MARKER');
        const persistedSnapshot = async () =>
            (
                await pool.query('SELECT "yjsSnapshot" FROM documents WHERE id=$1', [id])
            ).rows[0].yjsSnapshot.toString('base64');
        const before = await persistedSnapshot();

        const previewExternal = [];
        a.on('request', (req) => {
            if (req.url().startsWith('https://media.example.invalid/'))
                previewExternal.push(req.url());
        });
        const printDialog = await openPreview(a);
        const snapshot = printDialog.locator('.ql-editor');
        await expect(snapshot).toContainText('PRINT_SENTINEL_0');
        await expect(snapshot).toContainText('PRINT_FINAL_MARKER');
        await expect(printDialog).toContainText('1 media item(s) replaced');
        await expect(snapshot.locator('iframe')).toHaveCount(0);
        await expect(snapshot.locator('img')).toHaveCount(1);
        await expect(snapshot.locator('img')).toHaveAttribute('src', png);
        expect(
            await snapshot.locator('img').evaluate((img) => img.complete && img.naturalWidth > 0),
        ).toBe(true);
        expect(previewExternal).toEqual([]);
        if (process.env.COLLABDOCS_E2E_EVIDENCE === '1') {
            await a.screenshot({ path: testInfo.outputPath('print-preview-desktop.png') });
        }

        // Observe the print button invoking native print (without stopping the
        // headless browser in an OS dialog). Generate a real browser PDF with
        // the same scoped print media rules, not a screenshot or mock output.
        await a.evaluate(() => {
            window.__printInvocations = 0;
            window.print = () => window.__printInvocations++;
        });
        await printDialog.getByRole('button', { name: /Print \/ Save as PDF/ }).click();
        expect(await a.evaluate(() => window.__printInvocations)).toBe(1);
        await a.emulateMedia({ media: 'print' });
        await expect(a.locator('.editor-page')).not.toBeVisible();
        await expect(printDialog.locator('.collabdocs-preview-chrome').first()).not.toBeVisible();
        const paper = printDialog.locator('.collabdocs-preview-paper');
        await expect(paper).toBeVisible();
        const pdf = await a.pdf({
            path: testInfo.outputPath('native-print-preview.pdf'),
            preferCSSPageSize: true,
        });
        const serialized = pdf.toString('latin1');
        const pages = Number(serialized.match(/\/Type\s*\/Pages\b[\s\S]*?\/Count\s+(\d+)/)?.[1]);
        expect(pages).toBeGreaterThan(1);
        const mediaBoxes = [
            ...serialized.matchAll(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\]/g),
        ];
        expect(mediaBoxes.length).toBeGreaterThan(0);
        for (const box of mediaBoxes) {
            expect(Math.abs(Number(box[1]) - 595.28)).toBeLessThan(1);
            expect(Math.abs(Number(box[2]) - 841.89)).toBeLessThan(1);
        }
        await a.emulateMedia({ media: 'screen' });
        await a.keyboard.press('Escape');
        await expect(printDialog).toHaveCount(0);
        await expect(a.locator('style[data-collabdocs-preview-page]')).toHaveCount(0);
        await expect(
            a.getByRole('button', { name: 'Document actions', exact: true }),
        ).toBeFocused();
        await expect(a.locator('.quill-container .ql-editor')).toContainText('PRINT_FINAL_MARKER');
        expect(await persistedSnapshot()).toBe(before);
        expect(previewExternal).toEqual([]);

        // Real role transitions in a second signed-in browser context.
        await a.getByRole('button', { name: /Share/ }).click();
        let panel = a.getByRole('dialog');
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

        await b.goto(FRONT + '/editor/' + id);
        await editorReady(b);
        await b.setViewportSize({ width: 390, height: 844 });
        const collaboratorPreview = await openPreview(b);
        await expect(collaboratorPreview.locator('.ql-editor')).toContainText('PRINT_FINAL_MARKER');
        const dialogBox = await collaboratorPreview.boundingBox();
        expect(dialogBox.width).toBeLessThanOrEqual(390);
        await expect(
            collaboratorPreview.getByRole('button', { name: 'Close preview' }),
        ).toBeVisible();

        // Peer can continue typing; preview remains a frozen copy.
        await editorA.click();
        await a.keyboard.press('Control+End');
        await a.keyboard.type(' PRINT_PEER_EDIT');
        await expect(b.locator('.quill-container .ql-editor')).toContainText('PRINT_PEER_EDIT');
        await expect(collaboratorPreview.locator('.ql-editor')).not.toContainText(
            'PRINT_PEER_EDIT',
        );
        // Viewer downgrade closes the stale authorized snapshot; a fresh viewer
        // may still print the actual document they have permission to read.
        await a.getByRole('button', { name: /Share/ }).click();
        panel = a.getByRole('dialog');
        const manage = panel
            .locator('.user-row')
            .filter({ hasText: 'browser-editor@example.invalid' });
        await manage.locator('mat-select').click();
        await a.getByRole('option', { name: 'Viewer', exact: true }).click();
        await expect(collaboratorPreview).toHaveCount(0);
        await expect(b.locator('.quill-container .ql-editor')).toHaveAttribute(
            'contenteditable',
            'false',
        );
        const viewerPreview = await openPreview(b);
        await expect(viewerPreview.locator('.ql-editor')).toContainText('PRINT_PEER_EDIT');
        await manage.locator('.revoke-button').click();
        await expect(a.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
        await a.getByRole('button', { name: 'Revoke', exact: true }).click();
        await expect(viewerPreview).toHaveCount(0);
        await b.getByRole('button', { name: 'Document actions', exact: true }).click();
        await expect(
            b.getByRole('menuitem', { name: 'Print preview', exact: true }),
        ).toBeDisabled();
        await b.keyboard.press('Escape');
        await expect(b.locator('.collabdocs-preview-paper')).toHaveCount(0);
    } finally {
        await Promise.all([owner.close(), collaborator.close()]);
    }
});

test('notification token refresh outage recovers missed durable items in a mounted page', async ({
    browser,
}) => {
    test.setTimeout(100000);
    const owner = await isolated(browser);
    const collaborator = await isolated(browser);
    let interruption = false;
    let refreshAttempts = 0;
    let retryReached = false;
    let upgradedConnection;
    let releaseRetry;
    const retryBarrier = new Promise((resolve) => {
        releaseRetry = resolve;
    });
    try {
        await signIn(owner, 'browser-owner-fixture');
        await signIn(collaborator, 'browser-editor-fixture');
        const a = await dashboard(owner);
        const title = 'Browser notification recovery fixture';
        await createBlank(a, title);

        const b = await collaborator.newPage();
        const socketEndpoint = (url) =>
            url.host === new URL(API).host && url.pathname === '/socket.io/';
        await b.routeWebSocket(socketEndpoint, (ws) => {
            const server = ws.connectToServer();
            ws.onMessage((message) => {
                server.send(message);
                if (message === '5') upgradedConnection = ws;
            });
        });
        // The normal login/bootstrap and profile restore are genuine. Only
        // the first refresh after the induced transport loss is a synthetic
        // transient response; hold the next request as a causal barrier.
        await b.route(API + '/auth/refresh', async (route) => {
            if (!interruption || route.request().method() !== 'POST') {
                await route.continue();
                return;
            }
            refreshAttempts++;
            if (refreshAttempts === 1) {
                await route.fulfill({
                    status: 503,
                    contentType: 'application/json',
                    headers: {
                        'access-control-allow-origin': FRONT,
                        'access-control-allow-credentials': 'true',
                    },
                    body: JSON.stringify({ message: 'Synthetic temporary refresh outage' }),
                });
                return;
            }
            retryReached = true;
            await retryBarrier;
            await route.continue();
        });
        await b.goto(FRONT + '/notifications');
        await expect(b.getByRole('heading', { name: 'Notifications', exact: true })).toBeVisible();
        await expect(b.locator('.center-spinner')).toHaveCount(0);
        await expect.poll(() => !!upgradedConnection).toBe(true);
        // Advance the browser's access-token expiry check without waiting 15
        // minutes; the actual backend clock and refresh cookie remain valid.
        await b.evaluate(() => {
            const actualNow = Date.now.bind(Date);
            Date.now = () => actualNow() + 20 * 60 * 1000;
        });
        interruption = true;
        await upgradedConnection.close({ code: 1001, reason: 'Synthetic network interruption' });
        await expect.poll(() => retryReached, { timeout: 20000 }).toBe(true);
        expect(refreshAttempts).toBeGreaterThanOrEqual(2);
        await expect(b).toHaveURL(/\/notifications$/);

        // Share while the notification namespace is awaiting refreshed
        // credentials. The record exists in PostgreSQL but no live event can
        // reach this client. Restore credentials without remounting the page.
        await a.getByRole('button', { name: /Share/ }).click();
        const panel = a.getByRole('dialog');
        await panel.getByPlaceholder('Email address').fill('browser-editor@example.invalid');
        const shared = a.waitForResponse(
            (response) =>
                response.url().endsWith('/api/v1/share/email') &&
                response.request().method() === 'POST',
        );
        await panel
            .locator('form.share-form')
            .getByRole('button', { name: 'Share', exact: true })
            .click();
        expect((await shared).status()).toBe(200);
        const recovered = b.locator('.notification-item').filter({ hasText: title });
        await expect(recovered).toHaveCount(0);
        releaseRetry();
        await expect(recovered).toHaveCount(1, { timeout: 20000 });
        await expect(recovered).toHaveClass(/unread/);
        await expect(b).toHaveURL(/\/notifications$/);
        // Recovery returns to the mounted, semantic notification article.
        // Activate its actual keyboard-operable action, not the article itself.
        await b.bringToFront();
        const markRead = recovered.getByRole('button', { name: 'Mark as read' });
        await markRead.focus();
        await expect(markRead).toBeFocused();
        const acknowledged = b.waitForResponse(
            (response) =>
                response.request().method() === 'PATCH' &&
                /\/api\/v1\/notifications\/[^/]+\/read$/.test(response.url()),
        );
        await b.keyboard.press('Enter');
        expect((await acknowledged).ok()).toBe(true);
        await expect(recovered).not.toHaveClass(/unread/);
        await expect(markRead).toHaveCount(0);
    } finally {
        releaseRetry();
        await Promise.all([owner.close(), collaborator.close()]);
    }
});

test('touch formatting and scroll work in compact view and assistant stays reachable on short screens', async ({
    browser,
}) => {
    test.setTimeout(100000);
    const mobile = await isolated(browser, {
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        deviceScaleFactor: 1,
    });
    const desktop = await isolated(browser);
    try {
        await signIn(mobile, 'browser-owner-fixture');
        await signIn(desktop, 'browser-owner-fixture');
        // Create the synthetic document through the actual desktop UI. The
        // independent dashboard-mobile change is not part of this editor PR.
        const laptop = await dashboard(desktop);
        await laptop.setViewportSize({ width: 1365, height: 768 });
        const { editor: laptopEditor, id } = await createBlank(laptop, 'Touch workspace fixture');
        const page = await mobile.newPage();
        page.setDefaultTimeout(15000);
        await page.goto(FRONT + '/editor/' + id);
        const editor = await editorReady(page);
        const toolbar = page.getByRole('group', { name: 'Document formatting controls' });
        const more = page.getByRole('button', { name: 'More formatting options' });
        const bold = toolbar.getByRole('button', { name: /^Bold/ });
        const compactHeight = (await toolbar.boundingBox()).height;
        for (const control of [
            bold,
            toolbar.getByRole('button', { name: 'Heading style' }),
            toolbar.getByRole('button', { name: 'Bulleted list' }),
            more,
            page.getByRole('button', { name: 'Undo your last edit' }),
            page.getByRole('button', { name: 'Document outline', exact: true }),
        ]) {
            const rect = await control.boundingBox();
            expect(rect.height).toBeGreaterThanOrEqual(44);
            expect(rect.width).toBeGreaterThanOrEqual(44);
        }
        await expect(toolbar.getByRole('button', { name: 'Font family' })).toHaveCount(0);
        await editor.tap();
        await bold.tap();
        await page.keyboard.insertText('Touch bold');
        await expect(editor.locator('strong')).toHaveText('Touch bold');
        await editor.press('Shift+Home');
        await more.tap();
        await expect(more).toHaveAttribute('aria-expanded', 'true');
        await expect
            .poll(async () => (await toolbar.boundingBox()).height)
            .toBeGreaterThan(compactHeight);
        await toolbar.getByRole('button', { name: 'Font family' }).tap();
        await toolbar.locator('.ql-font .ql-picker-item[data-value="serif"]').tap();
        await expect(editor.locator('.ql-font-serif')).toHaveText('Touch bold');
        await more.tap();
        await expect(more).toHaveAttribute('aria-expanded', 'false');
        await expect.poll(async () => (await toolbar.boundingBox()).height).toBe(compactHeight);
        await editor.press('Control+End');
        await editor.press('Enter');
        for (let i = 1; i <= 24; i++) {
            await page.keyboard.insertText(
                `Touch scroll line ${i} - long synthetic collaborative document paragraph.`,
            );
            await page.keyboard.press('Enter');
        }
        await expect
            .poll(() => persistedText(id), { timeout: 20000 })
            .toContain('Touch scroll line 24');
        await editor.press('Control+Home');
        const canvas = page.getByRole('region', { name: 'Scrollable document canvas' });
        await expect.poll(() => canvas.evaluate((el) => el.scrollTop)).toBeLessThan(100);
        // Dispatch a real touch gesture in Chromium, not a synthetic scrollTop assignment.
        const cdp = await mobile.newCDPSession(page);
        const box = await canvas.boundingBox();
        const x = Math.round(box.x + box.width / 2),
            start = Math.round(box.y + box.height - 40);
        await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [{ x, y: start }],
        });
        for (let i = 1; i <= 8; i++) {
            await cdp.send('Input.dispatchTouchEvent', {
                type: 'touchMove',
                touchPoints: [{ x, y: start - i * 28 }],
            });
            await page.waitForTimeout(20);
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await expect.poll(() => canvas.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
        expect(await page.evaluate(() => document.scrollingElement.scrollTop)).toBe(0);
        await laptop.goto(FRONT + '/editor/' + id);
        await editorReady(laptop);
        await expect(laptopEditor).toContainText('Touch scroll line 24');
        await expect(laptop.getByRole('button', { name: 'More formatting options' })).toHaveCount(
            0,
        );
        await expect(
            laptop.getByRole('button', { name: 'Font family', exact: true }),
        ).toBeVisible();
        const laptopCanvas = laptop.getByRole('region', { name: 'Scrollable document canvas' });
        await laptopCanvas.hover();
        await laptop.mouse.wheel(0, 400);
        await expect.poll(() => laptopCanvas.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
        expect(await laptop.evaluate(() => document.scrollingElement.scrollTop)).toBe(0);
        for (const [p, width, height] of [
            [page, 844, 390],
            [laptop, 1024, 500],
            [page, 390, 410],
        ]) {
            await p.setViewportSize({ width, height });
            await p.getByRole('button', { name: 'Toggle Collab AI Assistant' }).click();
            const assistant = p.getByRole('region', { name: 'Floating Collab AI Assistant' });
            await expect(assistant).toBeVisible();
            for (const label of ['Close', 'Maximize or Restore', 'Send message']) {
                const r = await assistant
                    .getByRole('button', { name: label, exact: true })
                    .boundingBox();
                expect(r.x).toBeGreaterThanOrEqual(0);
                expect(r.y).toBeGreaterThanOrEqual(0);
                expect(r.x + r.width).toBeLessThanOrEqual(width + 1);
                expect(r.y + r.height).toBeLessThanOrEqual(height + 1);
            }
            await assistant.getByRole('button', { name: 'Maximize or Restore' }).click();
            await expect(assistant.getByRole('button', { name: 'Send message' })).toBeInViewport();
            await assistant.getByRole('button', { name: 'Close', exact: true }).click();
        }
        await expect(laptopEditor).toContainText('Touch scroll line 24');
        await expect(editor).toContainText('Touch scroll line 24');
    } finally {
        await Promise.all([mobile.close(), desktop.close()]);
    }
});

test('desktop compact chrome preserves long titles, action order, editing and responsive fallback', async ({
    browser,
}) => {
    test.setTimeout(100000);
    const owner = await isolated(browser);
    try {
        await signIn(owner, 'browser-owner-fixture');
        const page = await dashboard(owner);
        await page.setViewportSize({ width: 1440, height: 900 });
        const title =
            'A deliberately long collaborative document title about release planning, engineering verification, and the shared writing workspace';
        const { editor, id } = await createBlank(page, title);
        const root = page.locator('.editor-page');
        const titleButton = page.locator('.doc-title');
        await expect(titleButton).toHaveAttribute('title', 'Rename document: ' + title);
        await expect(titleButton).toHaveText(title);
        await editor.click();
        await page.keyboard.insertText('Desktop density document');
        await page.getByRole('button', { name: 'Heading style', exact: true }).click();
        await page.locator('.ql-header .ql-picker-item[data-value="1"]').click();
        await expect(editor.locator('h1')).toHaveText('Desktop density document');
        await editor.press('End');
        await editor.press('Enter');
        await page.keyboard.insertText('Actual edit remains shared under compact chrome.');
        await expect
            .poll(() => persistedText(id), { timeout: 20000 })
            .toContain('Actual edit remains shared');
        // Maximize visible awareness avatars using separate actual tabs, not
        // injected DOM. This stresses the long-title/action-width budget.
        for (let i = 0; i < 4; i++) {
            const peer = await owner.newPage();
            await peer.goto(FRONT + '/editor/' + id);
            await editorReady(peer);
        }
        await expect(page.locator('app-presence-bar .avatar')).toHaveCount(5);
        await page.bringToFront();
        const outline = page.getByRole('button', { name: 'Document outline', exact: true });
        const share = page.getByRole('button', { name: 'Share', exact: true });
        for (const name of [
            'Back to documents',
            'Document actions',
            'Toggle Collab AI Assistant',
            'Share',
            'Document outline',
            'Undo your last edit',
            'Redo your last undo',
        ]) {
            const svg = page.getByRole('button', { name, exact: true }).locator('svg');
            await expect(svg).toBeVisible();
            expect(
                await svg.evaluate((el) => el.getBoundingClientRect().width),
            ).toBeGreaterThanOrEqual(18);
        }
        await expect(page.locator('.document-title-line .status-connected')).toContainText('Live');
        await expect(
            page.locator('.document-title-line .status-connected .status-visually-hidden'),
        ).toHaveText('Live');
        const actions = page.getByRole('button', { name: 'Document actions', exact: true });
        await actions.focus();
        await actions.press('Enter');
        for (const name of ['Document cover', 'Print preview', 'Download as PDF']) {
            const action = page.getByRole('menuitem', { name, exact: true });
            await expect(action).toBeVisible();
            await expect(action.locator('svg')).toBeVisible();
        }
        await page.keyboard.press('Escape');
        await expect(actions).toBeFocused();
        let lightBackground;
        for (const scheme of ['light', 'dark']) {
            await page.emulateMedia({ colorScheme: scheme });
            const paper = page.getByRole('button', { name: 'Paper', exact: true });
            const wide = page.getByRole('button', { name: 'Wide', exact: true });
            const activeFill = () =>
                page
                    .locator('.view-switch button[aria-pressed="true"]')
                    .evaluate((e) => getComputedStyle(e).backgroundColor);
            const trackFill = () =>
                page.locator('.view-switch').evaluate((e) => getComputedStyle(e).backgroundColor);
            await expect(paper).toHaveAttribute('aria-pressed', 'true');
            await expect.poll(activeFill).not.toBe(await trackFill());
            const canvas = page.getByRole('region', { name: 'Scrollable document canvas' });
            const toolbar = page.getByRole('group', { name: 'Document formatting controls' });
            const chrome = async () => ({
                toolbar: await toolbar.evaluate((el) => {
                    const style = getComputedStyle(el);
                    return [
                        el.getBoundingClientRect().width,
                        style.backgroundColor,
                        style.borderRadius,
                        style.borderBottomWidth,
                        style.borderTopWidth,
                    ];
                }),
                stage: await canvas.evaluate((el) => getComputedStyle(el).backgroundColor),
                sheet: await editor.evaluate((el) => {
                    const style = getComputedStyle(el);
                    return [
                        style.backgroundColor,
                        style.marginTop,
                        style.paddingLeft,
                        style.paddingTop,
                        style.borderTopWidth,
                        style.borderRadius,
                    ];
                }),
            });
            const paperChrome = await chrome();
            await wide.click();
            await expect(wide).toHaveAttribute('aria-pressed', 'true');
            await expect(paper).toHaveAttribute('aria-pressed', 'false');
            await expect.poll(activeFill).not.toBe(await trackFill());
            expect(await chrome()).toEqual(paperChrome);
            await paper.click();
            await expect(paper).toHaveAttribute('aria-pressed', 'true');
            if (scheme === 'light')
                lightBackground = await root.evaluate((el) => getComputedStyle(el).backgroundColor);
            else
                await expect
                    .poll(() => root.evaluate((el) => getComputedStyle(el).backgroundColor))
                    .not.toBe(lightBackground);
            for (const width of [1440, 1280, 1152, 1024]) {
                await page.setViewportSize({ width, height: 900 });
                const compact = width >= 1280;
                await expect(root).toHaveCSS('display', compact ? 'grid' : 'flex');
                for (const open of [false, true]) {
                    if ((await outline.getAttribute('aria-expanded')) !== String(open))
                        await outline.click();
                    await expect(outline).toHaveAttribute('aria-expanded', String(open));
                    expect(
                        await page.locator('.editor-page').evaluate((el) => el.scrollWidth),
                    ).toBe(width);
                    const clipped = await page
                        .locator(
                            '.editor-toolbar-row button, .editor-controls button, .ql-toolbar button, .ql-toolbar .ql-picker-label',
                        )
                        .evaluateAll(
                            (items) =>
                                items.filter((item) => {
                                    const r = item.getBoundingClientRect();
                                    return r.width && (r.left < -1 || r.right > innerWidth + 1);
                                }).length,
                        );
                    expect(clipped).toBe(0);
                    const a = await share.boundingBox(),
                        b = await outline.boundingBox(),
                        t = await titleButton.boundingBox();
                    expect(t.width).toBeGreaterThan(70);
                    expect(a.x + a.width).toBeLessThanOrEqual(width + 1);
                    if (compact) {
                        expect(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))).toBeLessThan(
                            12,
                        );
                        expect(a.x + a.width).toBeLessThanOrEqual(b.x);
                        const actionGroup = await page.locator('.editor-actions').boundingBox();
                        expect(t.x + t.width).toBeLessThanOrEqual(actionGroup.x + 1);
                    } else {
                        expect(b.y).toBeGreaterThan(a.y + a.height / 2);
                    }
                    await expect(page.locator('.editor-footer')).not.toContainText(
                        'Esc to toolbar',
                    );
                    await expect(editor).toHaveAttribute('aria-keyshortcuts', 'Escape');
                    await expect(
                        page.getByRole('button', { name: 'Heading style', exact: true }),
                    ).toBeVisible();
                    await expect(editor).toContainText('Actual edit remains shared');
                }
            }
        }
        await page.setViewportSize({ width: 1280, height: 900 });
        const toolbar = page.getByRole('group', { name: 'Document formatting controls' });
        const bold = toolbar.getByRole('button', { name: /^Bold/ });
        const originalButtons = await toolbar.locator('button').count();
        const contentBeforeDisplay = await editor.innerHTML();
        const selectDisplay = async (label) => {
            await actions.click();
            await page.getByRole('menuitem', { name: 'Desktop toolbar display' }).click();
            await page.getByRole('menuitemradio', { name: label, exact: true }).click();
        };
        await selectDisplay('Icon and text');
        await expect(bold.locator('svg')).toBeVisible();
        await expect
            .poll(() => bold.evaluate((el) => getComputedStyle(el, '::after').content))
            .toBe('"Bold"');
        await selectDisplay('Text only');
        await expect(bold.locator('svg')).toBeHidden();
        await expect
            .poll(() => bold.evaluate((el) => getComputedStyle(el, '::after').content))
            .toBe('"Bold"');
        expect(await toolbar.locator('button').count()).toBe(originalButtons);
        expect(await editor.innerHTML()).toBe(contentBeforeDisplay);
        expect(
            await page.evaluate(() => localStorage.getItem('collab_docs_editor_toolbar_display')),
        ).toBe('text');
        // Text presentation must still invoke the genuine Quill formatting command.
        await editor.press('Control+End');
        await editor.press('Shift+Home');
        await bold.click();
        await expect(editor.locator('strong')).toHaveText(
            'Actual edit remains shared under compact chrome.',
        );
        await bold.click();
        await expect(editor.locator('strong')).toHaveCount(0);
        expect(await editor.innerHTML()).toBe(contentBeforeDisplay);
        for (const width of [1280, 1024, 768, 641]) {
            await page.setViewportSize({ width, height: 900 });
            expect(
                await toolbar.locator('button, .ql-picker-label').evaluateAll(
                    (items) =>
                        items.filter((item) => {
                            const r = item.getBoundingClientRect();
                            return r.width && (r.left < -1 || r.right > innerWidth + 1);
                        }).length,
                ),
            ).toBe(0);
        }
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(bold.locator('svg')).toBeVisible();
        expect((await bold.boundingBox()).width).toBeGreaterThanOrEqual(44);
        await page.setViewportSize({ width: 1280, height: 900 });
        await selectDisplay('Icon only');
        await expect(bold.locator('svg')).toBeVisible();
        await expect
            .poll(() => bold.evaluate((el) => getComputedStyle(el, '::after').content))
            .toBe('none');
        await share.focus();
        await page.keyboard.press('Tab');
        await expect(outline).toBeFocused();
        await editor.click();
        await editor.press('Escape');
        await expect(outline).toBeFocused();
        await titleButton.click();
        await expect(page.locator('.doc-title-input')).toHaveValue(title);
        await page.locator('.doc-title-input').press('Escape');
        await expect(titleButton).toHaveText(title);
        await page.getByRole('button', { name: 'Toggle Collab AI Assistant' }).click();
        await expect(
            page.getByRole('region', { name: 'Floating Collab AI Assistant' }),
        ).toBeVisible();
        await page.getByRole('button', { name: 'Close', exact: true }).click();
        await expect
            .poll(() => persistedText(id), { timeout: 20000 })
            .toContain('Actual edit remains shared');
    } finally {
        await owner.close();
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
        await expect(button).toHaveAttribute('data-theme', 'filled_black');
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
        await expect(button).toHaveAttribute('data-theme', 'outline');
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
        let page;
        let settledNavigationId = 0;
        // Native fragments can update the URL before Angular's deferred popstate
        // synchronization and smooth scrolling have completed. Require both the
        // matching history entry and three stable destination frames before
        // chaining another navigation. No page-side scroll or arbitrary sleep.
        const settleDestination = async (target, historyChanged = true) => {
            if (historyChanged) {
                await expect
                    .poll(() => page.evaluate(() => history.state?.navigationId ?? 0))
                    .toBeGreaterThan(settledNavigationId);
            }
            await expect
                .poll(() =>
                    page.evaluate(async (target) => {
                        const distances = [];
                        for (let i = 0; i < 3; i++) {
                            await new Promise(requestAnimationFrame);
                            distances.push(
                                typeof target === 'number'
                                    ? scrollY - target
                                    : document.querySelector(target).getBoundingClientRect().top,
                            );
                        }
                        return {
                            destinationReached: distances.every(
                                (distance) => Math.abs(distance) < 3,
                            ),
                            stable: Math.max(...distances) - Math.min(...distances) <= 1,
                        };
                    }, target),
                )
                .toEqual({ destinationReached: true, stable: true });
            settledNavigationId = await page.evaluate(() => history.state?.navigationId ?? 0);
        };
        for (const size of [
            { width: 1440, height: 900 },
            { width: 1280, height: 720 },
        ]) {
            // A new ordinary guest page per viewport isolates browser history
            // from earlier chapter entries measured under another viewport size.
            await page?.close();
            page = await context.newPage();
            settledNavigationId = 0;
            await page.setViewportSize(size);
            await page.goto(FRONT + '/login');
            await expect(page.getByRole('link', { name: 'Explore the notebook' })).toBeVisible();
            // The fixture blocks external GIS: verify the taller retry state too.
            await expect(page.getByRole('button', { name: 'Retry Google sign-in' })).toBeVisible();
            await page.locator('app-splash-screen').waitFor({ state: 'detached' });
            await settleDestination(0);
            // The entrance must be an actual finite browser animation and never
            // alter layout or replay at each chapter. Verify its real keyframes.
            await expect(page.locator('.landing')).toHaveClass(/arrived/);
            const entrance = await page.locator('#hero-title').evaluate((el) => {
                const animation = el
                    .getAnimations()
                    .find(
                        (a) =>
                            a instanceof CSSAnimation && a.animationName.endsWith('landing-arrive'),
                    );
                return (
                    animation && {
                        duration: Number(animation.effect.getTiming().duration),
                        frames: animation.effect
                            .getKeyframes()
                            .map(({ transform, filter, opacity }) => ({
                                transform,
                                filter,
                                opacity,
                            })),
                    }
                );
            });
            expect(entrance?.duration).toBeGreaterThan(0);
            expect(entrance?.frames[0].filter).toContain('blur(3px)');
            expect(entrance?.frames[0].transform).toContain('-14px');
            expect(Number(entrance?.frames[0].opacity)).toBeGreaterThan(0);
            expect(entrance?.frames.at(-1).filter).toContain('blur(0px)');
            expect(Number(entrance?.frames.at(-1).opacity)).toBe(1);
            const rail = await page.locator('.masthead').boundingBox();
            expect(rail.y).toBeGreaterThanOrEqual(20);
            expect(rail.y).toBeLessThanOrEqual(32);
            expect(
                await page
                    .locator('.masthead-shell')
                    .evaluate((el) => getComputedStyle(el, '::before').backdropFilter),
            ).toContain('blur(');
            const plainNavigation = await page.locator('.chapter-navigation a').allTextContents();
            expect(plainNavigation.map((text) => text.trim())).toEqual([
                'Playground',
                'Workspace',
                'Questions',
            ]);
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
            await expect(page.getByRole('link', { name: 'CollabDocs home' })).toHaveAttribute(
                'aria-current',
                'location',
            );
            const navbarSignIn = page.getByRole('link', { name: 'Sign in', exact: true });
            await expect(navbarSignIn).toBeInViewport();
            await expect(navbarSignIn).toHaveAttribute('href', '/sign-in');
            await expect(page.getByRole('button', { name: 'Sections' })).toBeHidden();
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
            await settleDestination(0, false);
            await page.getByRole('link', { name: 'Explore the notebook' }).press('Enter');
            await expect(page).toHaveURL(/#playground$/);
            await expect
                .poll(() =>
                    page
                        .locator('#playground')
                        .evaluate((e) => Math.abs(e.getBoundingClientRect().top)),
                )
                .toBeLessThan(3);
            await settleDestination('#playground');
            await expect(
                page.getByRole('link', { name: 'Playground', exact: true }),
            ).toHaveAttribute('aria-current', 'location');
            await page.goBack();
            await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
            await settleDestination(0);
            await page.getByRole('link', { name: 'Explore the notebook' }).press('Enter');
            await expect(page).toHaveURL(/#playground$/);
            await expect
                .poll(() =>
                    page
                        .locator('#playground')
                        .evaluate((e) => Math.abs(e.getBoundingClientRect().top)),
                )
                .toBeLessThan(3);
            await settleDestination('#playground');
            const continuation = page.getByRole('link', {
                name: 'Explore the workspace',
                exact: true,
            });
            await expect(continuation).toBeInViewport();
            await continuation.press('Enter');
            await expect(page).toHaveURL(/#workspace$/);
            await expect
                .poll(() =>
                    page
                        .locator('#workspace')
                        .evaluate((e) => Math.abs(e.getBoundingClientRect().top)),
                )
                .toBeLessThan(3);
            await settleDestination('#workspace');
            await expect(
                page.getByRole('link', { name: 'Workspace', exact: true }),
            ).toHaveAttribute('aria-current', 'location');
            await page.goBack();
            await expect(page).toHaveURL(/#playground$/);
            await expect
                .poll(() =>
                    page
                        .locator('#playground')
                        .evaluate((e) => Math.abs(e.getBoundingClientRect().top)),
                )
                .toBeLessThan(3);
            await settleDestination('#playground');

            // A hash is a destination on entry, not a permanent scroll snap.
            // Follow a different chapter after a natural wheel offset, then
            // traverse real browser history and restore that exact prior offset.
            expect(await page.evaluate(() => history.scrollRestoration)).toBe('auto');
            const playgroundStart = await page.evaluate(() => scrollY);
            await page.mouse.move(35, size.height / 2);
            await page.mouse.wheel(0, 100);
            await settleDestination(playgroundStart + 100, false);
            const visitedOffset = await page.evaluate(() => scrollY);
            expect(Math.abs(visitedOffset - playgroundStart - 100)).toBeLessThanOrEqual(2);
            await page.getByRole('link', { name: 'Workspace', exact: true }).click();
            await expect(page).toHaveURL(/#workspace$/);
            await settleDestination('#workspace');
            await expect(
                page.getByRole('link', { name: 'Workspace', exact: true }),
            ).toHaveAttribute('aria-current', 'location');
            await page.goBack();
            await expect(page).toHaveURL(/#playground$/);
            await settleDestination(visitedOffset);
            expect(
                Math.abs((await page.evaluate(() => scrollY)) - visitedOffset),
            ).toBeLessThanOrEqual(2);
            await page.goForward();
            await expect(page).toHaveURL(/#workspace$/);
            await settleDestination('#workspace');

            await page.getByRole('link', { name: 'CollabDocs home' }).click();
            await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
            await settleDestination(0);
            await page.getByRole('link', { name: 'Workspace', exact: true }).click();
            await expect(page).toHaveURL(/#workspace$/);
            await expect
                .poll(() =>
                    page
                        .locator('#workspace')
                        .evaluate((e) => Math.abs(e.getBoundingClientRect().top)),
                )
                .toBeLessThan(3);
            await settleDestination('#workspace');
            const questionsLink = page.getByRole('link', { name: 'Questions & answers' });
            await expect(questionsLink).toBeInViewport();
            await questionsLink.press('Enter');
            await expect(page).toHaveURL(/#questions$/);
            const questions = page.locator('#questions');
            await expect
                .poll(() => questions.evaluate((el) => Math.abs(el.getBoundingClientRect().top)))
                .toBeLessThan(3);
            await settleDestination('#questions');
            await expect(
                page.getByRole('link', { name: 'Questions', exact: true }),
            ).toHaveAttribute('aria-current', 'location');
            const entries = questions.locator('details');
            await expect(entries).toHaveCount(4);
            await expect(entries.nth(0)).toHaveAttribute('open', '');
            const privacyQuestion = entries.nth(1).locator('summary');
            await privacyQuestion.focus();
            await expect(privacyQuestion).toBeFocused();
            expect(await privacyQuestion.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe(
                'solid',
            );
            await privacyQuestion.press('Enter');
            await expect(entries.nth(1)).toHaveAttribute('open', '');
            await expect(entries.nth(0)).not.toHaveAttribute('open', '');
            await expect(entries.nth(1).locator('.answer')).toContainText('stay in memory');
            await privacyQuestion.press('Space');
            await expect(entries.nth(1)).not.toHaveAttribute('open', '');
            await entries.nth(3).locator('summary').press('Enter');
            await expect(entries.nth(3)).toHaveAttribute('open', '');
            await expect(entries.nth(3).locator('.answer')).toContainText('Collab AI');
            // Even the longest answer fits a normal desktop chapter.
            expect(
                await questions.evaluate((el) => el.getBoundingClientRect().height),
            ).toBeLessThanOrEqual(size.height + 2);
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
                size.width,
            );
            const returnToSignIn = page.getByRole('link', { name: 'Back to sign in' });
            await expect(returnToSignIn).toHaveAttribute('href', '/login#top');
            await returnToSignIn.press('Enter');
            await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
            await settleDestination(0);
            // An independent prominent link leads to the existing single Google
            // widget/recovery group, rather than pretending to authenticate.
            await navbarSignIn.click();
            await expect(page).toHaveURL(/\/sign-in$/);
            await expect(
                page.getByRole('heading', { name: 'Sign in to CollabDocs' }),
            ).toBeVisible();
            await expect(page.locator('#hero-title')).toHaveCount(0);
            const signInArea = page.locator('#sign-in');
            await expect(signInArea).toBeFocused();
            await expect(signInArea).toBeInViewport();
            await expect(
                signInArea.getByRole('button', { name: 'Retry Google sign-in' }),
            ).toBeVisible();
            await expect(page.locator('#googleButtonContainer')).toHaveCount(1);
            await page.getByRole('link', { name: 'CollabDocs home' }).click();
            await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
            await settleDestination(0);
        }
        await page.emulateMedia({ reducedMotion: 'reduce' });
        expect(
            await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior),
        ).toBe('auto');
        expect(
            await page
                .locator('#hero-title')
                .evaluate((el) =>
                    el
                        .getAnimations()
                        .some(
                            (a) =>
                                a instanceof CSSAnimation &&
                                a.animationName.endsWith('landing-arrive'),
                        ),
                ),
        ).toBe(false);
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
        await page.goto(FRONT + '/login#questions');
        await page.locator('app-splash-screen').waitFor({ state: 'detached' });
        const mobileQuestions = page.locator('#questions details');
        await mobileQuestions.nth(2).locator('summary').click();
        await expect(mobileQuestions.nth(2)).toHaveAttribute('open', '');
        await expect(mobileQuestions.nth(0)).not.toHaveAttribute('open', '');
        await page.emulateMedia({ reducedMotion: 'reduce' });
        expect(
            await mobileQuestions
                .nth(2)
                .evaluate((el) => getComputedStyle(el, '::details-content').transitionDuration),
        ).toBe('0s');
        await page.addStyleTag({ content: 'html { font-size: 125% !important; }' });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    } finally {
        await context.close();
    }
});

test('paper fold moves on request, stops at rest and respects reduced motion', async ({
    browser,
}) => {
    const context = await isolated(browser, {
        reducedMotion: 'no-preference',
        colorScheme: 'light',
    });
    try {
        const page = await context.newPage();
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(FRONT + '/login');
        await expect(page.locator('.landing')).not.toHaveClass(/night/);
        const figure = page.locator('app-fold-plate figure');
        const leaf = figure.locator('[data-sheet="0"]');
        const drift = leaf.locator('.page-drift');
        await expect(figure.getByRole('slider')).toHaveCount(0);
        await page.locator('app-splash-screen').waitFor({ state: 'detached' });
        await page.mouse.move(8, 8);
        const pause = figure.getByRole('button', { name: 'Pause page motion' });
        const openPose = await leaf.getAttribute('transform');
        const transform = () => drift.evaluate((e) => getComputedStyle(e).transform);
        const start = await transform();
        await expect.poll(transform).not.toBe(start);
        await expect(drift).toHaveCSS('animation-play-state', 'running');

        const stillAcrossFrames = () =>
            drift.evaluate(async (e) => {
                const frames = [];
                for (let i = 0; i < 6; i++) {
                    await new Promise(requestAnimationFrame);
                    frames.push(getComputedStyle(e).transform);
                }
                return new Set(frames).size;
            });
        await pause.press('Enter');
        await expect(figure.getByRole('button', { name: 'Resume page motion' })).toBeFocused();
        await expect(drift).toHaveCSS('animation-play-state', 'paused');
        expect(await stillAcrossFrames()).toBe(1);
        await figure.getByRole('button', { name: 'Resume page motion' }).press('Space');
        await expect(drift).toHaveCSS('animation-play-state', 'running');
        const resumed = await transform();
        await expect.poll(transform).not.toBe(resumed);

        const word = figure.getByRole('textbox', { name: 'Your proposed word' });
        await word.focus();
        await expect(drift).toHaveCSS('animation-play-state', 'paused');
        expect(await stillAcrossFrames()).toBe(1);
        await word.fill('quiet');
        expect(await stillAcrossFrames()).toBe(1);
        await expect(word).toHaveValue('quiet');

        // A reduced-motion change during an ordinary manual fold settles
        // directly to its destination, while normal motion draws real poses.
        await figure.getByRole('button', { name: 'Close the paper fold' }).click();
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await expect(figure.getByRole('button', { name: 'Open the paper fold' })).toBeVisible();
        await expect(drift).toHaveCSS('animation-name', 'none');
        await expect(figure.getByRole('button', { name: 'Pause page motion' })).toBeHidden();
        await expect.poll(() => leaf.getAttribute('transform')).not.toBe(openPose);
        await expect
            .poll(() =>
                leaf.evaluate(async (e) => {
                    const poses = [];
                    for (let i = 0; i < 6; i++) {
                        await new Promise(requestAnimationFrame);
                        poses.push(e.getAttribute('transform'));
                    }
                    return new Set(poses).size;
                }),
            )
            .toBe(1);
        const closedPose = await leaf.getAttribute('transform');
        expect(await stillAcrossFrames()).toBe(1);
        await figure.getByRole('button', { name: 'Open the paper fold' }).press('Space');
        await expect(figure.getByRole('button', { name: 'Close the paper fold' })).toBeVisible();
        await expect.poll(() => leaf.getAttribute('transform')).toBe(openPose);
        expect(await stillAcrossFrames()).toBe(1);

        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await expect(figure.getByRole('button', { name: 'Pause page motion' })).toBeVisible();
        // Observe the same real SVG attribute used for the manual fold; the
        // automatic CSS drift never replaces either leaf's actual geometry.
        await leaf.evaluate((el) => {
            const samples = new Set([el.getAttribute('transform')]);
            const watch = new MutationObserver(() => samples.add(el.getAttribute('transform')));
            watch.observe(el, { attributes: true, attributeFilter: ['transform'] });
            window.__readFoldFrames = () => {
                watch.disconnect();
                return samples.size;
            };
        });
        await figure.getByRole('button', { name: 'Close the paper fold' }).press('Enter');
        await expect.poll(() => leaf.getAttribute('transform')).toBe(closedPose);
        expect(await page.evaluate(() => window.__readFoldFrames())).toBeGreaterThan(2);
        await figure.getByRole('button', { name: 'Open the paper fold' }).press('Space');
        await expect.poll(() => leaf.getAttribute('transform')).toBe(openPose);
        await word.focus();
        await expect(word).toHaveValue('quiet');
        await figure.getByRole('button', { name: 'Merge two edits' }).click();
        await expect(figure.getByRole('button', { name: 'Two edits merged' })).toBeDisabled();
        await expect(drift).toHaveCSS('animation-name', 'none');
        await expect(figure.locator('.front-copy')).toContainText('quiet');
        await expect.poll(() => leaf.getAttribute('transform')).toBe(closedPose);
        expect(await stillAcrossFrames()).toBe(1);

        // The mobile proposal is a real textbox, not a miniature moving hit area.
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.reload();
        await expect(page.locator('.landing')).toHaveClass(/night/);
        await page.locator('app-splash-screen').waitFor({ state: 'detached' });
        await page.mouse.move(8, 8);
        const darkStart = await transform();
        await expect.poll(transform).not.toBe(darkStart);
        await expect(drift).toHaveCSS('animation-play-state', 'running');

        await page.setViewportSize({ width: 390, height: 844 });
        await page.reload();
        await page.locator('app-splash-screen').waitFor({ state: 'detached' });
        await page.mouse.move(8, 8);
        await expect(figure.getByRole('slider')).toHaveCount(0);
        await expect(figure.getByRole('button', { name: 'Pause page motion' })).toBeVisible();
        const mobileStart = await transform();
        await expect.poll(transform).not.toBe(mobileStart);
        const mobileWord = figure.getByRole('textbox', { name: 'Your proposed word' });
        await mobileWord.focus();
        await expect(drift).toHaveCSS('animation-play-state', 'paused');
        expect(await stillAcrossFrames()).toBe(1);
        await mobileWord.fill('calm');
        await expect(mobileWord).toHaveValue('calm');
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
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
        const figure = page.locator('app-fold-plate figure');
        await expect(figure.getByRole('slider')).toHaveCount(0);
        await figure.getByRole('button', { name: 'Pause page motion' }).press('Enter');
        await expect(figure.getByRole('button', { name: 'Resume page motion' })).toBeFocused();
        await expect(figure.locator('.page-drift').first()).toHaveCSS(
            'animation-play-state',
            'paused',
        );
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
                mode === 'dark' ? /night/ : /^landing(?: arrived)?$/,
            );
            const { textPairs, surfaces, inkSurfaces, presence } =
                await page.evaluate(inspectStudioPalette);
            for (const { ink, ratio } of textPairs)
                expect(ratio, mode + ' ' + ink).toBeGreaterThanOrEqual(4.5);
            for (const color of surfaces)
                expect(
                    Math.max(...color) - Math.min(...color),
                    mode + ' graphite surface must remain achromatic',
                ).toBeLessThanOrEqual(2);
            for (const ratio of presence)
                expect(ratio, mode + ' presence marker').toBeGreaterThanOrEqual(3);
            if (mode === 'dark') {
                expect(inkSurfaces).toHaveLength(9);
                expect(inkSurfaces.map(({ selector }) => selector)).toContain('.product-guide');
                for (const { selector, color } of inkSurfaces) {
                    expect(
                        Math.max(...color) - Math.min(...color),
                        selector + ' neutral ink',
                    ).toBeLessThanOrEqual(2);
                    expect(Math.max(...color), selector + ' low luminance').toBeLessThanOrEqual(64);
                }
            }
        }
        const tabs = page.getByRole('tablist', { name: 'Explore the workspace' });
        const write = tabs.getByRole('tab', { name: /Write together/ });
        const access = tabs.getByRole('tab', { name: /Choose who edits/ });
        await write.focus();
        await write.press('ArrowDown');
        await expect(access).toBeFocused();
        await expect(access).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByRole('tabpanel', { name: /Choose who edits/ })).toBeVisible();
        await access.press('ArrowUp');
        await expect(write).toBeFocused();
        await expect(page.locator('#workspace-panel-access')).toBeHidden();
    } finally {
        await context.close();
    }
});

// Retain the required browser manifest identity; this is the expanded original journey.
test('dark workspace feature deck preserves readable chapters and authentic local notebook interaction', async ({
    browser,
}) => {
    test.setTimeout(120000);
    const context = await isolated(browser, {
        colorScheme: 'dark',
        reducedMotion: 'reduce',
        hasTouch: true,
    });
    try {
        const page = await context.newPage();
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(FRONT + '/login');
        await page.locator('app-splash-screen').waitFor({ state: 'detached' });
        const tabs = page.getByRole('tablist', { name: 'Explore the workspace' }).getByRole('tab');
        const write = page.locator('#workspace-panel-write');
        const access = page.locator('#workspace-panel-access');
        const thread = page.locator('#workspace-panel-return');
        const panels = [write, access, thread];
        await expect(tabs).toHaveCount(3);
        await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
        await expect(write.locator('.sync-result')).toContainText('Two independent revisions');

        for (const theme of ['light', 'dark']) {
            await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
            await expect(page.locator('.landing')).toHaveClass(
                theme === 'dark' ? /night/ : /^landing(?: arrived)?$/,
            );
            const featureContrast = await page.evaluate(() => {
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = 1;
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                const luminance = (color) => {
                    ctx.clearRect(0, 0, 1, 1);
                    ctx.fillStyle = color;
                    ctx.fillRect(0, 0, 1, 1);
                    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
                    if (a !== 255) throw Error('Expected opaque contrast reference: ' + color);
                    return [r, g, b]
                        .map((v) => v / 255)
                        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
                        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
                };
                return [
                    ['.topic-tab[aria-selected="false"] .topic-title', '.landing'],
                    ['.stage-head h3', '.feature-stage'],
                    ['.write-pane .visual-kicker', '.feature-stage'],
                    ['.sync-draft strong', '.sync-draft'],
                    ['.peer-draft strong', '.peer-draft'],
                    ['.permission-header', '.permission-document'],
                    ['.permission-document textarea', '.permission-document textarea'],
                    ['.record-info label', '.document-record'],
                    ['.record-info input', '.record-info input'],
                ].map(([ink, background]) => {
                    const text = luminance(getComputedStyle(document.querySelector(ink)).color);
                    const panel = getComputedStyle(document.querySelector(background));
                    const colors = panel.backgroundImage.match(
                        /rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\)/g,
                    ) ?? [panel.backgroundColor];
                    return {
                        ink,
                        ratio: Math.min(
                            ...colors.map((color) => {
                                const l = luminance(color);
                                return (Math.max(text, l) + 0.05) / (Math.min(text, l) + 0.05);
                            }),
                        ),
                    };
                });
            });
            for (const { ink, ratio } of featureContrast)
                expect(ratio, theme + ' ' + ink).toBeGreaterThanOrEqual(4.5);
            for (const { width, height } of [
                { width: 1363, height: 936 },
                { width: 1440, height: 900 },
                { width: 1280, height: 720 },
                { width: 390, height: 844 },
                { width: 320, height: 720 },
            ]) {
                await page.setViewportSize({ width, height });
                let reference;
                for (let i = 0; i < panels.length; i++) {
                    await tabs.nth(i).click();
                    await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true');
                    await expect(panels[i]).toBeVisible();
                    for (let j = 0; j < panels.length; j++)
                        if (j !== i) {
                            await expect(panels[j]).toBeHidden();
                            await expect(panels[j]).toHaveAttribute('inert', '');
                        }
                    const geometry = await page.evaluate(() => {
                        const box = (el) => {
                            const r = el.getBoundingClientRect();
                            return { x: r.x, y: r.y + scrollY, w: r.width, h: r.height };
                        };
                        return {
                            width: document.documentElement.scrollWidth,
                            chapter: document.querySelector('#workspace').getBoundingClientRect()
                                .height,
                            stage: box(document.querySelector('.feature-stage')),
                            tabs: [...document.querySelectorAll('.topic-tab')].map(box),
                        };
                    });
                    expect(geometry.width).toBe(width);
                    expect(geometry.stage.x).toBeGreaterThanOrEqual(0);
                    expect(geometry.stage.x + geometry.stage.w).toBeLessThanOrEqual(width + 1);
                    for (const tab of geometry.tabs) {
                        expect(tab.h).toBeGreaterThanOrEqual(44);
                        expect(tab.x).toBeGreaterThanOrEqual(0);
                        expect(tab.x + tab.w).toBeLessThanOrEqual(width + 1);
                    }
                    if (width >= 960) {
                        expect(Math.abs(geometry.chapter - height)).toBeLessThanOrEqual(2);
                        expect(geometry.tabs[0].x + geometry.tabs[0].w).toBeLessThan(
                            geometry.stage.x,
                        );
                        if (reference) {
                            expect(geometry.stage.w).toBe(reference.stage.w);
                            expect(
                                Math.abs(geometry.stage.h - reference.stage.h),
                            ).toBeLessThanOrEqual(2);
                            for (let j = 0; j < 3; j++)
                                expect(geometry.tabs[j].y).toBeCloseTo(reference.tabs[j].y, 0);
                        } else reference = geometry;
                    } else {
                        expect(geometry.tabs[1].y).toBeGreaterThan(geometry.tabs[0].y);
                        expect(geometry.tabs[2].y).toBeGreaterThan(geometry.tabs[1].y);
                    }
                }
            }
        }
        // Original disclosure flow, now expressed through native tab buttons:
        // keyboard/phone activation is exclusive in both themes.
        await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
        await tabs.nth(0).focus();
        await tabs.nth(0).press('ArrowDown');
        await expect(access).toBeVisible();
        await expect(write).toBeHidden();
        await tabs.nth(1).press('ArrowUp');
        await expect(write).toBeVisible();
        await expect(access).toBeHidden();
        await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
        await expect(page.locator('.landing')).toHaveClass(/night/);
        await page.setViewportSize({ width: 1440, height: 900 });
        await tabs.nth(0).focus();
        await tabs.nth(0).press('ArrowDown');
        await expect(tabs.nth(1)).toBeFocused();
        await expect(access).toBeVisible();
        const sample = access.getByRole('textbox', { name: 'Sample document text' });
        await expect(sample).toBeEditable();
        await access.getByRole('radio', { name: 'Editor' }).check();
        await sample.fill('A local role exercise.');
        await access.getByRole('radio', { name: 'Viewer' }).check();
        await expect(sample).not.toBeEditable();
        await expect(sample).toHaveValue('A local role exercise.');
        await expect(access.locator('.role-description')).toContainText('without editing');
        await access.getByRole('radio', { name: 'Owner' }).check();
        await expect(sample).toBeEditable();
        await expect(access.locator('.role-description')).toContainText('manage access');

        await tabs.nth(2).tap();
        await expect(thread).toBeVisible();
        const name = thread.getByRole('textbox', { name: 'Name your notebook' });
        await name.fill('Field research');
        await expect(page.getByRole('textbox', { name: 'Name your draft' })).toHaveValue(
            'Field research',
        );
        await expect(thread.locator('.record-status')).toContainText('never saved');
        await thread.getByRole('link', { name: 'Open this notebook' }).tap();
        await expect(page).toHaveURL(/#playground$/);
        await expect(page.getByRole('textbox', { name: 'Sample document' })).toBeVisible();
        await expect(thread.locator('.record-status')).toContainText('Notebook open');
        await expect(page.getByRole('textbox', { name: 'Name your draft' })).toHaveValue(
            'Field research',
        );
        await tabs.nth(0).focus();
        await tabs.nth(0).press('Space');
        await expect(write).toBeVisible();
        await expect(thread).toBeHidden();
        await write.getByRole('link', { name: 'Open the local notebook' }).tap();
        await expect(page).toHaveURL(/#playground$/);
        await expect(page.getByRole('textbox', { name: 'Sample document' })).toBeVisible();
        await page.getByRole('textbox', { name: 'Your proposed word' }).fill('quiet');
        await tabs.nth(0).click();
        await write.getByRole('button', { name: 'Merge these revisions' }).click();
        await expect(page.getByRole('textbox', { name: 'Sample document' })).toContainText(
            'Meet at the quiet station at dawn.',
        );
        await expect(write.locator('.sync-proof-sheet')).toContainText(
            'Meet at the quiet station at dawn.',
        );
        await expect(write.locator('.sync-result')).toContainText('Merged in your notebook');
        await expect(write.getByRole('button', { name: 'Revisions merged' })).toBeDisabled();
        await expect(page.getByRole('button', { name: 'Two edits merged' })).toBeDisabled();
        await tabs.nth(2).click();
        await expect(thread.locator('.record-status')).toContainText('Merged locally');
        for (const viewport of [
            { width: 1440, height: 900 },
            { width: 1280, height: 720 },
        ]) {
            await page.setViewportSize(viewport);
            const chapterHeight = await page
                .locator('#workspace')
                .evaluate((el) => el.getBoundingClientRect().height);
            expect(Math.abs(chapterHeight - viewport.height)).toBeLessThanOrEqual(2);
        }
        // Preserve the earlier hero-origin merge route as well as the new
        // workspace action, using a clean local reset and the same notebook.
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.getByRole('button', { name: 'Reset', exact: true }).click();
        await page.getByRole('textbox', { name: 'Your proposed word' }).fill('quiet');
        await page.getByRole('button', { name: 'Merge two edits', exact: true }).click();
        await expect(page.getByRole('textbox', { name: 'Sample document' })).toContainText(
            'Meet at the quiet station at dawn.',
        );
        await expect(write.locator('.sync-result')).toContainText('Merged in your notebook');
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

test('dedicated sign-in destination fits narrow and short windows in either theme', async ({
    browser,
}) => {
    for (const colorScheme of ['light', 'dark']) {
        const context = await isolated(browser, { colorScheme, reducedMotion: 'reduce' });
        try {
            const page = await context.newPage();
            for (const size of [
                { width: 320, height: 720 },
                { width: 667, height: 375 },
            ]) {
                await page.setViewportSize(size);
                await page.goto(FRONT + '/sign-in');
                await page.locator('app-splash-screen').waitFor({ state: 'detached' });
                await expect(
                    page.getByRole('heading', { name: 'Sign in to CollabDocs' }),
                ).toBeVisible();
                await expect(page.locator('#sign-in')).toBeFocused();
                await expect(page.locator('#googleButtonContainer')).toHaveCount(1);
                const retry = page.getByRole('button', { name: 'Retry Google sign-in' });
                await expect(retry).toBeVisible();
                await expect(retry).toBeInViewport({ ratio: 1 });
                expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
                    size.width,
                );
                await expect(page.getByRole('link', { name: 'CollabDocs home' })).toBeInViewport();
            }
        } finally {
            await context.close();
        }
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
        // Compact mobile navbar keeps sign-in outside the dropdown, while
        // keyboard, touch and native anchor navigation remain available.
        const sections = page.getByRole('button', { name: 'Sections' });
        const mobileMenu = page.getByRole('menu', { name: 'Sections' });
        const signIn = page.getByRole('link', { name: 'Sign in', exact: true });
        for (const width of [320, 390]) {
            await page.setViewportSize({ width, height: 844 });
            await expect(sections).toBeInViewport();
            await expect(signIn).toBeInViewport();
            await expect(page.getByRole('link', { name: 'Playground', exact: true })).toBeHidden();
            for (const control of [sections, signIn, trigger]) {
                const bounds = await control.boundingBox();
                expect(bounds.width).toBeGreaterThanOrEqual(44);
                expect(bounds.height).toBeGreaterThanOrEqual(44);
            }
            await sections.press('Enter');
            await expect(mobileMenu.getByRole('menuitem', { name: 'Playground' })).toBeFocused();
            await page.keyboard.press('Escape');
            await expect(mobileMenu).toBeHidden();
            await expect(sections).toBeFocused();
            await sections.tap();
            await expect(mobileMenu.getByRole('menuitem', { name: 'Questions' })).toHaveAttribute(
                'href',
                '/login#questions',
            );
            await mobileMenu.getByRole('menuitem', { name: 'Questions' }).tap();
            await expect(page).toHaveURL(/#questions$/);
            await expect(mobileMenu).toBeHidden();
            await signIn.tap();
            await expect(page).toHaveURL(/\/sign-in$/);
            await expect(
                page.getByRole('heading', { name: 'Sign in to CollabDocs' }),
            ).toBeVisible();
            await expect(page.locator('#hero-title')).toHaveCount(0);
            await expect(page.locator('#sign-in')).toBeFocused();
            await expect(page.locator('#sign-in')).toBeInViewport();
            await expect(page.locator('#googleButtonContainer')).toHaveCount(1);
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
            await page.getByRole('link', { name: 'CollabDocs home' }).tap();
            await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
        }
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
        await page.getByRole('button', { name: 'Merge two edits' }).focus();
        await page.keyboard.press('Tab');
        const openFold = page.getByRole('button', { name: 'Open the paper fold' });
        await expect(openFold).toBeFocused();
        expect(
            await openFold.evaluate(
                (e) => e.matches(':focus-visible') && getComputedStyle(e).outlineStyle !== 'none',
            ),
        ).toBe(true);
        await page.keyboard.press('Enter');
        await expect(page.getByRole('button', { name: 'Close the paper fold' })).toBeFocused();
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
        const tabs = page.getByRole('tablist', { name: 'Explore the workspace' }).getByRole('tab');
        const first = tabs.nth(0),
            second = tabs.nth(1);
        await first.focus();
        await first.press('ArrowDown');
        await expect(second).toHaveAttribute('aria-selected', 'true');
        await expect(first).toHaveAttribute('aria-selected', 'false');
        await expect(second).toBeFocused();
        const access = page.locator('#workspace-panel-access');
        await expect(access).toBeVisible();
        await expect
            .poll(() => page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches))
            .toBe(true);
        const reduced = await access.evaluate((e) => getComputedStyle(e).animationDuration);
        expect(reduced).toBe('0s');
        expect(
            await access.evaluate((e) => e.getAnimations().some((a) => a instanceof CSSAnimation)),
        ).toBe(false);
        await second.press('Home');
        await expect(first).toBeFocused();
        await expect(first).toHaveAttribute('aria-selected', 'true');
        await expect(access).toBeHidden();
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        // Media emulation and Angular's signal-driven hidden attribute update
        // are separate from keyboard input. Verify both before reading styles.
        await expect
            .poll(() =>
                page.evaluate(() => matchMedia('(prefers-reduced-motion: no-preference)').matches),
            )
            .toBe(true);
        await first.press('ArrowDown');
        await expect(second).toHaveAttribute('aria-selected', 'true');
        await expect(first).toHaveAttribute('aria-selected', 'false');
        await expect(second).toBeFocused();
        await expect(access).toBeVisible();
        const motion = await access.evaluate((e) => getComputedStyle(e).animationDuration);
        expect(motion.split(', ').some((x) => parseFloat(x) > 0)).toBe(true);
        // The fill-both entrance animation remains observable even after it
        // finishes; require an actual browser CSSAnimation, not only a rule.
        expect(
            await access.evaluate((e) =>
                e
                    .getAnimations()
                    .some(
                        (a) =>
                            a instanceof CSSAnimation &&
                            a.animationName.endsWith('stage-enter') &&
                            a.effect?.target === e &&
                            Number(a.effect.getTiming().duration) > 0,
                    ),
            ),
        ).toBe(true);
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
            // Install observation before input, but time the same 950ms
            // interval from the actual trusted click, not Playwright scheduling.
            // The capture-phase baseline precedes the editor activation handler.
            await page.evaluate(() => {
                const setup = performance.now();
                const frames = [];
                let clickedAt;
                let trusted = false;
                const sampleFrame = () => {
                    const frame = document.querySelector('.demo-frame').getBoundingClientRect();
                    frames.push({
                        t: performance.now(),
                        scrollY,
                        frameTop: frame.top + scrollY,
                        frameHeight: frame.height,
                        workspaceTop:
                            document.querySelector('#workspace').getBoundingClientRect().top +
                            scrollY,
                    });
                };
                window.__guestAnchorTrace = new Promise((resolve) => {
                    document.querySelector('.demo-link').addEventListener(
                        'click',
                        (event) => {
                            clickedAt = performance.now();
                            trusted = event.isTrusted;
                            sampleFrame();
                        },
                        { capture: true, once: true },
                    );
                    const observe = () => {
                        sampleFrame();
                        if (clickedAt === undefined || performance.now() - clickedAt < 950) {
                            requestAnimationFrame(observe);
                        } else {
                            resolve({
                                positions: frames.filter((frame) => frame.t >= clickedAt),
                                preClickTimingPositions: frames.filter(
                                    (frame) => frame.t - setup <= 950,
                                ),
                                setupToClick: clickedAt - setup,
                                trusted,
                            });
                        }
                    };
                    requestAnimationFrame(observe);
                });
            });
            await page.getByRole('link', { name: 'Try the editor' }).click();
            const editor = page.getByRole('textbox', { name: 'Sample document' });
            await expect(editor).toBeVisible();
            const trace = await page.evaluate(() => window.__guestAnchorTrace);
            expect(trace.trusted).toBe(true);
            const positions = trace.positions;
            await test.info().attach('native-anchor-' + size.width, {
                contentType: 'application/json',
                body: JSON.stringify({
                    size,
                    setupToClickMs: trace.setupToClick,
                    preClickTimingDistinctPositions: new Set(
                        trace.preClickTimingPositions.map((p) => Math.round(p.scrollY)),
                    ).size,
                    clickAnchoredDistinctPositions: new Set(
                        positions.map((p) => Math.round(p.scrollY)),
                    ).size,
                }),
            });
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
                // Confirm the compositor has settled at the true scroll edge
                // before testing native wheel chaining, not just the assignment.
                await expect
                    .poll(() =>
                        scrollport.evaluate(async (e) => {
                            const distances = [];
                            for (let i = 0; i < 3; i++) {
                                await new Promise(requestAnimationFrame);
                                distances.push(e.scrollHeight - e.clientHeight - e.scrollTop);
                            }
                            return distances.every((distance) => Math.abs(distance) <= 1);
                        }),
                    )
                    .toBe(true);
                const r = await scrollport.boundingBox();
                await page.mouse.move(r.x + 20, r.y + 20);
                const edge = await scrollport.evaluate((e) => {
                    const bounds = e.getBoundingClientRect();
                    const hit = document.elementFromPoint(bounds.x + 20, bounds.y + 20);
                    return {
                        hitInsideScrollport: e.contains(hit),
                        scrollTop: e.scrollTop,
                        scrollHeight: e.scrollHeight,
                        clientHeight: e.clientHeight,
                        overscroll: getComputedStyle(e).overscrollBehaviorY,
                    };
                });
                expect(edge.hitInsideScrollport).toBe(true);
                expect(edge.overscroll).toBe('auto');
                const beforePulse = await page.evaluate(() => scrollY);
                await scrollport.evaluate((e) => {
                    window.__nativeWheelTrace = [];
                    window.addEventListener(
                        'wheel',
                        (event) => {
                            window.__nativeWheelTrace.push({
                                trusted: event.isTrusted,
                                deltaY: event.deltaY,
                                targetInside: e.contains(event.target),
                                top: e.scrollTop,
                                scrollY,
                            });
                        },
                        { capture: true, passive: true },
                    );
                });
                // Chromium can report the rounded DOM scrollTop at maximum
                // while its compositor is still one physical pixel shy.
                // A tiny native pulse reaches the physical edge without
                // manufacturing any material movement in the surrounding page.
                await page.mouse.wheel(0, 2);
                await expect
                    .poll(() =>
                        scrollport.evaluate(async (e) => {
                            const points = [];
                            for (let i = 0; i < 3; i++) {
                                await new Promise(requestAnimationFrame);
                                points.push({
                                    distance: e.scrollHeight - e.clientHeight - e.scrollTop,
                                    y: scrollY,
                                });
                            }
                            return points.every(
                                (point) => Math.abs(point.distance) <= 1 && point.y === points[0].y,
                            );
                        }),
                    )
                    .toBe(true);
                const before = await page.evaluate(() => scrollY);
                expect(Math.abs(before - beforePulse)).toBeLessThanOrEqual(2);
                await page.mouse.wheel(0, 200);
                try {
                    // Scroll chains to the surrounding page at the writing area's edge.
                    await expect
                        .poll(() => page.evaluate(() => scrollY))
                        .toBeGreaterThan(before + 100);
                } finally {
                    await test.info().attach('native-wheel-at-edge', {
                        contentType: 'application/json',
                        body: JSON.stringify({
                            edge,
                            beforePulse,
                            before,
                            after: await page.evaluate(() => ({
                                scrollY,
                                events: window.__nativeWheelTrace,
                            })),
                        }),
                    });
                }
            }
        }
    } finally {
        await context.close();
    }
});

test('profile keyboard editing retains validation, acknowledged identity and focus', async ({
    browser,
}) => {
    const context = await isolated(browser);
    try {
        await signIn(context, 'browser-owner-fixture');
        const page = await context.newPage();
        await page.goto(FRONT + '/profile');
        await expect(page.getByRole('heading', { name: 'Profile', exact: true })).toBeVisible();
        const edit = page.getByRole('button', { name: 'Edit display name' });
        const original = (await edit.locator('.name-text').textContent()).trim();
        await edit.focus();
        expect(await edit.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid');
        expect(await edit.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('0px');

        await page.keyboard.press('Space');
        const input = page.getByRole('textbox', { name: 'Display name' });
        await expect(input).toBeFocused();
        await input.fill('x');
        await input.press('Enter');
        await expect(page.locator('mat-error')).toContainText('at least 2 characters');
        await expect(input).toHaveValue('x');
        await input.press('Escape');
        await expect(edit).toBeFocused();
        await expect(edit.locator('.name-text')).toHaveText(original);

        await edit.click();
        await expect(input).toBeFocused();
        const next = 'Profile QA Native Save';
        await input.fill(next);
        await page.route(
            API + '/users/me',
            async (route) => {
                if (route.request().method() !== 'PATCH') return route.continue();
                await route.fulfill({
                    status: 503,
                    contentType: 'application/json',
                    body: JSON.stringify({ error: { message: 'Temporary profile failure' } }),
                });
            },
            { times: 1 },
        );
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(page.locator('.save-error')).toContainText('Temporary profile failure');
        await expect(input).toHaveValue(next);
        await input.press('Enter');
        await expect(edit.locator('.name-text')).toHaveText(next);
        await expect(edit).toBeFocused();
        await page.reload();
        await expect(edit.locator('.name-text')).toHaveText(next);

        await page.setViewportSize({ width: 320, height: 720 });
        await page.emulateMedia({ colorScheme: 'dark' });
        await edit.click();
        await input.fill(original);
        const save = page.getByRole('button', { name: 'Save', exact: true });
        await expect(save).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
        const box = await save.boundingBox();
        expect(box.height).toBeGreaterThanOrEqual(44);
        await save.click();
        await expect(edit.locator('.name-text')).toHaveText(original);
        await expect(edit).toBeFocused();
        for (const width of [390, 320]) {
            await page.setViewportSize({ width, height: 844 });
            const card = await page.locator('.profile-card').boundingBox();
            expect(card.x).toBe(16);
            expect(card.width).toBe(width - 32);
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        }
    } finally {
        await context.close();
    }
});

test('sign-out protects the workspace with an accessible progress cover until the request settles', async ({ browser }) => {
    const context = await isolated(browser, { reducedMotion: 'reduce' });
    let releaseRequest;
    const held = new Promise((resolve) => { releaseRequest = resolve; });
    let calls = 0;
    try {
        await signIn(context, 'browser-owner-fixture');
        const page = await dashboard(context);
        await page.route(API + '/auth/logout', async (route) => {
            calls++;
            await held;
            await route.continue();
        });
        await page.getByRole('button', { name: 'Account menu' }).click();
        await page.getByRole('menuitem', { name: 'Sign out' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Sign out', exact: true }).click();

        const cover = page.locator('.progress-cover [role=status]');
        await expect(cover).toContainText('Signing you out…');
        await expect(cover).toBeVisible();
        await expect(page.locator('.app-content')).toHaveAttribute('inert', '');
        await expect(page.locator('.progress-ring')).toHaveCSS('animation-name', 'none');
        await expect.poll(() => calls).toBe(1);

        releaseRequest();
        await expect(page).toHaveURL(/\/login(?:[?#].*)?$/);
        await expect(cover).toHaveCount(0);
        await expect(page.locator('.app-content')).not.toHaveAttribute('inert', '');
        expect(calls).toBe(1);
    } finally {
        releaseRequest();
        await context.close();
    }
});

test('home and notification loading and failure feedback use neutral colors in both themes', async ({ browser }) => {
    for (const colorScheme of ['light', 'dark']) {
        const owner = await isolated(browser, { colorScheme });
        const guest = await isolated(browser, { colorScheme });
        const releases = [];
        const hold = (page, url) => {
            let release;
            const pending = new Promise((resolve) => { release = resolve; });
            releases.push(release);
            return page.route(url, async (route) => {
                await pending;
                await route.continue();
            }, { times: 1 }).then(() => release);
        };
        const readFeedback = async (page) => {
            const loader = page.locator('.center-spinner mat-progress-spinner');
            await expect(loader).toBeVisible();
            const color = await loader.evaluate((el) => getComputedStyle(el).color);
            const stroke = await loader.locator('svg circle').first().evaluate((el) => getComputedStyle(el).stroke);
            expect(stroke).toBe(color);
            return color;
        };
        const asColor = (page, property) => page.evaluate((name) => {
            const val = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
            const sample = document.createElement('span');
            sample.style.color = val;
            document.body.append(sample);
            const color = getComputedStyle(sample).color;
            sample.remove();
            return color;
        }, property);
        try {
            const ownerToken = await signIn(owner, 'browser-owner-fixture');
            const guestToken = await signIn(guest, 'browser-editor-fixture');
            const title = 'Neutral feedback fixture ' + colorScheme;
            const doc = await owner.request.post(API + '/docs', {
                headers: { Authorization: 'Bearer ' + ownerToken },
                data: { title },
            });
            expect(doc.status()).toBe(201);
            const id = (await doc.json()).data.id;
            const request = await guest.request.post(API + '/share/request-access', {
                headers: { Authorization: 'Bearer ' + guestToken },
                data: { docId: id, permission: 'EDITOR' },
            });
            expect(request.ok()).toBe(true);

            const home = await owner.newPage();
            const finishHome = await hold(home, API + '/docs');
            await home.goto(FRONT + '/home');
            const homeColor = await readFeedback(home);
            expect(homeColor).toBe(await asColor(home, '--cd-ui-ink'));
            expect(await asColor(home, '--mat-sys-primary')).toBe(await asColor(home, '--cd-ui-accent'));
            finishHome();
            await expect(home.locator('.center-spinner')).toHaveCount(0);

            const inbox = await owner.newPage();
            const finishInbox = await hold(inbox, API + '/notifications');
            await inbox.goto(FRONT + '/notifications');
            const inboxColor = await readFeedback(inbox);
            expect(inboxColor).toBe(homeColor);
            expect(inboxColor).toBe(await asColor(inbox, '--cd-ui-ink'));
            finishInbox();
            const row = inbox.locator('.notification-item').filter({ hasText: title }).first();
            await expect(row).toBeVisible();
            const mark = row.getByRole('button', { name: 'Mark as read' });
            const localRead = new RegExp('^http://127\\.0\\.0\\.1:3000/api/v1/notifications/[^/]+/read$');
            await inbox.route(localRead, async (route) => {
                await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Temporary fixture notification failure' } }) });
            }, { times: 1 });
            await mark.click();
            const toast = inbox.locator('.error-snackbar');
            await expect(toast).toHaveCount(1);
            await expect(toast).toContainText('Temporary fixture notification failure');
            await expect(inbox.getByText('Something went wrong. Please try again.', { exact: true })).toHaveCount(0);
            const surface = toast.locator('.mat-mdc-snackbar-surface');
            expect(await surface.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(await asColor(inbox, '--cd-ui-surface'));
            const message = toast.getByText('Temporary fixture notification failure', { exact: true });
            expect(await message.evaluate((el) => getComputedStyle(el).color)).toBe(await asColor(inbox, '--cd-ui-ink'));
            await expect(mark).toBeEnabled();
            const dismiss = toast.getByRole('button', { name: 'Dismiss' });
            await dismiss.focus();
            await expect(dismiss).toBeFocused();
            await dismiss.press('Enter');
            await expect(toast).toHaveCount(0);
        } finally {
            for (const release of releases) release();
            await owner.close();
            await guest.close();
        }
    }
});

test('header icons and editor connection share prompt accessible tooltips without ripple', async ({ browser }) => {
    const context = await isolated(browser);
    try {
        await signIn(context, 'browser-owner-fixture');
        const page = await dashboard(context);
        await page.setViewportSize({ width: 1440, height: 900 });
        // The Material visual overlay is aria-hidden; its accessible description
        // is a separate CDK message referenced from the triggering control.
        const shownTooltip = (message) =>
            page.locator('.cdk-overlay-container .mat-mdc-tooltip.mat-mdc-tooltip-show').filter({ hasText: message });
        const bell = page.locator('a.notification-link');
        await expect(bell).toHaveAccessibleName(/^Notifications(?:, \d+ unread)?$/);
        await bell.hover();
        await expect(shownTooltip('Notifications')).toBeVisible({ timeout: 1200 });
        await page.mouse.down();
        await expect(bell.locator('.mat-ripple-element')).toHaveCount(0);
        await page.mouse.up();
        await expect(page).toHaveURL(/\/notifications(?:[?#].*)?$/);

        const profile = page.getByRole('button', { name: 'Account menu' });
        await profile.hover();
        await expect(shownTooltip('Profile')).toBeVisible({ timeout: 1200 });
        await expect(profile).toHaveAccessibleDescription('Profile');
        await page.mouse.down();
        await expect(profile.locator('.mat-ripple-element')).toHaveCount(0);
        await page.mouse.up();
        await expect(page.getByRole('menu')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(profile).toBeFocused();

        await page.goto(FRONT + '/home');
        const { editor } = await createBlank(page, 'Connection tooltip fixture');
        await expect(editor).toBeVisible();
        const connection = page.locator('.connection-indicator.status-connected');
        await expect(connection).toBeVisible();
        await connection.hover();
        const message = 'Live collaboration connected. This does not confirm that edits are saved.';
        await expect(shownTooltip(message)).toBeVisible({ timeout: 1200 });
        await page.mouse.move(0, 0);
        await connection.focus();
        await expect(connection).toBeFocused();
        await expect(connection).toHaveAttribute('aria-describedby', /\S+/);
        await expect(connection).toHaveAccessibleDescription(message);
    } finally {
        await context.close();
    }
});

test('Collab AI stays neutral and keyboard reachable from the floating dock to the drafting desk', async ({
    browser,
}, testInfo) => {
    const owner = await isolated(browser, { colorScheme: 'light', reducedMotion: 'reduce' });
    try {
        await signIn(owner, 'browser-owner-fixture');
        const page = await dashboard(owner);
        await page.setViewportSize({ width: 1440, height: 900 });
        const { editor, id } = await createBlank(page, 'Assistant visual review');
        await editor.pressSequentially('A synthetic document for reviewing the writing assistant.');
        await expect
            .poll(() => persistedText(id), { timeout: 20000 })
            .toContain('synthetic document');
        await page.getByRole('button', { name: 'Toggle Collab AI Assistant' }).click();
        const assistant = page.getByRole('region', { name: 'Floating Collab AI Assistant' });
        const capture = async (tab, name) => {
            if (process.env.COLLAB_AI_CAPTURE === '1') {
                await expect(tab.locator('app-splash-screen')).toHaveCount(0);
                await tab.screenshot({
                    path: testInfo.outputPath(name + '.png'),
                    animations: 'disabled',
                });
            }
        };
        // Compare actual computed material to the established component's
        // semantic theme token, not a screenshot pixel or duplicated colour.
        async function neutralSurface(locator, token, tolerance = 6) {
            const colors = await locator.evaluate((el, cssToken) => {
                const style = getComputedStyle(el);
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = 1;
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                const sample = (color) => {
                    ctx.clearRect(0, 0, 1, 1);
                    ctx.fillStyle = color;
                    ctx.fillRect(0, 0, 1, 1);
                    return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
                };
                return {
                    actual: sample(style.backgroundColor),
                    expected: sample(style.getPropertyValue(cssToken).trim()),
                };
            }, token);
            expect(colors.actual).toEqual(colors.expected);
            expect(Math.max(...colors.actual) - Math.min(...colors.actual)).toBeLessThanOrEqual(
                tolerance,
            );
        }
        await expect(assistant).toBeVisible();
        await expect(assistant.locator('.brand-title')).toHaveText('Collab AI');
        await expect(assistant.locator('.window-header mat-icon')).toHaveCount(0);
        await expect(assistant.locator('.window-header svg')).toHaveCount(6);
        await neutralSurface(assistant, '--cd-ui-surface');
        await neutralSurface(assistant.locator('.input-row'), '--cd-ui-surface');
        await capture(page, 'collab-ai-floating-light');
        const prompt = assistant.getByRole('textbox', { name: 'Message Collab AI' });
        await prompt.fill('Keep this unsent draft');
        await assistant.getByRole('button', { name: 'Minimize', exact: true }).click();
        const restore = page.getByRole('button', { name: 'Restore Collab AI Assistant' });
        await expect(restore).toBeFocused();
        const dock = page.locator('.gemini-minimized-pill');
        await neutralSurface(dock, '--cd-ui-surface');
        for (const control of [restore, dock.getByRole('button', { name: 'Close Assistant' })]) {
            const size = await control.boundingBox();
            expect(size.width).toBeGreaterThanOrEqual(44);
            expect(size.height).toBeGreaterThanOrEqual(44);
        }
        await capture(page, 'collab-ai-docked-light');
        await page.keyboard.press('Enter');
        await expect(
            assistant.getByRole('button', { name: 'Minimize', exact: true }),
        ).toBeFocused();
        await expect(prompt).toHaveValue('Keep this unsent draft');
        for (const [width, height] of [
            [390, 844],
            [320, 568],
            [568, 320],
        ]) {
            await page.setViewportSize({ width, height });
            for (const name of ['Close', 'Minimize', 'Open in Full Screen', 'Send message']) {
                const control = assistant.getByRole('button', { name, exact: true });
                const size = await control.boundingBox();
                expect(size.x).toBeGreaterThanOrEqual(0);
                expect(size.y).toBeGreaterThanOrEqual(0);
                expect(size.x + size.width).toBeLessThanOrEqual(width + 1);
                expect(size.y + size.height).toBeLessThanOrEqual(height + 1);
                expect(size.width).toBeGreaterThanOrEqual(44);
                expect(size.height).toBeGreaterThanOrEqual(44);
            }
        }
        await page.setViewportSize({ width: 390, height: 844 });
        await capture(page, 'collab-ai-floating-mobile');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.emulateMedia({ colorScheme: 'dark' });
        await expect
            .poll(() => assistant.evaluate((el) => getComputedStyle(el).backgroundColor))
            .not.toBe('rgb(255, 255, 255)');
        await neutralSurface(assistant, '--cd-ui-surface', 1);
        await capture(page, 'collab-ai-floating-dark');
        await page.emulateMedia({ colorScheme: 'light' });
        const opened = owner.waitForEvent('page');
        await assistant.getByRole('button', { name: 'Open in Full Screen' }).click();
        const desk = await opened;
        await expect(desk).toHaveURL(FRONT + '/documents/' + id + '/ai');
        await expect(desk.getByRole('region', { name: 'Collab AI workspace' })).toBeVisible();
        await expect(desk.getByRole('textbox', { name: 'Message Collab AI' })).toBeVisible();
        await neutralSurface(desk.locator('app-gemini-workspace'), '--cd-ui-surface');
        await neutralSurface(desk.locator('.source'), '--cd-ui-canvas');
        await capture(desk, 'collab-ai-drafting-desk-light');
        await desk.close();
        await assistant.getByRole('button', { name: 'Minimize', exact: true }).click();
        await dock.getByRole('button', { name: 'Close Assistant' }).click();
        await expect(dock).toHaveCount(0);
    } finally {
        await owner.close();
    }
});
