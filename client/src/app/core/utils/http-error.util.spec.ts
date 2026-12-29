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
