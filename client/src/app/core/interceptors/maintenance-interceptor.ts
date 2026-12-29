import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, throwError } from 'rxjs';
import { isApiUrl, Maintenance } from '../services/maintenance';

export const maintenanceInterceptor: HttpInterceptorFn = (req, next) => {
    if (!isApiUrl(req.url)) return next(req);
    const maintenance = inject(Maintenance);
    if (maintenance.active()) return throwError(() => maintenance.rejection(req.url));
    return next(req).pipe(
        catchError((error: unknown) => {
            maintenance.observeError(error);
            return throwError(() => error);
        }),
    );
};
