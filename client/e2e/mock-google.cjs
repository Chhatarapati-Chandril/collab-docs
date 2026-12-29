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
let draftRetryAttempts = 0;
let releaseHeldDraft;
genai.GoogleGenAI = class {
    constructor({ apiKey }) {
        assert.equal(apiKey, 'disposable-browser-gemini-fixture');
        this.models = {
            async generateContentStream({ contents }) {
                const request = JSON.stringify(contents.at(-1));
                if (request.includes('desk retry fixture')) {
                    if (draftRetryAttempts++ === 0)
                        throw new Error('429: synthetic provider quota');
                    return (async function* () {
                        yield { text: 'Recovered draft' };
                    })();
                }
                if (request.includes('desk resume fixture')) {
                    assert.ok(releaseHeldDraft, 'Expected a previous held stream');
                    releaseHeldDraft();
                    releaseHeldDraft = undefined;
                    return (async function* () {
                        yield { text: 'A fresh reply' };
                    })();
                }
                if (request.includes('desk stop fixture')) {
                    return (async function* () {
                        // The next real chat request releases the old producer. No race
                        // between a slow CI worker locating Stop and a wall-clock delay.
                        const held = new Promise((resolve) => {
                            releaseHeldDraft = resolve;
                        });
                        yield { text: 'Opening paragraph' };
                        await held;
                        yield { text: ' late tail' };
                    })();
                }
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
