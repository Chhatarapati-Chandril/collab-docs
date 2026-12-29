import { InjectionToken } from '@angular/core';
import { io } from 'socket.io-client';

/** Per-injector transport factory; production uses Socket.IO. */
export const SOCKET_FACTORY = new InjectionToken<typeof io>('Socket.IO factory', {
    providedIn: 'root',
    factory: () => io,
});
