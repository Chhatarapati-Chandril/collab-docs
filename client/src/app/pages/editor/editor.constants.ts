export const EDITOR_CONSTANTS = {
    defaultTitle: 'Untitled document',
    toolbarDisplayKey: 'collab_docs_editor_toolbar_display',
    titlePlaceholder: 'Enter document title',
    titleAriaLabel: 'Document title',
    titleTooltip: 'Click to rename',
    renameErrorLog: 'Failed to rename document',
    accessDeniedMsg: "You don't have access to this document.",
    requestAccessBtn: 'Request Access',
    requestAccessSuccess: 'Access request sent successfully.',
    requestAccessError: 'Failed to request access',
    defaultPdfFilename: 'document',
    pdfSuccess: 'PDF downloaded successfully',
    pdfError: 'Failed to generate PDF',
    pdfMarginPt: [40, 40, 40, 40], // top, right, bottom, left
    connection: {
        live: {
            label: 'Live',
            description:
                'Live collaboration connected. This does not confirm that edits are saved.',
        },
        sending: { label: 'Sending edits', description: 'Sending edits to collaborators.' },
        connecting: {
            label: 'Connecting',
            description: 'Connecting to the live collaboration session.',
        },
        offline: {
            label: 'Offline',
            description: 'Not connected to the live collaboration session.',
        },
    },
    leaveWaitMs: 6000,
    leavePendingError: 'Your latest edits are still sending. Stay in the editor and try again.',
} as const;
