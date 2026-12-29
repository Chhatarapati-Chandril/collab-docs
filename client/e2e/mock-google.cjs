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

// Synthetic provider boundary, never a real Gemini invocation. Authentication,
// document access, prompt building, SSE and Socket.IO remain real.
const genai = requireServer('@google/genai');
genai.GoogleGenAI = class {
    constructor({ apiKey }) {
        assert.equal(apiKey, 'disposable-browser-gemini-fixture');
        this.models = {
            async generateContentStream({ contents }) {
                const request = JSON.stringify(contents.at(-1));
                const marker = request.includes('workspace fixture first')
                    ? 'Workspace first draft'
                    : request.includes('workspace fixture second')
                      ? 'Workspace second draft'
                      : null;
                assert.ok(marker, 'Unexpected synthetic AI prompt');
                return (async function* () {
                    yield { text: '**' };
                    yield { text: marker + '**' };
                })();
            },
        };
    }
};
