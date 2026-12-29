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
        await email.fill('browser-editor@example.invalid');
        await inviteRole.click();
        await a.getByRole('option', { name: 'Viewer', exact: true }).click();
        const shared = a.waitForResponse(
            (r) => r.url().endsWith('/api/v1/share/email') && r.request().method() === 'POST',
        );
        await submit.click();
        expect((await shared).status()).toBe(200);
        await dialog.getByRole('button', { name: 'Done' }).click();
        // Reload the access list from the real server and join the invited viewer.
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
        await role.click();
        await a.getByRole('option', { name: 'Editor', exact: true }).click();
        await expect(b.locator('.ql-editor')).toHaveAttribute('contenteditable', 'true');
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
