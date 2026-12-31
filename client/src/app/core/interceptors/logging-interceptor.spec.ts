import { HttpClient, HttpContext, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Notifier } from '../../shared/services/notifier';
import { NOTIFIER_CONSTANTS } from '../../shared/services/notifier.constants';
import { REPORT_HTTP_ERROR_LOCALLY } from '../utils/http-error.util';
import { loggingInterceptor } from './logging-interceptor';

describe('HTTP feedback ownership', () => {
    let http: HttpClient;
    let controller: HttpTestingController;
    const showError = vi.fn();

    beforeEach(() => {
        showError.mockClear();
        TestBed.configureTestingModule({
            providers: [
                provideHttpClient(withInterceptors([loggingInterceptor])),
                provideHttpClientTesting(),
                { provide: Notifier, useValue: { showError } },
            ],
        });
        http = TestBed.inject(HttpClient);
        controller = TestBed.inject(HttpTestingController);
    });

    afterEach(() => controller.verify());

    it('keeps the default alert for unhandled server errors', async () => {
        const result = firstValueFrom(http.get('/fixture'));
        const rejection = expect(result).rejects.toMatchObject({ status: 503 });
        controller.expectOne('/fixture').flush({}, { status: 503, statusText: 'Unavailable' });
        await rejection;
        expect(showError).toHaveBeenCalledExactlyOnceWith(NOTIFIER_CONSTANTS.genericErrorMessage);
    });

    it('leaves the local handler as the single feedback owner and still propagates the error', async () => {
        const result = firstValueFrom(
            http.get('/fixture', {
                context: new HttpContext().set(REPORT_HTTP_ERROR_LOCALLY, true),
            }),
        );
        const rejection = expect(result).rejects.toMatchObject({ status: 503 });
        controller.expectOne('/fixture').flush({}, { status: 503, statusText: 'Unavailable' });
        await rejection;
        expect(showError).not.toHaveBeenCalled();
    });
});
