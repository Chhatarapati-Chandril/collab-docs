import { provideHttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { Ai } from './ai';
import { Auth } from './auth';
import { Maintenance, MAINTENANCE_HEADER } from './maintenance';
import { environment } from '../../../environments/environment';

describe('AI stream authentication', () => {
    let ai: Ai;
    let auth: Auth;
    let http: HttpTestingController;
    const refresh = `${environment.apiUrl}/auth/refresh`;
    const me = `${environment.apiUrl}/users/me`;
    const payload = { docId: 'doc', message: 'hello' };
    const callbacks = () => ({ onChunk: vi.fn(), onComplete: vi.fn(), onError: vi.fn() });
    const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    beforeEach(async () => {
        TestBed.configureTestingModule({
            providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
        });
        ai = TestBed.inject(Ai);
        auth = TestBed.inject(Auth);
        http = TestBed.inject(HttpTestingController);
        const login = auth.googleLogin('fixture');
        http.expectOne(`${environment.apiUrl}/auth/google`).flush({
            data: { accessToken: 'old', user: { id: 'user' } },
        });
        await login;
    });

    afterEach(() => {
        try {
            http.verify();
        } finally {
            vi.unstubAllGlobals();
            TestBed.resetTestingModule();
        }
    });

    it('refreshes once on initial 401 and streams the retried response', async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValueOnce(new Response('', { status: 401 }))
            .mockResolvedValueOnce(new Response('data: {"text":"hello"}\n\ndata: [DONE]\n\n'));
        vi.stubGlobal('fetch', fetchMock);
        const cb = callbacks();
        const streaming = ai.streamChat(payload, cb);
        await turn();
        http.expectOne(refresh).flush({ data: { accessToken: 'new' } });
        http.expectOne(me).flush({ data: { id: 'user' } });
        await streaming;
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer new');
        expect(cb.onChunk).toHaveBeenCalledExactlyOnceWith('hello');
        expect(cb.onComplete).toHaveBeenCalledTimes(1);
    });

    it('redirects on expired refresh session without retry', async () => {
        const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
        const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 401 }));
        vi.stubGlobal('fetch', fetchMock);
        const cb = callbacks();
        const streaming = ai.streamChat(payload, cb);
        await turn();
        http.expectOne(refresh).flush({}, { status: 401, statusText: 'Unauthorized' });
        await streaming;
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(navigate).toHaveBeenCalledWith(['/login']);
        expect(cb.onError).toHaveBeenCalledTimes(1);
    });

    it('cancels the waiting stream without retrying or interrupting shared rotation', async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 401 }));
        vi.stubGlobal('fetch', fetchMock);
        const cb = callbacks();
        const abort = new AbortController();
        const streaming = ai.streamChat(payload, cb, abort.signal);
        await turn();
        const pending = http.expectOne(refresh);
        abort.abort();
        await streaming;
        pending.flush({ data: { accessToken: 'new' } });
        http.expectOne(me).flush({ data: { id: 'user' } });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(cb.onComplete).toHaveBeenCalledTimes(1);
    });

    it('does not retry after receiving partial output', async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValue(
                new Response('data: {"text":"part"}\n\ndata: {"error":"failed"}\n\n'),
            );
        vi.stubGlobal('fetch', fetchMock);
        const cb = callbacks();
        await ai.streamChat(payload, cb);
        expect(cb.onChunk).toHaveBeenCalledExactlyOnceWith('part');
        expect(cb.onError).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        http.expectNone(refresh);
    });
    it('reassembles split UTF-8 stream events and respects the terminal marker', async () => {
        const bytes = new TextEncoder().encode(
            'data: {"text":"Café"}\n\ndata: {"text":" ready"}\n\ndata: [DONE]\n\ndata: {"text":"ignored"}\n\n',
        );
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                // Split inside the multibyte character and event delimiter.
                const split = bytes.indexOf(0xc3) + 1;
                controller.enqueue(bytes.slice(0, split));
                controller.enqueue(bytes.slice(split, split + 4));
                controller.enqueue(bytes.slice(split + 4));
                controller.close();
            },
        });
        const fetchMock = vi.fn().mockResolvedValue(new Response(stream));
        vi.stubGlobal('fetch', fetchMock);
        const cb = callbacks();
        await ai.streamChat(payload, cb);
        expect(cb.onChunk.mock.calls.flat()).toEqual(['Café', ' ready']);
        expect(cb.onComplete).toHaveBeenCalledTimes(1);
        expect(cb.onError).not.toHaveBeenCalled();
        expect(fetchMock.mock.calls[0][1].credentials).toBe('include');
        http.expectNone(refresh);
    });

    it('reports quota pressure without attempting auth refresh or completing the stream', async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValue(
                new Response(JSON.stringify({ message: '429 quota exceeded' }), { status: 429 }),
            );
        vi.stubGlobal('fetch', fetchMock);
        const cb = callbacks();
        await ai.streamChat(payload, cb);
        expect(cb.onError).toHaveBeenCalledExactlyOnceWith(
            'Gemini AI rate limit reached. Please wait a moment before trying again.',
        );
        expect(cb.onChunk).not.toHaveBeenCalled();
        expect(cb.onComplete).not.toHaveBeenCalled();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        http.expectNone(refresh);
    });
    it('does not start external AI streaming transport while maintenance is confirmed', async () => {
        const maintenance = TestBed.inject(Maintenance);
        maintenance.observeError(
            new HttpErrorResponse({
                status: 503,
                headers: new HttpHeaders({ [MAINTENANCE_HEADER]: 'true' }),
            }),
        );
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        const cb = callbacks();
        await ai.streamChat(payload, cb);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(cb.onError).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('maintenance'));
        http.expectNone(refresh);
    });

    it('detects explicit maintenance from the streaming HTTP response without replaying the request', async () => {
        const maintenance = TestBed.inject(Maintenance);
        const fetchMock = vi
            .fn()
            .mockResolvedValue(
                new Response('', { status: 503, headers: { [MAINTENANCE_HEADER]: 'true' } }),
            );
        vi.stubGlobal('fetch', fetchMock);
        const cb = callbacks();
        await ai.streamChat(payload, cb);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(maintenance.active()).toBe(true);
        expect(cb.onError).toHaveBeenCalledTimes(1);
        http.expectNone(refresh);
    });
});
