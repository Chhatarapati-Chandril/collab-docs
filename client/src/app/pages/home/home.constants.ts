export const HOME_CONSTANTS = {
    deleteDialog: {
        title: 'Delete document?',
        message: 'This will permanently delete the document and cannot be undone.',
        confirmLabel: 'Delete',
        cancelLabel: 'Cancel',
    },
    errorFetching: 'Failed to load documents',
    emptyStateAll: 'No documents yet',
    emptyStateShared: 'Nothing shared with you yet',
    viewModeKey: 'collabdocs_view_mode',
} as const;
