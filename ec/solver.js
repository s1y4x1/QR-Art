// Pure block solver. This factory also runs inside a file:// compatible Blob worker.
function createEcSolver() {
    const cache = new Map();

    // Each column is the parity delta for one MSB-first data bit.
    // Advance x^ecBytes mod generator by one byte for each preceding byte.
    function influences(dataBytes, generator) {
        const ecBytes = generator.length - 1;
        const key = dataBytes + ':' + generator.join(',');
        if (cache.has(key)) return cache.get(key);

        function double(x) {
            return (x << 1) ^ (x & 128 ? 0x11d : 0);
        }
        function multiply(a, b) {
            let result = 0;
            while (b) {
                if (b & 1) result ^= a;
                a = double(a);
                b >>>= 1;
            }
            return result;
        }

        const columns = new Array(dataBytes * 8);
        const remainder = generator.slice(1);
        for (let i = dataBytes - 1; i >= 0; i--) {
            const delta = remainder.slice();
            for (let bit = 7; bit >= 0; bit--) {
                const column = new Uint32Array(Math.ceil(ecBytes / 4));
                for (let j = 0; j < ecBytes; j++) {
                    column[j >>> 2] |= delta[j] << ((j & 3) * 8);
                    delta[j] = double(delta[j]);
                }
                columns[i * 8 + bit] = column;
            }
            const lead = remainder[0];
            for (let j = 0; j < ecBytes; j++) {
                remainder[j] = (remainder[j + 1] || 0) ^ multiply(lead, generator[j + 1]);
            }
        }
        cache.set(key, columns);
        return columns;
    }

    function popcount(x) {
        x -= (x >>> 1) & 0x55555555;
        x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
        return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
    }

    // Packed augmented rows. Pivot order preserves the user's fill direction.
    // For inconsistent systems the independent rows still give a candidate.
    function eliminate(columns, count, mask, error) {
        const rows = [];
        for (let w = 0; w < mask.length; w++) {
            for (let bits = mask[w]; bits; bits &= bits - 1) {
                const flag = bits & -bits;
                const row = new Uint32Array((count >>> 5) + 1);
                for (let j = 0; j < count; j++) {
                    if (columns[j][w] & flag) row[j >>> 5] |= 1 << (j & 31);
                }
                if (error[w] & flag) row[count >>> 5] |= 1 << (count & 31);
                rows.push(row);
            }
        }
        const pivots = [];
        for (let j = 0; j < count && pivots.length < rows.length; j++) {
            const word = j >>> 5, flag = 1 << (j & 31);
            const rank = pivots.length;
            let p = rank;
            while (p < rows.length && !(rows[p][word] & flag)) p++;
            if (p === rows.length) continue;
            const pivot = rows[p];
            rows[p] = rows[rank];
            rows[rank] = pivot;
            pivots.push(j);
            for (let r = 0; r < rows.length; r++) {
                const row = rows[r];
                if (r === rank || !(row[word] & flag)) continue;
                for (let k = word; k < row.length; k++) row[k] ^= pivot[k];
            }
        }
        return pivots.filter((_, i) => rows[i][count >>> 5] & (1 << (count & 31)));
    }

    function solve({ dataBytes, generator, mask, error, primary, covered, global }) {
        const bits = primary.concat(covered);
        const initial = error.reduce((n, x) => n + popcount(x), 0);
        if (!initial || !bits.length) return { flips: [], mismatch: initial, extra: 0 };

        const table = influences(dataBytes, generator);
        const columns = bits.map(bit => table[bit]);
        const residual = error.slice();
        const changed = new Set();
        function score(a, b) {
            let total = 0;
            for (let w = 0; w < mask.length; w++) {
                total += popcount((residual[w] ^ a[w] ^ (b ? b[w] : 0)) & mask[w]);
            }
            return total;
        }
        function flip(j) {
            if (!changed.delete(j)) changed.add(j);
            for (let w = 0; w < mask.length; w++) residual[w] ^= columns[j][w] & mask[w];
        }
        let mismatch = initial;
        function improve(start, end, passes) {
            for (let pass = 0; pass < passes && mismatch; pass++) {
                const before = mismatch;
                for (let j = start; j < end && mismatch; j++) {
                    const next = score(columns[j]);
                    if (next < mismatch || (next === mismatch && changed.has(j))) {
                        flip(j);
                        mismatch = next;
                    }
                }
                if (before === mismatch) break;
            }
        }

        // Try uncovered bits first. Keep the greedy baseline if it wins.
        const count = primary.length || bits.length;
        const candidate = eliminate(columns, count, mask, error);
        for (const j of candidate) flip(j);
        mismatch = residual.reduce((n, x) => n + popcount(x), 0);
        if (mismatch) {
            improve(0, count, global ? 3 : 1);
            const saved = [...changed], best = mismatch;
            changed.clear();
            residual.set(error);
            mismatch = initial;
            improve(0, count, global ? 3 : 1);
            if (best < mismatch || (best === mismatch && saved.length < changed.size)) {
                changed.clear();
                residual.set(error);
                for (const j of saved) flip(j);
                mismatch = best;
            }
        }
        improve(count, bits.length, global ? 2 : 1);
        const beforeGlobal = new Set(changed);
        if (global && mismatch) {
            improve(0, bits.length, 3);
            // Bounded pair search to escape a single-flip local minimum.
            let best = mismatch, pair;
            for (let i = 0; i < bits.length && best; i++) {
                for (let j = i + 1; j < bits.length && best; j++) {
                    const next = score(columns[i], columns[j]);
                    if (next < best) {
                        best = next;
                        pair = [i, j];
                    }
                }
            }
            if (pair) {
                for (const j of pair) flip(j);
                mismatch = best;
                improve(0, bits.length, 2);
            }
        }
        const indices = [...changed];
        return {
            flips: indices.map(j => bits[j]),
            mismatch,
            extra: indices.filter(j => !beforeGlobal.has(j)).length
        };
    }
    return solve;
}

if (typeof module !== 'undefined') module.exports = createEcSolver;
