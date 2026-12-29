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
    const context = await browser.newContext({ serviceWorkers: 'block', ...options });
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
        await reopened.locator('app-doc-card').filter({ hasText: title }).click();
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
        await b.locator('app-doc-card').filter({ hasText: title }).click();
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
                renderButton(host){const b=document.createElement("button");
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
        await page.keyboard.insertText('Planning notes');
        await page.locator('.ql-picker.ql-header .ql-picker-label').click();
        await page.locator('.ql-picker.ql-header .ql-picker-item[data-value="1"]').click();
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
            await page.getByRole('button', { name: 'Toggle Gemini AI Assistant' }).click();
            const assistant = page.getByRole('region', { name: 'Floating Gemini AI Assistant' });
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
        await a.getByRole('button', { name: 'Toggle Gemini AI Assistant' }).click();
        const assistant = a.getByRole('region', { name: 'Floating Gemini AI Assistant' });
        await assistant.locator('.chat-textarea').fill('workspace fixture first');
        await assistant.getByRole('button', { name: 'Send message' }).click();
        const response = assistant
            .locator('.message-wrapper')
            .filter({ hasText: 'Workspace first draft' });
        await expect(response.getByRole('button', { name: 'Replace', exact: true })).toBeVisible();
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
            await p.getByRole('button', { name: 'Toggle Gemini AI Assistant' }).click();
            const assistant = p.getByRole('region', { name: 'Floating Gemini AI Assistant' });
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
        let lightBackground;
        for (const scheme of ['light', 'dark']) {
            await page.emulateMedia({ colorScheme: scheme });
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
                    await expect(page.locator('.editor-footer')).toContainText('Esc to toolbar');
                    await expect(
                        page.getByRole('button', { name: 'Heading style', exact: true }),
                    ).toBeVisible();
                    await expect(editor).toContainText('Actual edit remains shared');
                }
            }
        }
        await page.setViewportSize({ width: 1280, height: 900 });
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
        await page.getByRole('button', { name: 'Toggle Gemini AI Assistant' }).click();
        await expect(
            page.getByRole('region', { name: 'Floating Gemini AI Assistant' }),
        ).toBeVisible();
        await page.getByRole('button', { name: 'Close', exact: true }).click();
        await expect
            .poll(() => persistedText(id), { timeout: 20000 })
            .toContain('Actual edit remains shared');
    } finally {
        await owner.close();
    }
});
