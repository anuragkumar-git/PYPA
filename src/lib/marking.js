/**
 * Marking scheme of a paper. Imports that could not read one (PDF response sheets, answer keys) store null, so every
 * place that scores something resolves it here: +1 for a correct answer and −0.25 (1/4) for a wrong one.
 */
export const DEFAULT_MARKING = { positive: 1, negative: 0.25 };

export function resolveMarking(paper) {
    const p = paper?.positiveMarks;
    const n = paper?.negativeMarks;
    const hasPositive = p !== null && p !== undefined && p !== "" && Number.isFinite(Number(p));
    const hasNegative = n !== null && n !== undefined && n !== "" && Number.isFinite(Number(n));
    return {
        positive: hasPositive ? Number(p) : DEFAULT_MARKING.positive,
        negative: hasNegative ? Math.abs(Number(n)) : DEFAULT_MARKING.negative,
        // true when at least one value had to be filled in from the defaults
        isDefault: !hasPositive || !hasNegative,
    };
}
