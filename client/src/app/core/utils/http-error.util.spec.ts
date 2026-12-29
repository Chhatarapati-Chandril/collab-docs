import { HttpErrorResponse } from '@angular/common/http';
import { describe, expect, it } from 'vitest';
import { extractErrorMessage } from './http-error.util';

describe('API error extraction', () => {
    it('extracts structured validation and authorization errors', () => {
        expect(
            extractErrorMessage(
                new HttpErrorResponse({
                    error: { error: { message: ['Invalid email', 'Other'] } },
                }),
            ),
        ).toBe('Invalid email');
        expect(
            extractErrorMessage(
                new HttpErrorResponse({ error: { error: { message: 'Forbidden' } } }),
            ),
        ).toBe('Forbidden');
    });
    it('returns usable text for empty or malformed validation message arrays', () => {
        for (const message of [[], [null, {}, 42, '   '], '', '   ']) {
            expect(
                extractErrorMessage(
                    new HttpErrorResponse({ error: { error: { message } } }),
                    'Try again',
                ),
            ).toBe('Try again');
        }
        expect(
            extractErrorMessage(
                new HttpErrorResponse({
                    error: { error: { message: [null, {}, '  Valid explanation  '] } },
                }),
            ),
        ).toBe('Valid explanation');
    });
    it('uses caller fallback for non-JSON, missing and non-string errors', () => {
        for (const error of [
            new Error('internal'),
            new HttpErrorResponse({ error: '<html>Error</html>' }),
            new HttpErrorResponse({ error: { error: { message: { secret: 'internal' } } } }),
            new HttpErrorResponse({ error: null }),
        ]) {
            expect(extractErrorMessage(error, 'Try again')).toBe('Try again');
        }
    });
});
