// Exact words in the local document; no simulated activity, network or credentials.
export const PROOF = {
    original: 'Meet at the station.',
    first: 'old ',
    second: ' at dawn',
    merged: 'Meet at the old station at dawn.',
    changed: 'This line was edited in the notebook.',
} as const;

export const normalWord = (value: string) => value.trim().replace(/\s+/g, ' ').slice(0, 18);
export const mergedSentence = (value: string) =>
    'Meet at the ' + normalWord(value) + ' station at dawn.';
