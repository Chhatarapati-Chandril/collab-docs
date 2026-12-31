import { HttpContextToken, HttpErrorResponse } from '@angular/common/http';

import { NOTIFIER_CONSTANTS } from '../../shared/services/notifier.constants';

// A feature with contextual error feedback owns the notification for that request.
export const REPORT_HTTP_ERROR_LOCALLY = new HttpContextToken<boolean>(() => false);

export function extractErrorMessage(
    err: unknown,
    fallback: string = NOTIFIER_CONSTANTS.genericErrorMessage,
): string {
    if (err instanceof HttpErrorResponse) {
        const message = err.error?.error?.message;
        const candidate: unknown = Array.isArray(message)
            ? message.find((value: unknown) => typeof value === 'string' && value.trim())
            : message;
        if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    }
    return fallback;
}
