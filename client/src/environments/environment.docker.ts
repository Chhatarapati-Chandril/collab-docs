// Docker development only. The container entrypoint inserts the public OAuth
// client ID here, never modifying the host's source or production environment.
export const environment = {
    production: false,
    apiUrl: '/api/v1',
    socketUrl: 'http://localhost:3000',
    GOOGLE_CLIENT_ID: '',
};
