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
        await expect(
            page.getByRole('heading', { name: 'Write together, in real time.' }),
        ).toBeVisible();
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
            await fresh.locator('.cursor-1').evaluate((el) => getComputedStyle(el).animationName),
        ).toBe('none');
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
        await page.getByRole('button', { name: /Theme:.*Choose theme/ }).click();
        await page.getByRole('menuitemradio', { name: 'Dark', exact: true }).click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
        const preview = page.locator('.card-preview').first();
        const darkBackground = await preview.evaluate((el) => getComputedStyle(el).backgroundImage);
        await page.getByRole('button', { name: /Theme:.*Choose theme/ }).click();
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
            await page.getByRole('button', { name: /Theme:.*Choose theme/ }).click();
            await page.getByRole('menuitemradio', { name: theme, exact: true }).click();
            await noOverflow();
            const cards = page.locator('app-doc-card');
            await expect(cards).toHaveCount(2);
            const first = await cards.nth(0).boundingBox();
            const second = await cards.nth(1).boundingBox();
            if (width === 390) {
                expect(first.y).toBe(second.y);
                expect(second.x).toBeGreaterThan(first.x);
                expect(first.width).toBeGreaterThanOrEqual(160);
            } else {
                expect(first.x).toBe(second.x);
                expect(second.y).toBeGreaterThan(first.y);
            }
            const create = page.getByRole('button', { name: 'New document', exact: true });
            const createBounds = await create.boundingBox();
            const modeBounds = await page.getByRole('radio', { name: 'Grid view' }).boundingBox();
            expect(Math.abs(createBounds.y - modeBounds.y)).toBeLessThan(3);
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
        await row.getByRole('button', { name: 'Mark as read' }).click();
        await expect(row).toContainText('Read');
        await expect(row.getByRole('button', { name: 'Approve' })).toBeVisible();
        await row.getByRole('button', { name: 'Deny' }).click();
        await expect(row).toHaveCount(0);
        await page.getByRole('radio', { name: /All/ }).click();
        await expect(row.getByText('Denied', { exact: true })).toBeVisible();
        await noOverflow();
    } finally {
        await Promise.all([owner.close(), mobileOwner.close(), guest.close()]);
    }
});
