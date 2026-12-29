// E2E build only; the production configuration never selects this file.
export const environment = {
    production: false,
    apiUrl: 'http://127.0.0.1:3000/api/v1',
    socketUrl: 'http://127.0.0.1:3000',
    GOOGLE_CLIENT_ID: 'synthetic-browser-fixture',
};
