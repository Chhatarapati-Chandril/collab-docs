// DELIBERATELY FAILING temporary test — CI proof only. NEVER MERGE.
describe('CI negative control (temporary)', () => {
    it('intentionally fails to prove Quality gate blocks a failed test', () => {
        expect(true).toBe(false);
    });
});
