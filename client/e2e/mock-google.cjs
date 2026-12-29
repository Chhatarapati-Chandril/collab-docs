// Loaded only by the disposable test harness, never by the runtime build.
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
assert.equal(process.env.COLLABDOCS_BROWSER_FIXTURES, 'true');
assert.equal(process.env.NODE_ENV, 'test');
const requireServer = createRequire(resolve(__dirname, '../../server/package.json'));
const { OAuth2Client } = requireServer('google-auth-library');
const identities = new Map([
    [
        'browser-owner-fixture',
        { sub: 'browser-owner', email: 'browser-owner@example.invalid', name: 'Browser Owner' },
    ],
    [
        'browser-editor-fixture',
        { sub: 'browser-editor', email: 'browser-editor@example.invalid', name: 'Browser Editor' },
    ],
]);
OAuth2Client.prototype.verifyIdToken = async function ({ idToken }) {
    const identity = identities.get(idToken);
    if (!identity) throw new Error('Unknown synthetic identity');
    return { getPayload: () => ({ ...identity, email_verified: true }) };
};
