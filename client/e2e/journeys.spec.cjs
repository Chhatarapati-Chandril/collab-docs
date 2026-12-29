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

async function isolated(browser) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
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
        await page.getByRole('button', { name: 'Print preview', exact: true }).click();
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
            await page.getByRole('button', { name: 'Print preview', exact: true }).click();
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
        await expect(a.getByRole('button', { name: 'Print preview', exact: true })).toBeFocused();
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
        await a.getByRole('button', { name: 'Revoke', exact: true }).click();
        await expect(viewerPreview).toHaveCount(0);
        await expect(b.getByRole('button', { name: 'Print preview', exact: true })).toBeDisabled();
        await expect(b.locator('.collabdocs-preview-paper')).toHaveCount(0);
    } finally {
        await Promise.all([owner.close(), collaborator.close()]);
    }
});
