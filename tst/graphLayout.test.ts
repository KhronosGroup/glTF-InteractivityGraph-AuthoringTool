import { computeLayout, EDGE_DATA, EDGE_FLOW, LayoutInput, LayoutStats } from "../src/authoring/layout/layoutCore";
import { buildLayoutInput } from "../src/authoring/layout/layoutInput";
import { AuthoredNode } from "../src/authoring/spec/AuthoredGraph";

type E = [number, number, number]; // [src, dst, kind]

const makeInput = (n: number, edges: E[], size = { w: 200, h: 100 }): LayoutInput => ({
    nodeCount: n,
    width: new Float64Array(n).fill(size.w),
    height: new Float64Array(n).fill(size.h),
    edgeSrc: Int32Array.from(edges.map((e) => e[0])),
    edgeDst: Int32Array.from(edges.map((e) => e[1])),
    edgeSrcY: new Float64Array(edges.length).fill(size.h / 2),
    edgeDstY: new Float64Array(edges.length).fill(size.h / 2),
    edgeKind: Uint8Array.from(edges.map((e) => e[2])),
});

const overlaps = (inp: LayoutInput, pos: Float64Array): number => {
    let count = 0;
    for (let i = 0; i < inp.nodeCount; i++) {
        for (let j = i + 1; j < inp.nodeCount; j++) {
            if (pos[2 * i] < pos[2 * j] + inp.width[j] && pos[2 * j] < pos[2 * i] + inp.width[i]
                && pos[2 * i + 1] < pos[2 * j + 1] + inp.height[j] && pos[2 * j + 1] < pos[2 * i + 1] + inp.height[i]) {
                count++;
            }
        }
    }
    return count;
};

// deterministic pseudo-random graph: event chains with branches, shared getters and math trees
const randomGraph = (seed: number, chains: number): LayoutInput => {
    let s = seed;
    const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
    const edges: E[] = [];
    let n = 0;
    const getters: number[] = [];
    for (let g = 0; g < 10; g++) { getters.push(n++); }
    for (let c = 0; c < chains; c++) {
        let prev = n++;
        const len = 3 + Math.floor(rnd() * 25);
        for (let k = 0; k < len; k++) {
            const next = n++;
            edges.push([prev, next, EDGE_FLOW]);
            if (rnd() < 0.2) { const side = n++; edges.push([prev, side, EDGE_FLOW]); }
            const math = n++;
            edges.push([math, next, EDGE_DATA]);
            edges.push([getters[Math.floor(rnd() * getters.length)], math, EDGE_DATA]);
            if (rnd() < 0.5) { const leaf = n++; edges.push([leaf, math, EDGE_DATA]); }
            prev = next;
        }
        if (rnd() < 0.1) { edges.push([prev, prev - 3, EDGE_FLOW]); } // loop back
    }
    return makeInput(n, edges);
};

describe("graph auto-layout", () => {
    it("handles an empty graph and isolated nodes", () => {
        expect(computeLayout(makeInput(0, []))).toHaveLength(0);
        const inp = makeInput(5, []);
        expect(overlaps(inp, computeLayout(inp))).toBe(0);
    });

    it("lays a flow chain out left to right on one row", () => {
        const inp = makeInput(4, [[0, 1, EDGE_FLOW], [1, 2, EDGE_FLOW], [2, 3, EDGE_FLOW]]);
        const pos = computeLayout(inp);
        for (let i = 0; i < 3; i++) {
            expect(pos[2 * (i + 1)]).toBeGreaterThan(pos[2 * i] + inp.width[i]);
            expect(pos[2 * (i + 1) + 1]).toBeCloseTo(pos[2 * i + 1]);
        }
    });

    it("places data inputs left of their consumer", () => {
        // 0 -> 1 flow; 2 feeds 1; 3 feeds 2
        const inp = makeInput(4, [[0, 1, EDGE_FLOW], [2, 1, EDGE_DATA], [3, 2, EDGE_DATA]]);
        const pos = computeLayout(inp);
        expect(pos[2 * 2] + inp.width[2]).toBeLessThan(pos[2 * 1]);
        expect(pos[2 * 3] + inp.width[3]).toBeLessThan(pos[2 * 2]);
    });

    it("survives flow cycles", () => {
        const inp = makeInput(3, [[0, 1, EDGE_FLOW], [1, 2, EDGE_FLOW], [2, 0, EDGE_FLOW]]);
        const pos = computeLayout(inp);
        expect(pos.every(Number.isFinite)).toBe(true);
        expect(overlaps(inp, pos)).toBe(0);
    });

    it("produces no overlaps, finite and deterministic positions on a large random graph", () => {
        const inp = randomGraph(7, 120);
        const stats = {} as LayoutStats;
        const a = computeLayout(inp, {}, stats);
        const b = computeLayout(inp);
        expect(a.every(Number.isFinite)).toBe(true);
        expect(Array.from(a)).toEqual(Array.from(b));
        expect(overlaps(inp, a)).toBe(0);
        expect(stats.blocks).toBeGreaterThan(1);
        // roughly the requested aspect, not a tall strip
        expect(stats.width / stats.height).toBeGreaterThan(0.5);
    });

    it("folds an over-long data chain into bands", () => {
        const edges: E[] = [[0, 1, EDGE_FLOW]];
        let prev = 1;
        for (let i = 2; i < 302; i++) { edges.push([i, prev, EDGE_DATA]); prev = i; }
        const inp = makeInput(302, edges);
        const stats = {} as LayoutStats;
        const pos = computeLayout(inp, { maxBandLayers: 40 }, stats);
        let maxX = 0;
        for (let i = 0; i < inp.nodeCount; i++) { maxX = Math.max(maxX, pos[2 * i] + inp.width[i]); }
        expect(maxX).toBeLessThan(60 * (200 + 110));
        expect(overlaps(inp, pos)).toBe(0);
    });

    it("builds edges with socket offsets from authored nodes", () => {
        const nodes = [
            { uid: "a", op: "event/onStart", flows: { output: { out: { node: "b", socket: "in" } } } },
            {
                uid: "b", op: "debug/log",
                flows: { input: { in: {} }, output: { out: {} } },
                values: { input: { message: { node: "c", socket: "value" } as any } },
            },
            { uid: "c", op: "math/add", values: { input: { a: { value: [1], type: 0 } as any, b: { value: [2], type: 0 } as any }, output: { value: {} as any } } },
        ];
        const inp = buildLayoutInput(nodes as unknown as AuthoredNode[]);
        expect(inp.nodeCount).toBe(3);
        expect(Array.from(inp.edgeKind).sort()).toEqual([EDGE_FLOW, EDGE_DATA].sort());
        const dataEdge = Array.from(inp.edgeKind).indexOf(EDGE_DATA);
        expect(inp.edgeSrc[dataEdge]).toBe(2);
        expect(inp.edgeDst[dataEdge]).toBe(1);
        // node with two unconnected inputs (inline editors) is taller than one with a single connected input
        expect(inp.height[2]).toBeGreaterThan(inp.height[0]);
    });
});
